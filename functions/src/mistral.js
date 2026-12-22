"use strict";

/**
 * mistral.js — Mistral-Anbieter (einziger KI-Anbieter seit v1.6.0).
 *
 *   - runSingleLargeCall(buffer, mimeType, remainingBudget, lang, opts)
 *       → { normal, boost, subject, visibleText }
 *   - generateBeastAds(boostProfile, standardAds, lang) → Liste | null
 *
 * Architektur: EIN Aufruf an Mistral Large (MISTRAL_MODEL, multimodal)
 * liefert Bildbeschreibung und beide Profile; ein zweiter, kleiner Aufruf ohne
 * Bild erzeugt die Beast-Werbung. Den aelteren Drei-Aufruf-Weg (Large
 * beschreibt, Small profiliert) gibt es seit 10.09.2026 nicht mehr.
 *
 * API-Key kommt aus process.env.MISTRAL_API_KEY_EU (Firebase Secret, EU-gebunden; lokal MISTRAL_API_KEY).
 */

const { modellEinstellungen, wirksameZeitgrenzeMs } = require("./config");
const { kurzauftragFuer, WERBE_SCHEMA } = require("./kurzauftrag");
const { loadPrompts } = require("./i18n");
const { parseSafely } = require("./json-repair");
/* AUFGETEILT 31.08.2026: Das Auseinandernehmen der Antworten steht jetzt in
   einer eigenen Datei — reine Funktionen, kein Netz, kein Zustand. */

/* DRITTER SCHNITT 31.08.2026: Der Netzzugriff liegt in einer eigenen Datei.
   Sie ruft nichts von hier auf — die Richtung stimmt. */
const {
  betriebswerteOderAbbruch,
  callMistralRaw,
  callMistralRawUnthrottled,
  isRateLimitError,
  setFetchForTest,
  _setLiveIntervalMsForTest,
} = require("./mistral-http");
const { istKurzerAussetzer } = require("./ueberlast");
const {
  ursacheVon,
  meldeAbbruchMitNeuversuch,
  mitEinemNeuversuchBeiAbbruch,
  neuversuchNachZeitgrenze,
  neuversuchNachLeererAntwort,
  hatRettbarenTeiltext,
} = require("./verbindungsfehler");
const { meldungOhneInhalt } = require("./protokoll-ohne-inhalt");

const { extrahiereLiveText, escapeXml, ohneWerbeAbsagen } = require("./mistral-antwort");
const { fehlendeTeile, ergaenze, istAbsage, ohneAbsageFazit } = require("./mistral-nachfrage");
const { baueErgebnis } = require("./mistral-ergebnis");
const { WERBE_ANFORDERUNG } = require("./minor-safety");
const { kindBis13 } = require("./alters-auslese");

/** Fuer den Werbe-Auftrag: Beginnt die Altersspanne bei 13 oder darunter?
   Gelesen wird der Altersanker, nie die Karte: Dort steht auch der Beleg-Satz
   („der Kopf passt 7-mal …“), dessen Zahl einen Erwachsenen zum Kind machte.
   Ist das Alter nicht lesbar oder nicht genannt, gilt der Auftrag fuer Kinder.
   @param {Altersangabe} [alter] */
function istKindBis13({ alterText, alterUnlesbar } = {}) {
  return alterUnlesbar === true || kindBis13(alterText || "") !== false;
}

const { BRAND_BLOCKLIST_SETS, buildBrandBlocklistBlock, waehleAuftrag } = require("./auftrag-wechsel");

/* MISTRAL_SINGLE_LARGE_MAX_TOKENS steht seit v3.3.1 in `config.js`, direkt
   neben MISTRAL_SINGLE_LARGE_TIMEOUT_MS: Die beiden Werte sind nur gemeinsam
   richtig, und getrennt aufgestellt sah jeder fuer sich plausibel aus. */

/* Was am Auftrag je Analyse wechselt (Marken-Sperre, Formvorlage), steht seit
   13.10.2026 in auftrag-wechsel.js. */

/* EINE Vorlage je Analyse — auch die Nachfrage nach fehlenden Karten und
   ein Neuversuch nach Verbindungsabriss laufen mit derselben.
   Die Vorlage steht am ENDE der system-Nachricht und wechselt. Mistral
   nutzt den gleichen Anfang weiter: Ein Treffer im Zwischenspeicher deckt
   entweder die ganze Nachricht (dieselbe Vorlage) oder den Teil vor der
   Vorlage. Gemessen an der echten Schnittstelle am 13.10.2026:
     - 24 Analysen mit Foto, drei gleichzeitig, zufaellige Vorlage:
       Treffer bei 11 von 24 (je 70-89 % der Eingabe), Dauer wie zuvor.
     - Analysen einzeln nacheinander im Abstand von rund 50 s: Treffer bei
       4 von 60; mit dem frueheren einen Beispiel waren es am selben Tag
       8 von 12. Im Einzelbetrieb der Live-Seite griff der Zwischenspeicher
       allerdings schon vorher selten (3 von 26 am Vorabend).
   Eine eigene zweite system-Nachricht fuer die Vorlage brachte nichts.
   Bedingung fuer jeden Treffer: Der Teil vor der Vorlage aendert sich nie
   (prompt-vorlagen.test.js, mistral.test.js). */
/* v2.5: Nachrichten-Aufbau haengt vom Caching ab — MESSERGEBNIS, nicht Theorie:
     ohne Cache: user[ text, bild ]        (Struktur bis v2.4, unveraendert)
     mit Cache:  system(text) + user[bild]
   Gemessen an der echten API mit wechselnden Bildern:
     - Text+Bild in EINER user-Message  => 0% Treffer (Mistral cacht einen
       multimodalen content-Array offenbar nur als Ganzes; da das Bild pro
       Anfrage wechselt, faellt der komplette Praefix aus dem Cache).
     - Text als eigene system-Message    => 82-100% Treffer.
     - Text als eigene *user*-Message    => 0% Treffer. Der Rollenwechsel ist
       also nicht umgehbar, blosses Auftrennen genuegt nicht.
   Qualitaetsgegenprobe (3 Demo-Bilder, volle Analysen, beide Strukturen):
   identische hard_facts, 0 fehlende Karten, gleiche Ausgabelaenge.
   Seit 10.09.2026 ist das der einzige Aufbau; bis dahin liess ein Flag den
   alten (ohne Cache) zu. */
/* v2.7: Marken-Sperre gegen Wiederholung. Sie sitzt bewusst HINTER dem Bild
   in der user-Message — dort war ohnehin nie Cache, die Rotation kostet also
   KEINEN Treffer. Waere sie im system-Teil, wechselte der statische Anfang
   bei jeder Analyse und die Trefferquote fiele auf 0 (siehe v2.5-Messung
   oben). Statisch oben, dynamisch unten. */
/**
 * Was an Mistral geht: `aufruf` (Cache-Schluessel, Schema) und
 * `nachrichten(zusatz)`. Vorlage und Marken-Sperre sind danach fest, der
 * Zusatz (Hinweis der Nachfrage) steht ganz am Ende.
 * @param {{ imageBuffer: Buffer, mimeType: string, lang: string, modell: string, prompts: Auftragstexte, opts: AnalyseOptionen }} angaben
 */
function baueAuftrag({ imageBuffer, mimeType, lang, modell, prompts, opts }) {
  const sprache = lang || "de";
  const dataUrl = `data:${mimeType || "image/jpeg"};base64,${imageBuffer.toString("base64")}`;
  const kurz = modellEinstellungen(modell).kurzauftrag ? kurzauftragFuer(sprache) : null;
  const auftrag = waehleAuftrag(kurz ? { singleLargePromptVarianten: kurz.varianten } : prompts, opts.musterIndex);
  const blocklistBlock = buildBrandBlocklistBlock(lang, opts.blocklistIndex);
  return {
    /* v2.5: Cache-Schluessel pro Sprache — de und en haben verschiedene Prompts
       und damit verschiedene Praefixe. Ein gemeinsamer Key wuerde die Trefferquote
       nur verwaessern. Konstant, ohne Nutzerbezug (siehe baueAnfrage in mistral-http.js). */
    aufruf: {
      cacheKey: `malzime-single-large-${kurz ? "kurz-" : ""}${sprache}`,
      antwortSchema: kurz ? kurz.schema : undefined,
    },
    nachrichten: (zusatz = "") => [
      { role: "system", content: auftrag },
      {
        role: "user",
        content: [
          { type: "image_url", image_url: dataUrl },
          { type: "text", text: blocklistBlock + zusatz },
        ],
      },
    ],
  };
}

/** Der erste Versuch riss ab, seine Karten sind aufgehoben. Hat der zweite
   weniger, gelten die aufgehobenen, ergaenzt um das, was nur der zweite hat —
   nach denselben Regeln wie bei der Nachfrage (Schluss-Audit 22.12.2026, S3-K01).
   @param {KiAntwort|null} aufgehoben
   @param {KiAntwort|null} zweite */
function dasVollstaendigere(aufgehoben, zweite) {
  if (!aufgehoben || !zweite) return zweite || aufgehoben;
  ohneAbsageFazit(zweite);
  const fehlt = (/** @type {KiAntwort} */ antwort) => {
    const { standard, beast } = fehlendeTeile(antwort);
    return standard.length + beast.length;
  };
  if (fehlt(zweite) <= fehlt(aufgehoben)) return zweite;
  ergaenze(aufgehoben, zweite);
  return aufgehoben;
}

/**
 * Fragt die KI, hoechstens zweimal. `frage(name, onLiveText)` ist ein Versuch.
 *
 * Workshop 01.10.2026: Reisst die Verbindung ab (nicht: Antwort von
 * Mistral, unser Zeitlimit), wird EINMAL neu gefragt, mit dem Restbudget.
 * Der gezeigte Text stammt dann aus einer verworfenen Antwort: Jede Welle des
 * Neuversuchs traegt `versuch: 2`, die erste kommt sofort und leer — der
 * Bildschirm faengt sichtbar von vorn an (jobs.setLiveText, live-anzeige.js
 * vonVornBeginnen). Weil er streamt, kann auch sein Teiltext gerettet werden.
 * Bringt er nichts, gelten die Karten, die der erste schon lieferte (S3-K03).
 * @param {(versuch: string, live?: LiveEmpfaenger) => Promise<KiAntwort|null>} frage
 * @param {LiveEmpfaenger|undefined} onLiveText
 * @param {Restbudget|undefined} remainingBudget
 */
async function frageMitNeuversuch(frage, onLiveText, remainingBudget) {
  const liveNeu = onLiveText && ((/** @type {LiveStand} */ texte) => onLiveText({ ...texte, versuch: 2 }));
  let zweiterVersuchLief = false;
  const zweiterVersuch = () => {
    try {
      if (liveNeu) liveNeu({ standard: "", beast: null });
    } catch (_) {
      /* still: Der Live-Text ist Komfort, nie Pflicht. */
    }
    zweiterVersuchLief = true;
    return frage("neuversuch", liveNeu);
  };
  /** @type {KiAntwort|null} */
  let aufgehoben = null;
  const ersterVersuch = () =>
    frage("first", onLiveText).catch((err) => {
      aufgehoben = err.geretteteKarten || null;
      throw err;
    });
  try {
    const parsed = await mitEinemNeuversuchBeiAbbruch(ersterVersuch, zweiterVersuch);
    if (!zweiterVersuchLief && neuversuchNachLeererAntwort(parsed, remainingBudget)) return await zweiterVersuch();
    return dasVollstaendigere(aufgehoben, parsed);
  } catch (err) {
    if (aufgehoben) return aufgehoben;
    throw err;
  }
}

/** Zeile zur Nachfrage nach fehlenden Karten.
 * @param {string} status
 * @param {object} angaben */
function meldeNachfrage(status, angaben) {
  console.log(JSON.stringify({ step: "mistral-single-large-details", status, ...angaben }));
}

/**
 * Fehlen in einer lesbaren Antwort Karten oder das Fazit, einmal danach fragen und in `parsed`
 * nachtragen. `frage(hinweis)` ist die Nachfrage; scheitert sie, bleibt es bei
 * der ersten Antwort.
 *
 * v2.5: Der Hinweis gehoert in die user-Message, NICHT in die system-Message —
 * sonst aendert sich der statische Anfang und der Treffer faellt aus. Statisch
 * oben, dynamisch unten. Die Marken-Sperre gilt auch hier: Sonst duerfte das
 * Modell im zweiten Anlauf wieder auf die verbrauchten Marken zurueckfallen.
 * @param {KiAntwort} parsed
 * @param {Auftragstexte} prompts
 * @param {(hinweis: string) => Promise<KiAntwort|null>} frage
 */
async function ergaenzeFehlendeKarten(parsed, prompts, frage) {
  ohneAbsageFazit(parsed);
  const missing = fehlendeTeile(parsed);
  if (missing.standard.length === 0 && missing.beast.length === 0) return;
  /* Der Satz steht in der Sprache der Analyse (P3-K06). */
  const hinweis = prompts.nachfrageHinweis(missing);
  meldeNachfrage("incomplete-retry", { missingStandard: missing.standard, missingBeast: missing.beast });
  try {
    const nachgeliefert = await frage(hinweis);
    if (!nachgeliefert) return;
    ohneAbsageFazit(nachgeliefert);
    ergaenze(parsed, nachgeliefert);
    /* Was jetzt noch fehlt, bleibt leer: ins Protokoll, nur die Namen (S3-K04). */
    const nochImmer = fehlendeTeile(parsed);
    if (nochImmer.standard.length + nochImmer.beast.length === 0) return;
    meldeNachfrage("incomplete-final", { missingStandard: nochImmer.standard, missingBeast: nochImmer.beast });
  } catch (err) {
    meldeNachfrage("incomplete-retry-failed", { error: meldungOhneInhalt(/** @type {Fehler} */ (err)) });
  }
}

/** ── v2.2: Single-Large-Call ──
   Macht in EINEM Large-Call:
     Bild sehen + Beschreibung + hard_facts + ads + triggers + Standard + Beast.
   Hat die fruehere Kette aus drei Aufrufen (Beschreibung + 2× Profil)
   abgeloest; Token-Einsparung in lokalen Tests (3 Bilder): ~70%
   (21.300 → ~5.700). Die Kette selbst ist seit 10.09.2026 ausgebaut.
   @param {Buffer} imageBuffer
   @param {string} mimeType
   @param {Restbudget|undefined} remainingBudget
   @param {string} lang
   @param {AnalyseOptionen} [opts]
   @returns {Promise<KiErgebnis>} */
async function runSingleLargeCall(imageBuffer, mimeType, remainingBudget, lang, opts = {}) {
  const prompts = loadPrompts(lang || "de");
  /* WELCHES MODELL RECHNET (seit 19.11.2026 im Einstellungssatz, Feld `modell`,
     betriebsprofil.js). Der erste Aufruf einer Analyse liest es und legt es auf
     die Messung der Analyse; Neuversuch, Nachfrage und Werbe-Aufruf nehmen es von
     dort. So wechselt eine Analyse nie mitten drin das Modell, auch wenn jemand
     gerade umschaltet. Es bestimmt auch den Auftrag. */
  const { modell } = await betriebswerteOderAbbruch();
  const { aufruf, nachrichten } = baueAuftrag({ imageBuffer, mimeType, lang, modell, prompts, opts });

  /* v3.0 Phase 1: Live-Text-Callback — optional von aussen (Worker) gesetzt.
     Die NACHFRAGE nach fehlenden Karten laeuft ohne ihn: Sie folgt nur auf ein
     parsebares Ergebnis, dessen Profiltexte laengst komplett angekommen sind. */
  const onLiveText = typeof opts.onLiveText === "function" ? opts.onLiveText : undefined;

  /* Dauer der Versuche mit Antwort, addiert: Die 30-Tage-Zeile entsteht
     HOECHSTENS EINMAL je Analyse, auch wenn nachgefragt wird (siehe
     loggeKiDauer). */
  /* `opts.messung` (statistik.js) ist dieses Objekt: Textmenge und zusaetzliche
     Versuche, lesbar auch, wenn der Aufruf wirft — nicht fuer die 30-Tage-Zeile. */
  const dauer = Object.assign(opts.messung || {}, { httpMs: 0, waitMs: 0, wiederholungen: 0, gemessen: false, modell });
  /** @type {(attemptLabel: string, live?: LiveEmpfaenger, zusatz?: string) => Promise<KiAntwort|null>} */
  const frage = (attemptLabel, live, zusatz) =>
    callSingleLarge({ messages: nachrichten(zusatz), remainingBudget, attemptLabel, aufruf, onLiveText: live, dauer });

  const parsed = await frageMitNeuversuch(frage, onLiveText, remainingBudget);
  if (parsed) await ergaenzeFehlendeKarten(parsed, prompts, (hinweis) => frage("retry", undefined, hinweis));

  if (dauer.gemessen) loggeKiDauer(dauer);

  const absage = dauer.absage === true;
  if (!parsed) return { normal: null, boost: null, subject: "", visibleText: "", absage };
  return baueErgebnis(parsed, absage, prompts);
}

/* ── v2.8: Zweiter Aufruf nur fuer die Beast-Werbung ──────────────────────
   Bekommt KEIN Bild, sondern nur den fertigen Beast-Text. Fuenf A/B-Messungen
   haben gezeigt, dass die Werbung im gemeinsamen Aufruf an der Produktwelt des
   Fotos klebt statt an der Schwachstelle — das Bild ueberstrahlt jede
   Textanweisung. Ohne Bild sank die Produktwelt-Ueberlappung von 41 % auf 11 %.

   Der Aufruf ist klein (~870 Tokens) und laeuft auf demselben Modell wie die
   Analyse. Faellt er aus, bleibt die Werbung aus dem Hauptaufruf stehen — eine
   Analyse darf daran NIE scheitern. */
/** Textmenge und zusaetzliche Versuche eines KI-Aufrufs, aufaddiert fuer die
   dauerhaften Zaehler (statistik.js, 16.10.2026). Ohne Ziel: nichts.
   @param {Messung|null} ziel
   @param {{ promptTokens?: number, cachedTokens?: number, outputTokens?: number, wiederholungen?: number }} result */
function textmengeZaehlen(ziel, result) {
  if (!ziel || typeof ziel !== "object") return;
  const n = (/** @type {unknown} */ wert) => (typeof wert === "number" && wert > 0 ? wert : 0);
  ziel.tokenEingabe = n(ziel.tokenEingabe) + n(result.promptTokens);
  ziel.tokenZwischenspeicher = n(ziel.tokenZwischenspeicher) + n(result.cachedTokens);
  ziel.tokenAusgabe = n(ziel.tokenAusgabe) + n(result.outputTokens);
  ziel.zusatzversuche = n(ziel.zusatzversuche) + n(result.wiederholungen);
}

/** @param {KiProfil|null} boostProfile
 * @param {string[]|undefined} standardAds
 * @param {string} lang
 * @param {Messung|null} [messung]
 * @param {Altersangabe} [alter] */
async function generateBeastAds(boostProfile, standardAds, lang, messung = null, alter = {}) {
  if (!boostProfile || !boostProfile.categories) return null;
  const prompts = loadPrompts(lang || "de");
  if (typeof prompts.beastAdsSystem !== "string" || typeof prompts.beastAdsUser !== "function") return null;
  const nutzerteil = werbeNutzerteil(boostProfile, standardAds, prompts);

  try {
    /* Gleiches Modell wie die Analyse; nur ohne Messung frisch gelesen. */
    const modell = messung && messung.modell ? messung.modell : (await betriebswerteOderAbbruch()).modell;
    const result = await callMistralRaw({
      model: modell,
      /* OPS-008: system = konstante Anweisungen, user = nur das Profil.
         Der Cache greift ausschliesslich auf einem konstanten Anfang. */
      messages: [
        {
          role: "system",
          content: istKindBis13(alter) ? prompts.beastAdsSystemKind : prompts.beastAdsSystem,
        },
        { role: "user", content: nutzerteil },
      ],
      maxTokens: modellEinstellungen(modell).werbeMaxTokens,
      temperature: 0.5,
      forceJSON: true,
      antwortSchema: modellEinstellungen(modell).kurzauftrag ? WERBE_SCHEMA : undefined,
      timeoutMs: modellEinstellungen(modell).werbeZeitgrenzeMs,
      /* Konstanter Cache-Schluessel je Sprache, ohne Nutzerbezug (fest seit
         10.09.2026; vorher per Flag abschaltbar, Audit OPS-008). */
      cacheKey: `malzime-beast-ads-${lang || "de"}`,
    });
    return leseWerbung(result, modell, messung);
  } catch (err) {
    meldeWerbeFehler(/** @type {Fehler} */ (err), messung);
    return null;
  }
}

/** Das Profil als Daten fuer den Werbe-Auftrag.
   SEC-2026-08-12-18: Maskieren wie im ersten Aufruf. Alle diese Werte stammen
   mittelbar aus dem hochgeladenen Bild — ein Foto mit lesbarem Text kann
   Saetze ins Profil tragen, die hier wie Anweisungen aussehen. Ohne escapeXml
   koennte ein praepariertes Foto die Blockgrenze schliessen und den Rest des
   Prompts als eigene Anweisung fortsetzen. Warnung und Blockgrenzen stehen in
   der Prompt-Vorlage (beastAdsUser).
   @param {KiProfil} boostProfile
   @param {string[]|undefined} standardAds
   @param {Auftragstexte} prompts */
function werbeNutzerteil({ categories, profileText }, standardAds, prompts) {
  const karte = (/** @type {string} */ schluessel) =>
    escapeXml(/** @type {Karten} */ (categories)[schluessel]?.value || "");
  return prompts.beastAdsUser({
    alter: karte("alter_geschlecht"),
    verletzlichkeit: karte("verletzlichkeit"),
    gesundheit: karte("gesundheit"),
    kaufkraft: karte("kaufkraft"),
    profileText: escapeXml((profileText || "").slice(0, 700)),
    standardAds: escapeXml((Array.isArray(standardAds) ? standardAds : []).join(", ")),
  });
}

/** Liest die Werbeliste aus der Antwort, protokolliert und zaehlt. Liste oder null.
 * @param {KiAufrufErgebnis} result
 * @param {string} modell
 * @param {Messung|null} messung */
function leseWerbung(result, modell, messung) {
  textmengeZaehlen(messung, result);
  const parsed = parseSafely(result.text, { requireSchema: false });
  /* Der ganze angeforderte Vorrat geht weiter: Aus ihm zieht der
     Kinderschutz-Filter nach dem Streichen die gezeigte Auswahl
     (minor-safety.js, waehleAus). Mehr als angefordert braucht niemand. */
  const ads = ohneWerbeAbsagen(parsed?.ad_targeting).slice(0, WERBE_ANFORDERUNG);
  console.log(
    JSON.stringify({
      step: "mistral-beast-ads",
      model: modell,
      status: ads.length ? "ok" : "empty",
      count: ads.length,
      promptTokens: result.promptTokens,
      outputTokens: result.outputTokens,
      cachedTokens: result.cachedTokens,
      httpMs: result.httpMs,
      wiederholungen: result.wiederholungen || 0,
    })
  );
  /* Ergebnis fuer den Auftrag (kennzahlen.werbeAufruf, job-pipelines.js):
     Datenquelle der Werbe-Wache, kein Inhalt, keine Kennung. */
  if (messung) messung.werbeAufruf = ads.length ? "ok" : "leer";
  return ads.length ? ads : null;
}

/** Der Rueckfall greift (Werbeliste aus dem Hauptaufruf), das Kind hat
   sein Ergebnis. Ein kurzer Aussetzer von Mistral (istKurzerAussetzer,
   ueberlast.js) ist deshalb nur eine Warnung (seit OPS-2026-10-03-31 fuer
   429). Beleg 21.10.2026, 10:25–10:40 Wien: 14-mal 503, 4-mal Zeitgrenze,
   der Alarm kam wiederholt, alle 81 Analysen waren fertig. Jeder andere
   Fehlschlag bleibt eine Fehlerzeile mit Alarm (OPS-004: ein dauerhaft
   kaputter Zweitaufruf faellt sofort auf). Einen langen Aussetzer meldet
   die Werbe-Wache. Vorgabe Christoph 21.10.2026; Abwaegung:
   docs/SECURITY-MODEL.md, "Kurze Aussetzer beim Werbe-Aufruf".
   @param {Fehler} err
   @param {Messung|null} messung */
function meldeWerbeFehler(err, messung) {
  const aussetzer = istKurzerAussetzer(err);
  if (messung) Object.assign(messung, { werbeAufruf: aussetzer ? "aussetzer" : "fehler", werbeFehler: err });
  (aussetzer ? console.warn : console.error)(
    JSON.stringify({
      severity: aussetzer ? "WARNING" : "ERROR",
      alert: "beast-ads-failed",
      step: "mistral-beast-ads",
      status: "failed",
      error: meldungOhneInhalt(err),
      /* Grund eines Abrisses, ohne Adressen (verbindungsfehler.js). */
      ursache: ursacheVon(err),
    })
  );
}

/** BUG-2026-08-28-02: Traegt ein geretteter Profilblock ueberhaupt Text? Reine
   Formpruefung — ohne sie wuerde ein leeres Geruest als Rettung durchgehen.
   @param {KiProfil|undefined} block */
function hatProfilText(block) {
  return Boolean(block && typeof block.profileText === "string" && block.profileText.trim().length > 0);
}

/** EINE 30-TAGE-ZEILE JE ANALYSE (27.09.2026): Die Zeile
   `mistral-single-large` geht 30 Tage in den Diagnose-Speicher (Filter
   vergleicht `step` exakt, scripts/log-sink-analyse-zeilen.sh). Der
   Datenschutztext nennt dafuer nur, wie lange die KI gebraucht hat, und
   "zwei Eintraege je Analyse" (diese Zeile und die Kinderschutz-Zeile).
   Deshalb traegt sie nur die Dauer, und es gibt hoechstens EINE je Analyse:
   Bei einer Nachfrage an die KI stehen die Versuche, die eine Antwort
   lieferten, addiert darin. Sie entsteht nur, wenn mindestens ein Versuch
   eine Antwort der KI erhalten hat; ein abgebrochener Versuch zaehlt nicht,
   auch wenn aus seinem Teiltext gerettet wird. Alles Weitere (Modell,
   Status, Textmenge, Versuch) steht je Versuch in
   `mistral-single-large-details` und bleibt im Betriebsprotokoll (Dauer:
   docs/RUNBOOK.md, "Logs und Aufbewahrung"),
   dessen Beschreibung auch "wie viel Text die KI verarbeitet hat" nennt. Die
   Eingabe-Token verraten zudem das Format des Fotos. Feldmenge
   festgeschrieben in ki-zeile-ohne-tokens.test.js, gegen den Text geprueft
   in public/__tests__/datenschutz-deckung.test.js.
   @param {Messung} dauer */
function loggeKiDauer(dauer) {
  console.log(
    JSON.stringify({
      step: "mistral-single-large",
      httpMs: dauer.httpMs,
      waitMs: dauer.waitMs,
      /* Wie oft der Aufruf bei Ueberlast warten musste, bevor er durchkam
         (08.09.2026) — Teil der Dauer. 0 im Normalfall; jede andere Zahl
         heisst: das Netz hat gegriffen, und die Dosierung verdient einen
         Blick. */
      wiederholungen: dauer.wiederholungen,
    })
  );
}

/** Liest den JSON-Text einer Antwort; dazu, welche Reparatur-Stufen liefen.
 * @param {string} text */
function liesMitStufen(text) {
  /** @type {string[]} */
  const stufen = [];
  const parsed = parseSafely(text, {
    requireSchema: false /* unser Schema unterscheidet sich vom Live-Schema (categories sitzt unter standard/beast) */,
    onRepair: (stufe, err) => stufen.push(stufe + (err ? `:${/** @type {Fehler} */ (err).name || "Error"}` : "")),
  });
  return { parsed, stufen };
}

/** Sammelt Dauer und Textmenge einer Antwort; geschrieben wird die Dauer einmal
   je Analyse (loggeKiDauer).
   @param {Messdauer} dauer
   @param {KiAufrufErgebnis} result */
function zaehleAntwort(dauer, result) {
  dauer.httpMs += result.httpMs || 0;
  dauer.waitMs += result.waitMs || 0;
  dauer.wiederholungen += result.wiederholungen || 0;
  dauer.gemessen = true;
  textmengeZaehlen(dauer, result);
}

/**
 * EIN Versuch, die Analyse zu bekommen: fragen, lesen, protokollieren. Liefert
 * die gelesene Antwort, null bei unlesbarer, oder wirft.
 * `attemptLabel`: "first", "neuversuch" oder "retry" (Nachfrage).
 * @param {{ messages: KiAufruf["messages"], remainingBudget: Restbudget|undefined, attemptLabel: string, aufruf: { cacheKey: string, antwortSchema?: object }, onLiveText?: LiveEmpfaenger, dauer: Messdauer }} anfrage
 * @returns {Promise<KiAntwort|null>}
 */
async function callSingleLarge({ messages, remainingBudget, attemptLabel, aufruf, onLiveText, dauer }) {
  /* VOR dem try: Der Fehlerpfad protokolliert das Profil ebenfalls, und eine
     im try angelegte Variable gibt es im catch nicht. Genau daran sind beim
     ersten Anlauf zwei Pruefungen umgefallen. */
  let aktivesProfil = null;
  if (attemptLabel !== "first") textmengeZaehlen(dauer, { wiederholungen: 1 }); /* zusaetzlicher Versuch */
  try {
    const budget = remainingBudget ? remainingBudget() : undefined;
    /* Betriebsprofil: Zeitgrenze und Textmenge kommen aus dem Einstellungssatz
       in Firestore. Rueckfallwerte im Code gibt es seit 30.08.2026 nicht mehr:
       Fehlt der Satz oder besteht er die Kopplungspruefung nicht, bricht
       `betriebswerteOderAbbruch()` die Analyse ab (`config_missing`). Ist er
       nur gerade nicht lesbar, gilt der zuletzt gueltig gelesene weiter
       (betriebsprofil.js).

       Die beiden Werte gehoeren zusammen und werden deshalb GEMEINSAM
       gelesen — genau daran waere ein einzelner Firestore-Schalter
       gescheitert (BUG-2026-08-17-01). */
    const { werte: betriebswerte, profil } = await betriebswerteOderAbbruch();
    aktivesProfil = profil;
    const modell = dauer.modell;
    const result = await callMistralRaw({
      model: modell /* multimodal */,
      messages,
      maxTokens: modellEinstellungen(modell).ausgabeToken || betriebswerte.singleLargeMaxTokens,
      temperature: 0.5 /* Kompromiss zwischen Standard (0.3) und Beast (0.8) */,
      forceJSON: true,
      timeoutMs: budget,
      /* BUG-2026-08-17-01: eigenes Zeitbudget statt der allgemeinen 90 s —
         siehe Herleitung an der Konstante in config.js. */
      timeoutCapMs: wirksameZeitgrenzeMs(betriebswerte.singleLargeTimeoutMs, modell),
      ...aufruf,
      /* v3.0 Phase 1: Nur gesetzt, wenn der Worker das Live-Text-Flag an hat.
         Ohne Callback bleibt der Request bitgenau der heutige (kein stream). */
      onLiveText,
    });
    const { parsed, stufen } = liesMitStufen(result.text);
    zaehleAntwort(dauer, result);
    if (istAbsage(parsed, result)) dauer.absage = true;
    console.log(
      JSON.stringify({
        step: "mistral-single-large-details",
        profil: aktivesProfil,
        model: modell,
        attempt: attemptLabel,
        status: parsed ? "ok" : "parse-failed",
        finishReason: result.finishReason,
        promptTokens: result.promptTokens,
        outputTokens: result.outputTokens,
        /* v2.5: Erfolgskontrolle Prompt-Cache. cachedTokens/promptTokens ist die
           Trefferquote; 0 bei ausgeschaltetem Flag ODER Cache-Miss. */
        cachedTokens: result.cachedTokens,
        repairStages: stufen,
      })
    );
    return parsed;
  } catch (err) {
    const folgtNeuversuch =
      attemptLabel === "first" && loestNeuversuchAus(/** @type {Fehler} */ (err), dauer.modell, remainingBudget);
    const gerettet = retteTeiltext(/** @type {Fehler} */ (err), attemptLabel, folgtNeuversuch);
    if (gerettet) return gerettet;
    textmengeZaehlen(Object.assign(dauer, { kiFehler: err }), {
      wiederholungen: /** @type {Fehler} */ (err).wiederholungen,
    });
    if (folgtNeuversuch) {
      /** @type {Fehler} */ (err).verbindungsabbruch =
        true; /* Zeitgrenze: derselbe Weg wie ein Abriss, ein stiller zweiter Versuch */
      /* Erster Abriss: Warnung, es folgt ein Neuversuch (frageMitNeuversuch). */
      meldeAbbruchMitNeuversuch(/** @type {Abbruchangaben} */ ({ profil: aktivesProfil, attempt: attemptLabel, err }));
      throw err;
    }
    meldeGescheitertenVersuch(/** @type {Fehler} */ (err), attemptLabel, aktivesProfil);
    throw isRateLimitError(/** @type {Fehler} */ (err)) ? alsUeberlast() : err;
  }
}

/** Folgt auf diesen Fehlschlag des ersten Versuchs ein zweiter?
 * @param {Fehler} err
 * @param {string} modell
 * @param {Restbudget|undefined} remainingBudget */
const loestNeuversuchAus = (err, modell, remainingBudget) =>
  Boolean(err.verbindungsabbruch) || neuversuchNachZeitgrenze(err, modellEinstellungen(modell), remainingBudget);

/** BUG-2026-08-28-02: Rettung vor dem Fehlerpfad. Reisst die Uhr, steht im
   Strom oft ein fast vollstaendiges Ergebnis — am 28.08. lagen bei jedem
   gescheiterten Lauf beide Profiltexte fertig in Firestore und wurden
   trotzdem verworfen. `parseSafely` bringt die Reparatur fuer
   abgeschnittenes JSON bereits mit (Stufe truncation-recovery); sie war
   hier nur nie erreichbar, weil der Teiltext mit dem Stack-Frame starb.
   Greift die Rettung nicht (null), laeuft der Fehlerpfad weiter.
   @param {Fehler} err
   @param {string} attemptLabel
   @param {boolean} folgtNeuversuch */
function retteTeiltext(err, attemptLabel, folgtNeuversuch) {
  if (!hatRettbarenTeiltext(err)) return null;
  const { parsed, stufen } = liesMitStufen(err.teiltext);
  const brauchbar = istBrauchbareRettung(parsed, folgtNeuversuch);
  const aufgehoben = !brauchbar && istBrauchbareRettung(parsed, false);
  if (aufgehoben) err.geretteteKarten = parsed;
  console.log(
    JSON.stringify({
      step: "single-large-rettung",
      attempt: attemptLabel,
      status: brauchbar ? "gerettet" : aufgehoben ? "aufgehoben" : "nicht-rettbar",
      teiltextZeichen: err.teiltext.length,
      repairStages: stufen,
    })
  );
  return brauchbar ? parsed : null;
}

/** Der seriöse Text steht seit 01.11.2026 hinter den Karten: Bricht die Antwort
   davor ab und folgt kein zweiter Versuch mehr, sind die Karten mehr wert als
   gar kein Ergebnis. Folgt einer, ist er der bessere Weg.
   @param {KiAntwort|null} gerettet
   @param {boolean} folgtNeuversuch */
function istBrauchbareRettung(gerettet, folgtNeuversuch) {
  if (!gerettet) return false;
  if (hatProfilText(gerettet.standard) || hatProfilText(gerettet.beast)) return true;
  return !folgtNeuversuch && Object.keys(gerettet.standard?.categories || {}).length > 0;
}

/** BUG-2026-08-17-06: Zwei abgebrochene Laeufe (11.08. und 14.08.2026)
   erreichten niemanden — die Analyse starb still. Den Alarm loest seit
   01.10.2026 der Ausgang des Auftrags aus (jobs.js, einer je gescheiterter
   Analyse, ob nun der erste Aufruf, der Neuversuch oder die Nachfrage
   scheiterte). Diese Warnung sagt, WARUM; ein Tierfoto, das trotzdem
   sein Profil bekommt, loest so keinen Fehlalarm mehr aus.
   @param {Fehler} err
   @param {string} attemptLabel
   @param {string|null} profil */
function meldeGescheitertenVersuch(err, attemptLabel, profil) {
  console.warn(
    JSON.stringify({
      severity: "WARNING",
      step: "mistral-single-large-details",
      /* Befund aus dem zweiten Review (30.08.2026): Ohne diese Angabe war im
         Fehlerfall nicht feststellbar, mit welchen Werten die Analyse lief —
         bei einem Vorfall die erste Frage. `null` heisst: Es war noch kein
         Einstellungssatz gelesen (oder er nennt keinen Namen). */
      profil,
      attempt: attemptLabel,
      status: attemptLabel === "retry" ? "nachfrage-gescheitert" : "error",
      error: meldungOhneInhalt(err),
      /* `timeout` trennt „das Modell war zu langsam" von „die API war weg" —
         ohne diese Unterscheidung ist im Protokoll nicht zu erkennen, ob eine
         Zeitgrenze zu knapp sitzt oder Mistral eine Stoerung hat. */
      errorCode: err.code || null,
      /* Grund eines Abrisses, nur Code und Kurztext (verbindungsfehler.js). */
      ursache: ursacheVon(err),
      /* Wie viele Wiederholungen dem Scheitern vorausgingen — am 08.09.2026
         war es genau eine nach 2 s, und die Zahl stand nirgends. */
      wiederholungen: typeof err.wiederholungen === "number" ? err.wiederholungen : null,
    })
  );
}

/* So reicht die Analyse-Strecke Ueberlast an den Ablauf weiter (ueberlast.js). */
const alsUeberlast = () => Object.assign(new Error("Mistral rate limit exceeded"), { code: "rate_limit" });

module.exports = {
  runSingleLargeCall,
  generateBeastAds,
  isRateLimitError,
  /* Für Tests */
  setFetchForTest,
  _callMistralRaw: callMistralRaw,
  /* Fuer die Rueckfall-Pruefung exportiert (30.08.2026): callMistralRaw setzt
     die Zeitgrenze aus dem Einstellungssatz, bevor es hierher durchreicht —
     ein Rueckfall auf eine feste Zahl WEITER INNEN waere von aussen deshalb
     nicht sichtbar. Die Rueckbauprobe blieb genau daran gruen. */
  _callMistralRawUnthrottled: callMistralRawUnthrottled,
  _buildBrandBlocklistBlock: buildBrandBlocklistBlock,
  _waehleAuftrag: waehleAuftrag,
  _BRAND_BLOCKLIST_SETS: BRAND_BLOCKLIST_SETS,
  _extrahiereLiveText: extrahiereLiveText,
  _setLiveIntervalMsForTest,
};
