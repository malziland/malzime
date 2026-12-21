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
const { vermerkeAblehnung } = require("./guthaben-wache");

/* Die kleinen Entscheidungen — ausgelagert, damit sie einzeln pruefbar sind. */
const {
  isBeastAdsCallEnabledSafe,
  getMistral,
  buildPseudoDescription,
  loggeMinorSafety,
  hasCategories,
} = require("./job-helfer");

/* Die Kennzahlen eines Laufs: Dauer der KI-Aufrufe (Uhrzeit, samt Warten auf
   einen Platz, Neuversuch, Nachfrage und Werbe-Aufruf), zusaetzliche Versuche
   und Textmenge fuer die dauerhaften Zaehler (statistik.js); seit 21.10.2026
   dazu das Ergebnis des Werbe-Aufrufs ("ok", "leer", "aussetzer", "fehler")
   fuer die Werbe-Wache (werbe-wache.js) — nur, wenn er lief. Keine Kennung,
   kein Inhalt. Sie reisen mit dem Ergebnis in den Auftrag (jobs.completeJob)
   und gehen mit ihm weg. */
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

/**
 * Führt die Analyse für einen Job aus.
 * @returns {Promise<{result: object, success: boolean, kennzahlen: object}>}
 *          result hat dieselbe Struktur wie die synchrone /analyze-Antwort;
 *          success=false bei einem blocked-Ergebnis; kennzahlen siehe
 *          kennzahlenAus.
 */
async function runPipeline(job) {
  const mistral = getMistral();
  const start = Date.now();
  const { werte, grund } = await geltendeWerte();
  if (!werte) {
    const fehler = new Error(`Betriebswerte fehlen: ${grund || "unbekannt"}`);
    fehler.code = "config_missing";
    throw fehler;
  }
  const budgetMs = werte.requestBudgetMs;
  /* Das Zeitbudget kommt aus dem Einstellungssatz. Frueher stand hier der
     Code-Wert — wer das Budget umstellte, aenderte damit NICHT, wie lange
     dieser Lauf sich tatsaechlich Zeit liess. */
  const remainingBudget = () => Math.max(0, budgetMs - (Date.now() - start));
  const lang = job.lang || "de";
  const exif = job.exif || {};

  const { buffer, mimeType } = await loadImage(job.imagePath);

  let profiles = { normal: null, boost: null };
  let quotaError = false;
  /* Fehlender oder ungueltiger Einstellungssatz — unser Fehler, nicht der des
     Nutzers, und er besteht fort, bis ihn jemand behebt. */
  let configMissing = false;
  let pipelineError = false;
  /* Live-Text-Strom (v3.0, fest eingebaut seit 10.09.2026, vorher Flag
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
     Die Schreibvorgaenge laufen NACHEINANDER: Zwei gleichzeitige
     update-Aufrufe kommen in Firestore in beliebiger Reihenfolge an, und eine
     spaete Welle des ersten Versuchs koennte die leere des zweiten
     ueberschreiben. Hoechstens einer ist unterwegs, dahinter wartet nur der
     JUENGSTE Stand — bei langsamer Datenbank staut sich nichts (jede Welle
     traegt den ganzen Stand). setLiveText wirft nie. */
  let letzterSchreibMs = 0;
  let letzterVersuch = 1;
  let schreibtGerade = false;
  let wartend = null;
  const schreibe = (texte) => {
    if (schreibtGerade) {
      wartend = texte;
      return;
    }
    schreibtGerade = true;
    Promise.resolve(setLiveText(job.id, texte)).then(() => {
      schreibtGerade = false;
      const naechste = wartend;
      wartend = null;
      if (naechste) schreibe(naechste);
    });
  };
  const messung = {};
  let kiMs = 0;
  const opts = {
    messung,
    onLiveText: (texte) => {
      const jetzt = Date.now();
      const versuch = (texte && texte.versuch) || 1;
      if (versuch === letzterVersuch && jetzt - letzterSchreibMs < 2000) return;
      letzterSchreibMs = jetzt;
      letzterVersuch = versuch;
      schreibe(texte);
    },
  };
  const kiStart = Date.now();
  try {
    profiles = await mistral.runSingleLargeCall(buffer, mimeType, remainingBudget, lang, opts);
  } catch (err) {
    if (err && err.code === "config_missing") configMissing = true;
    if (istUeberlast(err)) quotaError = true;
    else pipelineError = true;
    messung.kiFehler = err;
  }
  /* Guthaben leer (402)? Dann Push ueber den Aufraeumdienst. Auch, wenn nur die
     Nachfrage nach fehlenden Karten daran scheiterte. Wirft nie. */
  await vermerkeAblehnung(messung.kiFehler);
  kiMs += Date.now() - kiStart;

  /* Der Analyse-Aufruf liefert subject + visible_text als Felder im JSON. Beide
     werden als FELDER ausgewertet (BUG-2026-10-03-05): Das Motiv entscheidet
     sich am Wert von subject, die Datenschutz-Warnung ("das hast du ungewollt
     verraten") am Wert von visible_text. Der zusammengesetzte Text aus Profil
     und Karten dient nur der Auswahl der Tierart und der Kennzeichen-Suche —
     eine Zeile darin entscheidet nichts. Fehlen die Felder, gilt: Mensch,
     kein sichtbarer Text. */
  const pseudoDescription = buildPseudoDescription(profiles.normal);
  const visibleText = typeof profiles.visibleText === "string" ? profiles.visibleText.trim() : "";
  const beschreibung = [pseudoDescription, visibleText].filter(Boolean).join("\n");
  const { subject, hasPerson, hasAnimal, animalType } = classifySubject(profiles.subject, beschreibung);
  const privacyRisks = buildPrivacyRisks({ visibleText, fullDescription: pseudoDescription });

  /* Tier-Easter-Egg: Nur reines Tier-Bild → vordefinierte Profile.
     Die frueher hier stehende Widerspruchspruefung ist mit dem Audit
     2026-08-10 entfernt — sie pruefte nicht die Bildbeschreibung, sondern
     den erzeugten Profiltext (siehe animal.js). */
  if (!hasPerson && hasAnimal) {
    const { normalProfile, boostProfile } = buildAnimalProfiles(animalType || "generic", lang);
    return {
      result: {
        profiles: { normal: normalProfile, boost: boostProfile },
        privacyRisks,
        exif,
        meta: { mode: "animal" },
      },
      success: true,
      kennzahlen: kennzahlenAus(messung, kiMs),
    };
  }

  const hasAnyProfile = hasCategories(profiles.normal) || hasCategories(profiles.boost);
  if (hasAnyProfile) {
    /* v2.8: Beast-Werbung in einem zweiten, kleinen Aufruf ohne Bild erzeugen.
       Im gemeinsamen Aufruf klebt sie an der Produktwelt des Fotos statt an der
       Schwachstelle (gemessen ueber fuenf A/B-Runden). Faellt der Aufruf aus,
       bleibt die Liste aus dem Hauptaufruf stehen — die Analyse scheitert nie
       daran. */
    if (
      profiles.boost &&
      hasCategories(profiles.boost) &&
      typeof mistral.generateBeastAds === "function" &&
      (await isBeastAdsCallEnabledSafe())
    ) {
      const werbeStart = Date.now();
      try {
        const neueAds = await mistral.generateBeastAds(profiles.boost, profiles.normal?.ad_targeting, lang, messung, {
          alterText: profiles.alterAnker || undefined,
          alterUnlesbar: profiles.alterUnlesbar === true,
        });
        if (neueAds) profiles.boost.ad_targeting = neueAds;
        /* Geht das Guthaben genau hier aus, scheitert nur die Werbung. */
        await vermerkeAblehnung(messung.werbeFehler);
      } catch (err) {
        /* Nie die Analyse daran scheitern lassen — die Liste aus dem
           Hauptaufruf bleibt als Rueckfall stehen. */
        console.log(JSON.stringify({ step: "beast-ads-skip", error: err.message }));
      }
      kiMs += Date.now() - werbeStart;
    }

    /* Serverseitiges Netz, bevor irgendetwas ausgeliefert wird: Pornografie,
       Waffen und Extremismus fliegen immer raus, Gluecksspiel/Kredit/Alkohol
       zusaetzlich bei moeglicherweise Minderjaehrigen (Schwelle mit Puffer,
       siehe minor-safety.js). Ein Modell KANN die Prompt-Regel ignorieren —
       im Modellvergleich ist genau das passiert. */
    const safety = applyMinorSafety(profiles, {
      lang,
      alterText: profiles.alterAnker || undefined,
      alterUnlesbar: profiles.alterUnlesbar === true,
    });
    loggeMinorSafety(safety, lang);
    const n = profiles.normal || {};
    const b = profiles.boost || {};
    return {
      result: {
        profiles: {
          normal: {
            categories: n.categories || {},
            ad_targeting: n.ad_targeting || [],
            manipulation_triggers: n.manipulation_triggers || [],
            profileText: n.profileText || "",
          },
          boost: {
            categories: b.categories || {},
            ad_targeting: b.ad_targeting || [],
            manipulation_triggers: b.manipulation_triggers || [],
            profileText: b.profileText || "",
          },
        },
        privacyRisks,
        exif,
        /* alterUnlesbar (17.09.2026): Die Alterskarte zeigt dann einen festen
           Satz; der Realitaets-Check fragt das Alter nicht ab. Nur Ja/Nein. */
        meta: {
          mode: "multimodal",
          subject,
          alterUnlesbar: safety.alterUnlesbar === true,
        },
      },
      success: true,
      kennzahlen: kennzahlenAus(messung, kiMs),
    };
  }

  let blockedReason;
  /* Konfigurationsfehler zuerst: Er sieht aus wie ein Serverfehler, ist aber
     einer, den NUR wir beheben koennen — und er dauert an, bis das jemand tut.
     Wer das nicht unterscheidet, schickt Nutzer in ein sinnloses "gleich
     nochmal versuchen". Und "zu sensibel" steht nur da, wenn die KI wirklich
     abgelehnt hat (istAbsage, mistral-nachfrage.js); eine leere oder kaputte
     Antwort ist ein Fehler (P3-K05). */
  if (configMissing) blockedReason = "blocked.configMissing";
  else if (quotaError) blockedReason = "blocked.overloaded";
  else if (pipelineError) blockedReason = "blocked.apiError";
  else if (profiles.absage === true) blockedReason = "blocked.profileBlocked";
  else blockedReason = "blocked.apiError";

  return {
    result: {
      profiles: null,
      blockedReason,
      privacyRisks,
      exif,
      meta: { mode: "blocked" },
    },
    success: false,
    kennzahlen: kennzahlenAus(messung, kiMs),
  };
}

module.exports = { runPipeline };
