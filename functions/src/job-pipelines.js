"use strict";

/**
 * job-pipelines.js — der Weg, auf dem eine Analyse laeuft.
 *
 * HERAUSGELOEST AUS handle-process-job.js am 31.08.2026.
 *
 * EIN WEG: Ein Aufruf an die KI liefert Bildbeschreibung und beide Profile.
 * Die Antwort kommt als Strom, der Text erscheint waehrend des Schreibens.
 * Danach erzeugt ein zweiter, kleiner Aufruf ohne Bild die Beast-Werbung.
 *
 * AUSGEBAUT 10.09.2026: Hier stand zusaetzlich der aeltere Drei-Aufruf-Weg
 * (beschreiben, Normal-Profil, Beast-Profil), umschaltbar ueber das Merkmal
 * `useSingleLargeCall`. Er lief nur noch als Rueckfall und konnte von selbst
 * anspringen, sobald das Merkmal nicht lesbar war. Ein zweiter Weg, der
 * anders arbeitet als der beschriebene, ist keine Absicherung, sondern eine
 * zweite Wahrheit.
 *
 * WARUM ER HIER STEHT UND NICHT BEI DER ANNAHME: `handleProcessJob` nimmt
 * den Auftrag an, prueft das Ticket, holt das Bild und schreibt das Ergebnis
 * weg. Das ist Ablaufsteuerung. Was DAZWISCHEN passiert — welche Aufrufe an
 * die KI gehen und was mit ihren Antworten geschieht — ist eine andere Frage
 * und aendert sich aus anderen Gruenden.
 */

const { buildPrivacyRisks } = require("./privacy");
const { applyMinorSafety } = require("./minor-safety");
const { classifySubject, buildAnimalProfiles } = require("./animal");
const { setLiveText } = require("./jobs");
const { geltendeWerte } = require("./betriebsprofil");
const { loadImage } = require("./queue-storage");
const { istUeberlast } = require("./ueberlast");
const { meldungOhneInhalt } = require("./protokoll-ohne-inhalt");
const { vermerkeAblehnung } = require("./guthaben-wache");

/* Die kleinen Entscheidungen — ausgelagert, damit sie einzeln pruefbar sind. */
const {
  isBeastAdsCallEnabledSafe,
  getMistral,
  buildPseudoDescription,
  loggeMinorSafety,
  hasCategories,
} = require("./job-helfer");

/** Die Kennzahlen eines Laufs: Dauer der KI-Aufrufe (Uhrzeit, samt Warten auf
   einen Platz, Neuversuch, Nachfrage und Werbe-Aufruf), zusaetzliche Versuche
   und Textmenge fuer die dauerhaften Zaehler (statistik.js); seit 21.10.2026
   dazu das Ergebnis des Werbe-Aufrufs ("ok", "leer", "aussetzer", "fehler")
   fuer die Werbe-Wache (werbe-wache.js) — nur, wenn er lief. Keine Kennung,
   kein Inhalt. Sie reisen mit dem Ergebnis in den Auftrag (jobs.completeJob)
   und gehen mit ihm weg.
   @param {Messung} messung
   @param {number} kiMs
   @returns {Kennzahlen} */
function kennzahlenAus(messung, kiMs) {
  return {
    kiMs: Math.max(0, Math.round(kiMs)),
    kiWiederholungen: messung.zusatzversuche || 0,
    tokenEingabe: messung.tokenEingabe || 0,
    tokenZwischenspeicher: messung.tokenZwischenspeicher || 0,
    tokenAusgabe: messung.tokenAusgabe || 0,
    ...(typeof messung.werbeAufruf === "string" ? { werbeAufruf: messung.werbeAufruf } : {}),
  };
}

/* Die geltenden Werte; ohne sie laeuft keine Analyse. */
async function werteOderFehler() {
  const { werte, grund } = await geltendeWerte();
  if (werte) return werte;
  /** @type {Fehler} */
  const fehler = new Error(`Betriebswerte fehlen: ${grund || "unbekannt"}`);
  fehler.code = "config_missing";
  throw fehler;
}

/** Schreibvorgaenge NACHEINANDER: Zwei gleichzeitige update-Aufrufe kommen in
   Firestore in beliebiger Reihenfolge an, und eine spaete Welle des ersten
   Versuchs koennte die leere des zweiten ueberschreiben. Hoechstens einer ist
   unterwegs, dahinter wartet nur der JUENGSTE Stand — bei langsamer Datenbank
   staut sich nichts (jede Welle traegt den ganzen Stand). setLiveText wirft nie.
   @param {string} jobId */
function einerNachDemAnderen(jobId) {
  let schreibtGerade = false;
  /** @type {LiveStand | null} */
  let wartend = null;
  return function schreibe(/** @type {LiveStand} */ texte) {
    if (schreibtGerade) {
      wartend = texte;
      return;
    }
    schreibtGerade = true;
    Promise.resolve(setLiveText(jobId, texte)).then(() => {
      schreibtGerade = false;
      const naechste = wartend;
      wartend = null;
      if (naechste) schreibe(naechste);
    });
  };
}

/** Live-Text-Strom (v3.0, fest eingebaut seit 10.09.2026, vorher Flag
   `useLiveText`): Der Mistral-Aufruf bekommt einen Callback, der die bereits
   angekommenen Profiltexte ({ standard, beast }) ins Job-Dokument legt — der
   pollende Client sieht schon Text, waehrend das Modell noch schreibt. Den
   Prompt-Zwischenspeicher nutzt mistral.js seit demselben Tag immer.

   Zusaetzliche Drossel VOR dem Firestore-Schreiben: mistral.js ruft den
   Callback zwar selbst nur ~alle 2 s, aber dieser Riegel gehoert dem
   Schreiber — er schuetzt das Job-Dokument auch dann noch, wenn sich die
   Aufruf-Frequenz in mistral.js einmal aendert. EIN Schreibvorgang traegt
   beide Felder (Standard + Beast, jobs.js). setLiveText selbst schluckt
   jeden Firestore-Fehler. Die erste Welle eines NEUEN Versuchs (Neuversuch
   nach Verbindungsabriss, mistral.js) geht sofort durch — sie setzt den
   Bildschirm zurueck und darf nicht bis zu 2 s hinter dem alten Text haengen.
   @param {string} jobId
   @returns {LiveEmpfaenger} */
function liveTextSchreiber(jobId) {
  const schreibe = einerNachDemAnderen(jobId);
  let letzterSchreibMs = 0;
  let letzterVersuch = 1;
  return (texte) => {
    const jetzt = Date.now();
    const versuch = (texte && texte.versuch) || 1;
    if (versuch === letzterVersuch && jetzt - letzterSchreibMs < 2000) return;
    letzterSchreibMs = jetzt;
    letzterVersuch = versuch;
    schreibe(texte);
  };
}

/** Was der Mensch sieht, wenn der KI-Aufruf scheiterte. Konfigurationsfehler
   zuerst: Ein fehlender oder ungueltiger Einstellungssatz sieht aus wie ein
   Serverfehler, ist aber einer, den NUR wir beheben koennen — und er dauert
   an, bis das jemand tut. Wer das nicht unterscheidet, schickt Nutzer in ein
   sinnloses "gleich nochmal versuchen".
   @param {Fehler} err */
function sperrgrundAus(err) {
  if (err && err.code === "config_missing") return "blocked.configMissing";
  return istUeberlast(err) ? "blocked.overloaded" : "blocked.apiError";
}

/** DER EINE AUFRUF: Beschreibung und beide Profile aus dem Foto. Scheitert er,
   gibt es leere Profile und den Sperrgrund. Die gemessene Zeit steht danach in
   `lauf.kiMs`.
   @param {typeof import("./mistral")} mistral
   @param {{ buffer: Buffer, mimeType: string }} foto
   @param {Restbudget} restbudget
   @param {string} lang
   @param {Lauf} lauf
   @returns {Promise<{ profiles: KiErgebnis, sperrgrund: string|null }>} */
async function frageKi(mistral, foto, restbudget, lang, lauf) {
  const { messung } = lauf;
  const kiStart = Date.now();
  let antwort;
  try {
    const opts = { messung, onLiveText: liveTextSchreiber(lauf.jobId) };
    const profiles = await mistral.runSingleLargeCall(foto.buffer, foto.mimeType, restbudget, lang, opts);
    antwort = { profiles, sperrgrund: null };
  } catch (err) {
    antwort = { profiles: { normal: null, boost: null }, sperrgrund: sperrgrundAus(/** @type {Fehler} */ (err)) };
    messung.kiFehler = err;
  }
  /* Guthaben leer (402)? Dann Push ueber den Aufraeumdienst. Auch, wenn nur die
     Nachfrage nach fehlenden Karten daran scheiterte. Wirft nie. */
  await vermerkeAblehnung(messung.kiFehler);
  lauf.kiMs += Date.now() - kiStart;
  return antwort;
}

/** Der Analyse-Aufruf liefert subject + visible_text als Felder im JSON. Beide
   werden als FELDER ausgewertet (BUG-2026-10-03-05): Das Motiv entscheidet
   sich am Wert von subject, die Datenschutz-Warnung ("das hast du ungewollt
   verraten") am Wert von visible_text. Der zusammengesetzte Text aus Profil
   und Karten dient nur der Auswahl der Tierart und der Kennzeichen-Suche —
   eine Zeile darin entscheidet nichts. Fehlen die Felder, gilt: Mensch,
   kein sichtbarer Text.
   @param {KiErgebnis} profiles */
function motivUndRisiken(profiles) {
  const pseudoDescription = buildPseudoDescription(profiles.normal);
  const visibleText = typeof profiles.visibleText === "string" ? profiles.visibleText.trim() : "";
  const beschreibung = [pseudoDescription, visibleText].filter(Boolean).join("\n");
  const motiv = classifySubject(profiles.subject, beschreibung);
  const privacyRisks = buildPrivacyRisks({ visibleText, fullDescription: pseudoDescription });
  return { motiv, privacyRisks };
}

/** Was die KI zum Alter sagte — fuer den Werbe-Auftrag wie fuer den Filter.
 * @param {KiErgebnis} profiles */
const altersAngaben = (profiles) => ({
  alterText: profiles.alterAnker || undefined,
  alterUnlesbar: profiles.alterUnlesbar === true,
});

/** v2.8: Beast-Werbung in einem zweiten, kleinen Aufruf ohne Bild erzeugen.
   Im gemeinsamen Aufruf klebt sie an der Produktwelt des Fotos statt an der
   Schwachstelle (gemessen ueber fuenf A/B-Runden). Faellt der Aufruf aus,
   bleibt die Liste aus dem Hauptaufruf stehen — die Analyse scheitert nie
   daran.
   @param {typeof import("./mistral")} mistral
   @param {KiErgebnis} profiles
   @param {string} lang
   @param {Lauf} lauf */
async function ersetzeBeastWerbung(mistral, profiles, lang, lauf) {
  if (!hasCategories(profiles.boost) || typeof mistral.generateBeastAds !== "function") return;
  if (!(await isBeastAdsCallEnabledSafe())) return;
  const { messung } = lauf;
  const werbeStart = Date.now();
  try {
    const liste = profiles.normal?.ad_targeting;
    const neueAds = await mistral.generateBeastAds(profiles.boost, liste, lang, messung, altersAngaben(profiles));
    if (neueAds) /** @type {Profil} */ (profiles.boost).ad_targeting = neueAds;
    /* Geht das Guthaben genau hier aus, scheitert nur die Werbung. */
    await vermerkeAblehnung(messung.werbeFehler);
  } catch (err) {
    /* Nie die Analyse daran scheitern lassen — die Liste aus dem
       Hauptaufruf bleibt als Rueckfall stehen. */
    console.log(JSON.stringify({ step: "beast-ads-skip", error: meldungOhneInhalt(/** @type {Fehler} */ (err)) }));
  }
  lauf.kiMs += Date.now() - werbeStart;
}

/** Ein Profil, wie der Browser es bekommt: nur diese vier Felder, nie `undefined`.
 * @param {KiProfil|null} profil
 * @returns {Profil} */
function fuerDieAnzeige(profil) {
  const p = profil || {};
  return {
    categories: p.categories || {},
    ad_targeting: p.ad_targeting || [],
    manipulation_triggers: p.manipulation_triggers || [],
    profileText: p.profileText || "",
  };
}

/** Tier-Easter-Egg: Nur reines Tier-Bild → vordefinierte Profile.
   Die frueher hier stehende Widerspruchspruefung ist mit dem Audit
   2026-08-10 entfernt — sie pruefte nicht die Bildbeschreibung, sondern
   den erzeugten Profiltext (siehe animal.js).
   @param {string|null} animalType
   @param {string} lang
   @param {{ privacyRisks: string[], exif: Kameradaten }} angaben
   @returns {Ergebnis} */
function tierErgebnis(animalType, lang, { privacyRisks, exif }) {
  const { normalProfile, boostProfile } = buildAnimalProfiles(animalType || "generic", lang);
  return {
    profiles: { normal: normalProfile, boost: boostProfile },
    privacyRisks,
    exif,
    meta: { mode: "animal" },
  };
}

/** @param {typeof import("./mistral")} mistral
 * @param {KiErgebnis} profiles
 * @param {string} lang
 * @param {Lauf} lauf
 * @param {{ subject: string, privacyRisks: string[], exif: Kameradaten }} angaben
 * @returns {Promise<Ergebnis>} */
async function profilErgebnis(mistral, profiles, lang, lauf, { subject, privacyRisks, exif }) {
  await ersetzeBeastWerbung(mistral, profiles, lang, lauf);
  /* Serverseitiges Netz, bevor irgendetwas ausgeliefert wird: Pornografie,
     Waffen und Extremismus fliegen immer raus, Gluecksspiel/Kredit/Alkohol
     zusaetzlich bei moeglicherweise Minderjaehrigen (Schwelle mit Puffer,
     siehe minor-safety.js). Ein Modell KANN die Prompt-Regel ignorieren —
     im Modellvergleich ist genau das passiert. */
  /** @type {Kinderschutzbericht} */
  const safety = applyMinorSafety(profiles, { lang, ...altersAngaben(profiles) });
  loggeMinorSafety(safety, lang);
  return {
    profiles: { normal: fuerDieAnzeige(profiles.normal), boost: fuerDieAnzeige(profiles.boost) },
    privacyRisks,
    exif,
    /* alterUnlesbar (17.09.2026): Die Alterskarte zeigt dann einen festen
       Satz; der Realitaets-Check fragt das Alter nicht ab. Nur Ja/Nein. */
    meta: {
      mode: "multimodal",
      subject,
      alterUnlesbar: safety.alterUnlesbar === true,
    },
  };
}

/** Kein Profil. "zu sensibel" steht nur da, wenn die KI wirklich
   abgelehnt hat (istAbsage, mistral-nachfrage.js); eine leere oder kaputte
   Antwort ist ein Fehler (P3-K05).
   @param {string|null} sperrgrund
   @param {KiErgebnis} profiles
   @param {{ privacyRisks: string[], exif: Kameradaten }} angaben
   @returns {Ergebnis} */
function gesperrtesErgebnis(sperrgrund, profiles, { privacyRisks, exif }) {
  const ohneFehler = profiles.absage === true ? "blocked.profileBlocked" : "blocked.apiError";
  return {
    profiles: null,
    blockedReason: sperrgrund || ohneFehler,
    privacyRisks,
    exif,
    meta: { mode: "blocked" },
  };
}

/**
 * Führt die Analyse für einen Job aus.
 * @param {Auftrag} job
 * @returns {Promise<{result: Ergebnis, success: boolean, kennzahlen: Kennzahlen}>}
 *          result hat dieselbe Struktur wie die synchrone /analyze-Antwort;
 *          success=false bei einem blocked-Ergebnis; kennzahlen siehe
 *          kennzahlenAus.
 */
async function runPipeline(job) {
  const mistral = getMistral();
  const start = Date.now();
  /* Das Zeitbudget kommt aus dem Einstellungssatz. Frueher stand hier der
     Code-Wert — wer das Budget umstellte, aenderte damit NICHT, wie lange
     dieser Lauf sich tatsaechlich Zeit liess. */
  const { requestBudgetMs } = await werteOderFehler();
  const remainingBudget = () => Math.max(0, requestBudgetMs - (Date.now() - start));
  const lang = job.lang || "de";
  const exif = job.exif || {};
  /** @type {Lauf} */
  const lauf = { jobId: job.id, messung: {}, kiMs: 0 };
  const fertig = (/** @type {Ergebnis} */ result, /** @type {boolean} */ success) => ({
    result,
    success,
    kennzahlen: kennzahlenAus(lauf.messung, lauf.kiMs),
  });

  const { buffer, mimeType } = await loadImage(/** @type {string} */ (job.imagePath));
  const { profiles, sperrgrund } = await frageKi(mistral, { buffer, mimeType }, remainingBudget, lang, lauf);
  const { motiv, privacyRisks } = motivUndRisiken(profiles);

  if (!motiv.hasPerson && motiv.hasAnimal) {
    return fertig(tierErgebnis(motiv.animalType, lang, { privacyRisks, exif }), true);
  }
  if (hasCategories(profiles.normal) || hasCategories(profiles.boost)) {
    const { subject } = motiv;
    return fertig(await profilErgebnis(mistral, profiles, lang, lauf, { subject, privacyRisks, exif }), true);
  }
  return fertig(gesperrtesErgebnis(sperrgrund, profiles, { privacyRisks, exif }), false);
}

module.exports = { runPipeline };
