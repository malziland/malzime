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

const { MISTRAL_MODEL, modellEinstellungen, wirksameZeitgrenzeMs } = require("./config");
const { kurzauftragFuer, WERBE_SCHEMA } = require("./kurzauftrag");
const { loadPrompts } = require("./i18n");
const { parseSafely, STRING_BOUND_CATEGORY } = require("./json-repair");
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

const {
  extrahiereLiveText,

  REQUIRED_CARDS,
  findMissingCards,
  escapeXml,
  ohneWerbeAbsagen,
} = require("./mistral-antwort");
const {
  hatAltersPlatzhalter,
  istAlterUnlesbar,
  hatLesbaresAlter,
  hatAltersversuch,
  ersterSatz,
  nachAlterssatz,
  ankerZusatz,
  alterNichtLesbarText,
  ohneZiffernKlammern,
} = require("./alters-lesbarkeit");
const { WERBE_ANFORDERUNG, KIND_BIS } = require("./minor-safety");
const { untereAltersgrenze } = require("./alters-auslese");

/* Fuer den Werbe-Auftrag: Beginnt die Altersspanne bei 13 oder darunter?
   Gelesen wird der Altersanker, nie die Karte: Dort steht auch der Beleg-Satz
   („der Kopf passt 7-mal …“), dessen Zahl einen Erwachsenen zum Kind machte.
   Ist das Alter nicht lesbar, gilt der Auftrag fuer Kinder. */
function istKindBis13({ alterText, alterUnlesbar } = {}) {
  if (alterUnlesbar === true) return true;
  const untergrenze = untereAltersgrenze(alterText || "");
  return typeof untergrenze !== "number" || untergrenze <= KIND_BIS;
}

const { BRAND_BLOCKLIST_SETS, buildBrandBlocklistBlock, waehleAuftrag } = require("./auftrag-wechsel");

/* Für Tests: erlaubt fetch zu mocken ohne globalThis zu überschreiben. */

/* ── Rate-Limit-Detection (für Telemetrie + Fallback-Entscheidung) ── */

/* ── Low-Level: HTTP-Call mit Timeout + Retry bei 429 ── */

/* REL-01: Jeder Mistral-HTTP-Call läuft durch die Per-Instance-Semaphore aus
   throttle.js. Damit kann eine einzelne Cloud-Function-Instanz bei einem
   Workshop-Burst (viele gleichzeitige Uploads, je 2 Mistral-Calls) nicht mehr
   beliebig viele Requests gleichzeitig gegen Mistrals RPS-Limit feuern —
   überzählige Calls warten geordnet auf einen freien Slot, statt sofort 429 zu
   kassieren. Der Slot wird über die kompletten 429-Retry-Backoffs gehalten,
   was den Burst zusätzlich entzerrt.

   Seit 10.09.2026 gibt es dort nur noch EINEN Takt fuer alle Aufrufe
   (throttle.js): Mistral zaehlt Anfragen, nicht deren Groesse, und es gibt
   nur noch ein Modell. */

/* v2.5: Wie viele Eingabe-Tokens kamen aus dem Prompt-Cache (10% Preis statt
   100%)? Das ist die einzige belastbare Erfolgskontrolle fuers Caching — ohne
   diese Zahl waere die Ersparnis Behauptung statt Messung.
   Defensiv gegen mehrere Feldnamen: Mistral folgt weitgehend der
   OpenAI-Konvention (`prompt_tokens_details.cached_tokens`), garantiert das
   aber nicht vertraglich. Unbekanntes Feld => 0, nie ein Fehler. */

/* ── v3.0 Phase 1: Live-Text-Strom ────────────────────────────────────────
   Wird ein `onLiveText`-Callback uebergeben, laeuft der Mistral-Aufruf mit
   `stream: true` und wir lesen die Antwort als Server-Sent-Events mit. Der
   zurueckgegebene `result.text` ist BYTE-IDENTISCH zu dem, was der
   Nicht-Stream-Pfad liefern wuerde — json-repair & Co. laufen unveraendert
   erst am Ende auf dem Gesamtstring. Der einzige Zusatz: Waehrend die Antwort
   eintrifft, werden periodisch die bereits VOLLSTAENDIG angekommenen Teile
   BEIDER `profileText`-Werte extrahiert ({ standard, beast }) und an den
   Callback gegeben, damit der Worker sie ins Job-Dokument legen kann.

   Gemessen an der echten API (Phase-0-Messung 2026-08-11):
     - `stream: true` funktioniert zusammen mit `response_format` und
       `prompt_cache_key`; am Ende entsteht gueltiges JSON.
     - Format: Zeilen `data: {...}`, Text in `choices[0].delta.content`,
       Ende `data: [DONE]`, `usage` im letzten Chunk. ~1100-1200 Chunks mit
       im Schnitt 9 Zeichen (min 1, max ~180).
     - Chunk-Grenzen liegen mitten in Woertern, mitten in JSON-Escapes und
       potenziell mitten in Mehrbyte-Zeichen — deshalb TextDecoder mit
       `{stream: true}` und ein Escape-bewusster Scanner im Extraktor. */

/* Hoechstens alle ~2 Sekunden extrahieren: Die Extraktion scannt den bisher
   angekommenen Text von vorn — bei ~1150 Chunks pro Antwort waere ein Lauf pro
   Chunk unnoetige Rechenarbeit, und schnellere Wellen braeuchte ohnehin
   niemand (der Client pollt im 2-Sekunden-Takt). Fuer Tests umstellbar. */

/* KA-11: Die Modus-Schluessel, an denen die beiden profileText-Werte verankert
   werden. In gueltigem JSON koennen diese Zeichenfolgen INNERHALB eines
   String-Werts nie roh auftauchen (die Anfuehrungszeichen waeren dort `\"`) —
   dieselbe Escape-Garantie, auf der schon der profileText-Scanner beruht. */

/**
 * Extrahiert aus einem JSON-PRAEFIX (der noch mitten im Satz abbrechen kann)
 * die bereits vollstaendig angekommenen Teile BEIDER `profileText`-Werte.
 *
 * KA-11 (Kurzaudit 2026-08-12): Frueher galt schlicht „erstes Vorkommen =
 * Standard, zweites = Beast" — das hing allein am BEISPIEL-Schema im Prompt
 * (keine Garantie durch response_format). Haette das Modell die Bloecke je
 * vertauscht, waere der harte Beast-Text kurz als Standard-Profil erschienen.
 * Jetzt wird jeder Wert an seinem Modus-Schluessel VERANKERT: Der
 * Standard-Text zaehlt nur, wenn zwischen `"standard"` und dem Fund kein
 * `"beast"` liegt (und umgekehrt). Dreht das Modell die Reihenfolge, zeigt
 * der Live-Weg schlicht nichts Falsches — schlimmstenfalls bleibt das
 * Warte-Auge stehen; das Endergebnis parst ohnehin das komplette JSON.
 * Fuer die gemessene Normal-Reihenfolge ist das Ergebnis byte-identisch
 * zum bisherigen Verhalten.
 *
 * Rueckgabe: `{ standard, beast }` — jeweils der DEKODIERTE Klartext, oder
 * `null`, solange der jeweilige Wert noch nicht begonnen hat.
 */
/* FEATURE-2026-08-29-01: Fertige Kategorie-Karten aus dem laufenden Strom lesen.

   WARUM: Ein Profil besteht aus `profileText` UND 13 Karten; der Prompt verlangte
   damals den Text ZUERST (seit 01.11.2026 im Standard-Teil zuletzt). Bis hierher wanderte nur der Text in die Live-
   Anzeige — die Karten entstanden unsichtbar. Gemessen am 28.08.: Standard-Text
   nach 34,6 s fertig, Beast-Text ab ~85 s. Dazwischen 50 Sekunden, in denen der
   Bildschirm stillsteht, obwohl die Hälfte der Arbeit genau dort passiert. Der
   Nutzer haelt das fuer das Ende ("es wirkt fertig, das liest ja keiner mehr").

   Zurueckgegeben werden NUR abgeschlossene Werte. Eine halb angekommene Karte
   zu zeigen waere schlechter als keine — sie wuerde sich beim naechsten Poll
   veraendern und wirkte wie ein Fehler. */

/* v2.1: Vollständigkeits-Check. Mistral hat sich in Live-Tests trotz Schema-
   Pflicht "alle 13 Karten" gelegentlich entschieden, früh aufzuhören —
   `finishReason: "stop"`, aber categories enthielt nur 7 von 13. Wir prüfen
   das clientseitig und triggern einen Retry mit explizitem Hinweis auf die
   fehlenden Karten. */

/* ── v2.2: Single-Large-Call ──
   Macht in EINEM Large-Call:
     Bild sehen + Beschreibung + hard_facts + ads + triggers + Standard + Beast.
   Hat die fruehere Kette aus drei Aufrufen (Beschreibung + 2× Profil)
   abgeloest; Token-Einsparung in lokalen Tests (3 Bilder): ~70%
   (21.300 → ~5.700). Die Kette selbst ist seit 10.09.2026 ausgebaut. */

/* MISTRAL_SINGLE_LARGE_MAX_TOKENS steht seit v3.3.1 in `config.js`, direkt
   neben MISTRAL_SINGLE_LARGE_TIMEOUT_MS: Die beiden Werte sind nur gemeinsam
   richtig, und getrennt aufgestellt sah jeder fuer sich plausibel aus. */

/* Was am Auftrag je Analyse wechselt (Marken-Sperre, Formvorlage), steht seit
   13.10.2026 in auftrag-wechsel.js. */

/* WELCHES MODELL RECHNET (seit 19.11.2026 im Einstellungssatz, Feld `modell`,
   betriebsprofil.js). Der erste Aufruf einer Analyse liest es und legt es auf
   die Messung der Analyse; Neuversuch, Nachfrage und Werbe-Aufruf nehmen es von
   dort. So wechselt eine Analyse nie mitten drin das Modell, auch wenn jemand
   gerade umschaltet. Ohne Messung (oder vor dem ersten Lesen) gilt config.js. */
const modellDer = (messung) => (messung && messung.modell) || MISTRAL_MODEL;

async function runSingleLargeCall(imageBuffer, mimeType, remainingBudget, lang, opts = {}) {
  const prompts = loadPrompts(lang || "de");
  const dataUrl = `data:${mimeType || "image/jpeg"};base64,${imageBuffer.toString("base64")}`;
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
  /* Das Modell zuerst: Es bestimmt den Auftrag und gilt fuer die ganze Analyse. */
  const modell = (await betriebswerteOderAbbruch()).modell || MISTRAL_MODEL;
  const kurz = modellEinstellungen(modell).kurzauftrag ? kurzauftragFuer(lang || "de") : null;
  const auftrag = waehleAuftrag(kurz ? { singleLargePromptVarianten: kurz.varianten } : prompts, opts.musterIndex);

  /* v2.5: Cache-Schluessel pro Sprache — de und en haben verschiedene Prompts
     und damit verschiedene Praefixe. Ein gemeinsamer Key wuerde die Trefferquote
     nur verwaessern. Konstant, ohne Nutzerbezug (siehe callMistralRawUnthrottled). */
  const aufruf = {
    cacheKey: `malzime-single-large-${kurz ? "kurz-" : ""}${lang || "de"}`,
    antwortSchema: kurz ? kurz.schema : undefined,
  };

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
  const blocklistBlock = buildBrandBlocklistBlock(lang, opts.blocklistIndex);

  const messages = [
    { role: "system", content: auftrag },
    {
      role: "user",
      content: [
        { type: "image_url", image_url: dataUrl },
        { type: "text", text: blocklistBlock },
      ],
    },
  ];

  /* v3.0 Phase 1: Live-Text-Callback — optional von aussen (Worker) gesetzt.
     Die NACHFRAGE nach fehlenden Karten laeuft ohne ihn: Sie folgt nur auf ein
     parsebares Ergebnis, dessen Profiltexte laengst komplett angekommen sind. */
  const onLiveText = typeof opts.onLiveText === "function" ? opts.onLiveText : null;

  /* Erster Versuch */
  /* Dauer der Versuche mit Antwort, addiert: Die 30-Tage-Zeile entsteht
     HOECHSTENS EINMAL je Analyse, auch wenn nachgefragt wird (siehe
     loggeKiDauer). */
  /* `opts.messung` (statistik.js) ist dieses Objekt: Textmenge und zusaetzliche
     Versuche, lesbar auch, wenn der Aufruf wirft — nicht fuer die 30-Tage-Zeile. */
  const dauer = Object.assign(opts.messung || {}, { httpMs: 0, waitMs: 0, wiederholungen: 0, gemessen: false, modell });
  /* Workshop 01.10.2026: Reisst die Verbindung ab (nicht: Antwort von
     Mistral, unser Zeitlimit), wird EINMAL neu gefragt, mit dem Restbudget.
     Der gezeigte Text stammt dann aus einer verworfenen Antwort: Jede Welle des
     Neuversuchs traegt `versuch: 2`, die erste kommt sofort und leer — der
     Bildschirm faengt sichtbar von vorn an (jobs.setLiveText, live-anzeige.js
     vonVornBeginnen). Weil er streamt, kann auch sein Teiltext gerettet werden. */
  const liveNeu = onLiveText && ((texte) => onLiveText({ ...texte, versuch: 2 }));
  let zweiterVersuchLief = false;
  let parsed = await mitEinemNeuversuchBeiAbbruch(
    () => callSingleLarge(messages, remainingBudget, "first", aufruf, onLiveText, dauer),
    () => {
      try {
        if (liveNeu) liveNeu({ standard: "", beast: null });
      } catch (_) {
        /* still: Der Live-Text ist Komfort, nie Pflicht. */
      }
      zweiterVersuchLief = true;
      return callSingleLarge(messages, remainingBudget, "neuversuch", aufruf, liveNeu || undefined, dauer);
    }
  );
  if (
    !zweiterVersuchLief &&
    neuversuchNachLeererAntwort(parsed, modellEinstellungen(modellDer(dauer)), remainingBudget)
  ) {
    parsed = await callSingleLarge(messages, remainingBudget, "neuversuch", aufruf, undefined, dauer);
  }
  let missing = parsed
    ? collectMissingForBothModes(parsed)
    : { standard: REQUIRED_CARDS.slice(), beast: REQUIRED_CARDS.slice() };

  /* Retry bei Unvollständigkeit — analog zu runProfile. Nur ein Retry. */
  const stillIncomplete = missing.standard.length > 0 || missing.beast.length > 0;
  if (stillIncomplete && parsed) {
    const hint =
      `\n\nHINWEIS: Im letzten Versuch hast du folgende Karten ausgelassen — bitte liefere ALLE 13 Karten in BEIDEN modes (standard + beast).` +
      (missing.standard.length > 0 ? `\nStandard fehlt: ${missing.standard.join(", ")}.` : "") +
      (missing.beast.length > 0 ? `\nBeast fehlt: ${missing.beast.join(", ")}.` : "");
    console.log(
      JSON.stringify({
        step: "mistral-single-large-details",
        status: "incomplete-retry",
        missingStandard: missing.standard,
        missingBeast: missing.beast,
      })
    );
    /* v2.5: Im Cache-Pfad gehoert der Hinweis in die user-Message, NICHT in die
       system-Message — sonst aendert sich der statische Anfang und der Treffer
       faellt aus. Statisch oben, dynamisch unten. */
    /* Die Marken-Sperre gilt auch im Retry — sonst duerfte das Modell im
       zweiten Anlauf wieder auf die verbrauchten Marken zurueckfallen.
       Bleibt im dynamischen Teil, der statische Anfang ist bitgleich. */
    const retryMessages = [
      { role: "system", content: auftrag },
      {
        role: "user",
        content: [
          { type: "image_url", image_url: dataUrl },
          { type: "text", text: blocklistBlock + hint },
        ],
      },
    ];
    try {
      /* Gleicher cacheKey wie im ersten Versuch — der statische Anfang ist in
         beiden Versuchen bitgleich, der Cache traegt also auch den Retry. */
      const retryParsed = await callSingleLarge(retryMessages, remainingBudget, "retry", aufruf, undefined, dauer);
      if (retryParsed) {
        /* Fehlende Karten aus Retry in Originalergebnis mergen (analog runProfile) */
        for (const mode of ["standard", "beast"]) {
          if (!parsed[mode]) parsed[mode] = retryParsed[mode];
          else if (retryParsed[mode]) {
            if (!parsed[mode].categories) parsed[mode].categories = {};
            const retryCats = retryParsed[mode].categories || {};
            for (const key of REQUIRED_CARDS) {
              if (!parsed[mode].categories[key] && retryCats[key]) {
                parsed[mode].categories[key] = retryCats[key];
              }
            }
            if (!parsed[mode].profileText && retryParsed[mode].profileText) {
              parsed[mode].profileText = retryParsed[mode].profileText;
            }
          }
        }
      }
    } catch (err) {
      console.log(
        JSON.stringify({
          step: "mistral-single-large-details",
          status: "incomplete-retry-failed",
          error: err.message,
        })
      );
    }
  }

  if (dauer.gemessen) loggeKiDauer(dauer);

  if (!parsed) return { normal: null, boost: null, subject: "", visibleText: "" };

  /* Hard-Facts server-seitig in beide Modi überschreiben. Mistral kann die
     Vorgabe ignorieren; hier garantieren wir Konsistenz. */
  const hardFacts = parsed.hard_facts || {};
  const ads = ohneWerbeAbsagen(parsed.ad_targeting);
  const triggers = Array.isArray(parsed.manipulation_triggers) ? parsed.manipulation_triggers : [];

  /* BIZ-001 (Audit 2026-08-10): Der Anker aus hard_facts wird VORANGESTELLT,
     nicht mehr eingesetzt. Vorher ueberschrieb er den ganzen Kartenwert — und
     warf damit den zweiten Satz weg, den der Prompt ausdruecklich verlangt:
     das konkrete, im Workshop vorfuehrbare Merkmal ("Deine Wangen sind noch
     rund und die Zaehne wirken gross fuers Gesicht"). Die v2.9-Messung
     "100 % Antworten mit konkretem Merkmal" wurde an der Modellantwort
     erhoben, nicht am ausgelieferten Ergebnis — auf der Karte kam sie nie an.
     Nebeneffekt vorher: Standard- und Beast-Modus zeigten an dieser Karte
     denselben nackten Anker. */
  const ANKER_MAX = 120;
  function mitAnkerVoran(anker, modellwert) {
    const a = String(anker || "")
      .trim()
      .replace(/[.\s]+$/, "");
    if (!a) return String(modellwert || "");
    /* Der erste Satz der Modellantwort SOLL der Anker sein — er wird durch die
       verbindliche Fassung ersetzt, alles DANACH bleibt erhalten.
       Hat die Antwort gar keinen Satzabschluss, gibt es auch keinen zweiten
       Satz: dann bleibt es beim reinen Anker wie bisher, statt den Anker
       doppelt zu schreiben. Wo der Alterssatz endet, sagt dieselbe Regel wie
       bei der Altersauslese (nachAlterssatz) — nicht hinter "ca." oder "etw.". */
    const rest = nachAlterssatz(modellwert, a);
    /* BUG-2026-08-20-26: Der Anker wird NACH applyBounds vorangestellt und umging
       damit die Laengengrenze der Karte. Ein praepariertes Foto (Prompt-Injection
       ueber Bildinhalt) oder ein durchdrehendes Modell konnte so einen bis zu
       fuenfstellig langen Wert auf die Karte bringen — nachgemessen: 5000 Zeichen
       statt der zugesagten 800. Kein XSS (das Frontend maskiert), aber eine
       Anzeige, die die Seite sprengt, und eine Zusage, die nicht mehr stimmt.
       Der Anker selbst ist von Natur aus kurz ("34, weiblich"); 120 Zeichen sind
       grosszuegig. Danach gilt dieselbe Grenze wie fuer jeden Kartenwert. */
    const ankerKurz = a.slice(0, ANKER_MAX);
    const zusammen = rest ? `${ankerKurz}. ${rest}` : ankerKurz;
    return zusammen.slice(0, STRING_BOUND_CATEGORY);
  }

  /* Nicht lesbares Alter (17.09.2026, siehe alters-lesbarkeit.js): aus den
     ROHWERTEN bestimmt, bevor eine Karte umgeschrieben wird. Unlesbar ist das
     Alter, wenn der Anker ein Alterswort ohne lesbare Zahl enthaelt, oder
     wenn weder der Anker noch der erste Satz einer Karte ein lesbares Alter
     hat und der Anker oder eine Karte irgendwo einen Altersversuch zeigt
     (hatAltersversuch). Nur der ERSTE Satz einer Karte zaehlt als Altersangabe
     — eine Zahl im Beleg-Satz danach ("Trikot mit der Nummer acht") wird nicht
     als Alter gelesen, ist aber ein Altersversuch (SEC-2026-10-03-02). */
  const ankerRoh = typeof hardFacts.alter_geschlecht === "string" ? hardFacts.alter_geschlecht : "";
  const rohKarte = (modus) => {
    const w = parsed[modus]?.categories?.alter_geschlecht?.value;
    return typeof w === "string" ? w : "";
  };
  const rohStandard = rohKarte("standard");
  const rohBeast = rohKarte("beast");
  const satzStandard = ersterSatz(rohStandard);
  const satzBeast = ersterSatz(rohBeast);
  const saetze = [satzStandard, satzBeast].filter(Boolean).join(" ");
  /* Ein Anker, der kein Text ist (Zahl, Liste, Objekt), wird mitgelesen, aber nie gezeigt. */
  const ankerMit = ankerRoh ? "" : ankerZusatz(hardFacts.alter_geschlecht, saetze);
  const irgendeinAlterLesbar = [ankerRoh, ankerMit, satzStandard, satzBeast].some(hatLesbaresAlter);
  const alterUnlesbar =
    istAlterUnlesbar(ankerRoh || ankerMit) ||
    (!irgendeinAlterLesbar && [ankerRoh || ankerMit, rohStandard, rohBeast].some(hatAltersversuch));

  /* Was die Alterskarte zeigt. Normalfall wie bisher: Anker vorn, Beleg-Satz
     des Modells dahinter. Hat der Anker kein lesbares Alter (etwa nur
     "weiblich"), der erste Satz der Karte aber schon, steht dieser vorn — der
     Anker wuerde das Alter sonst verdraengen. Traegt der Beleg-Satz einen
     Platzhalter, bleibt die Altersangabe allein stehen. Ist das Alter nicht
     lesbar, steht ein fester Satz da — nie ein geflickter Text mit Luecken.
     Dasselbe gilt, wenn ohne den Platzhalter nichts uebrig bleibt (Anker
     fehlt, Alter nur auf der anderen Karte): fester Satz, nie eine Karte
     ohne Text. */
  function alterskarteText(modellwert) {
    const wert = String(modellwert || "");
    if (alterUnlesbar) return alterNichtLesbarText([ankerRoh, wert], prompts);
    const satz = ersterSatz(wert);
    const altersSatz = hatLesbaresAlter(ankerRoh) ? ankerRoh : hatLesbaresAlter(satz) ? satz : ankerRoh;
    let text = mitAnkerVoran(altersSatz, wert);
    if (hatAltersPlatzhalter(text)) {
      text = mitAnkerVoran(altersSatz, "");
      if (!text.trim() || hatAltersPlatzhalter(text)) return alterNichtLesbarText([ankerRoh, wert], prompts);
    }
    return ohneZiffernKlammern(text);
  }

  function buildProfile(modeKey) {
    const src = parsed[modeKey];
    if (!src || !src.categories) return null;
    const karteAlter = src.categories.alter_geschlecht;
    if (karteAlter) karteAlter.value = alterskarteText(karteAlter.value);
    if (hardFacts.herkunft && src.categories.herkunft) {
      src.categories.herkunft.value = mitAnkerVoran(hardFacts.herkunft, src.categories.herkunft.value);
    }
    /* v2.7: ad_targeting kommt jetzt PRO MODUS aus dem Modell — Standard zeigt
       den passenden Lebensstil, Beast beutet die benannte Schwachstelle aus.
       Vorher landete eine einzige Liste in beiden Modi, was den Beast-Modus
       didaktisch entwertete (zynischer Text, brave Werbung darunter).
       Rueckfall auf die obere Liste, falls das Modell die alte Form liefert —
       dann ist es wie frueher, statt gar keiner Werbung. */
    const eigeneAds = ohneWerbeAbsagen(src.ad_targeting);
    const modeAds = eigeneAds.length > 0 ? eigeneAds : ads;

    /* v2.8: manipulation_triggers ebenfalls pro Modus. Sie stehen im Frontend
       direkt neben der Werbung (public/js/render.js) — identische Trigger neben
       unterschiedlicher Werbung wirken widerspruechlich. Standard bleibt
       sachlich-aufklaerend, Beast beschreibt dieselben Hebel aus Taetersicht.
       Gleicher Rueckfall wie bei der Werbung: liefert das Modell die alte Form,
       gilt die obere Liste fuer beide Modi. */
    const modeTriggers =
      Array.isArray(src.manipulation_triggers) && src.manipulation_triggers.length > 0
        ? src.manipulation_triggers
        : triggers;

    return {
      categories: src.categories,
      profileText: src.profileText || "",
      ad_targeting: modeAds,
      manipulation_triggers: modeTriggers,
    };
  }

  /* v2.2.x (Audit PRIV-002): subject + visible_text aus dem KI-JSON mitgeben,
     damit die Datenschutz-Warnung + das Tier-Easter-Egg im Single-Large-Pfad
     wieder funktionieren (server-seitige Verdrahtung in handle-process-job.js). */
  const subject = typeof parsed.subject === "string" ? parsed.subject.trim().toUpperCase().slice(0, 20) : "";
  const visibleText = typeof parsed.visible_text === "string" ? parsed.visible_text.slice(0, 500) : "";

  return {
    normal: buildProfile("standard"),
    boost: buildProfile("beast"),
    subject,
    visibleText,
    /* Der verbindliche Altersanker aus hard_facts, getrennt von der Karte.
       Der Kinderschutz-Filter liest sein Alter hieraus statt aus dem
       Kartentext — seit BIZ-001 steht dort naemlich auch der Beleg-Satz, und
       eine Zahl darin ("der Kopf passt 7-mal in die Koerperhoehe") wuerde die
       Altersauslese sonst nach unten ziehen. */
    /* Hat der Anker kein lesbares Alter, bekommt der Filter den ersten Satz
       beider unveraenderten Karten — die niedrigste Zahl darin zaehlt; der
       Beleg-Satz bleibt draussen. */
    alterAnker:
      (hatLesbaresAlter(ankerRoh) ? ankerRoh : [saetze, ankerMit].filter(Boolean).join(" ") || ankerRoh) || null,
    alterUnlesbar,
  };
}

/* ── v2.8: Zweiter Aufruf nur fuer die Beast-Werbung ──────────────────────
   Bekommt KEIN Bild, sondern nur den fertigen Beast-Text. Fuenf A/B-Messungen
   haben gezeigt, dass die Werbung im gemeinsamen Aufruf an der Produktwelt des
   Fotos klebt statt an der Schwachstelle — das Bild ueberstrahlt jede
   Textanweisung. Ohne Bild sank die Produktwelt-Ueberlappung von 41 % auf 11 %.

   Der Aufruf ist klein (~870 Tokens) und laeuft auf demselben Modell wie die
   Analyse. Faellt er aus, bleibt die Werbung aus dem Hauptaufruf stehen — eine
   Analyse darf daran NIE scheitern. */
/* Textmenge und zusaetzliche Versuche eines KI-Aufrufs, aufaddiert fuer die
   dauerhaften Zaehler (statistik.js, 16.10.2026). Ohne Ziel: nichts. */
function textmengeZaehlen(ziel, result) {
  if (!ziel || typeof ziel !== "object") return;
  const n = (wert) => (typeof wert === "number" && wert > 0 ? wert : 0);
  ziel.tokenEingabe = n(ziel.tokenEingabe) + n(result.promptTokens);
  ziel.tokenZwischenspeicher = n(ziel.tokenZwischenspeicher) + n(result.cachedTokens);
  ziel.tokenAusgabe = n(ziel.tokenAusgabe) + n(result.outputTokens);
  ziel.zusatzversuche = n(ziel.zusatzversuche) + n(result.wiederholungen);
}

async function generateBeastAds(boostProfile, standardAds, lang, messung = null, alter = {}) {
  if (!boostProfile || !boostProfile.categories) return null;
  const prompts = loadPrompts(lang || "de");
  if (typeof prompts.beastAdsSystem !== "string" || typeof prompts.beastAdsUser !== "function") return null;

  /* SEC-2026-08-12-18: Maskieren wie im ersten Aufruf. Alle diese Werte stammen
     mittelbar aus dem hochgeladenen Bild — ein Foto mit lesbarem Text kann
     Saetze ins Profil tragen, die hier wie Anweisungen aussehen. Ohne escapeXml
     koennte ein praepariertes Foto die Blockgrenze schliessen und den Rest des
     Prompts als eigene Anweisung fortsetzen. Warnung und Blockgrenzen stehen in
     der Prompt-Vorlage (beastAdsUser). */
  const c = boostProfile.categories;
  const nutzerteil = prompts.beastAdsUser({
    alter: escapeXml(c.alter_geschlecht?.value || ""),
    verletzlichkeit: escapeXml(c.verletzlichkeit?.value || ""),
    gesundheit: escapeXml(c.gesundheit?.value || ""),
    kaufkraft: escapeXml(c.kaufkraft?.value || ""),
    profileText: escapeXml((boostProfile.profileText || "").slice(0, 700)),
    standardAds: escapeXml((Array.isArray(standardAds) ? standardAds : []).join(", ")),
  });

  try {
    /* Gleiches Modell wie die Analyse (modellDer); nur ohne Messung frisch gelesen. */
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
  } catch (err) {
    /* Der Rueckfall greift (Werbeliste aus dem Hauptaufruf), das Kind hat
       sein Ergebnis. Ein kurzer Aussetzer von Mistral (istKurzerAussetzer,
       ueberlast.js) ist deshalb nur eine Warnung (seit OPS-2026-10-03-31 fuer
       429). Beleg 21.10.2026, 10:25–10:40 Wien: 14-mal 503, 4-mal Zeitgrenze,
       der Alarm kam wiederholt, alle 81 Analysen waren fertig. Jeder andere
       Fehlschlag bleibt eine Fehlerzeile mit Alarm (OPS-004: ein dauerhaft
       kaputter Zweitaufruf faellt sofort auf). Einen langen Aussetzer meldet
       die Werbe-Wache. Vorgabe Christoph 21.10.2026; Abwaegung:
       docs/SECURITY-MODEL.md, "Kurze Aussetzer beim Werbe-Aufruf". */
    const aussetzer = istKurzerAussetzer(err);
    if (messung) Object.assign(messung, { werbeAufruf: aussetzer ? "aussetzer" : "fehler", werbeFehler: err });
    (aussetzer ? console.warn : console.error)(
      JSON.stringify({
        severity: aussetzer ? "WARNING" : "ERROR",
        alert: "beast-ads-failed",
        step: "mistral-beast-ads",
        status: "failed",
        error: err.message,
        /* Grund eines Abrisses, ohne Adressen (verbindungsfehler.js). */
        ursache: ursacheVon(err),
      })
    );
    return null;
  }
}

function collectMissingForBothModes(parsed) {
  return {
    standard: parsed.standard ? findMissingCards(parsed.standard) : REQUIRED_CARDS.slice(),
    beast: parsed.beast ? findMissingCards(parsed.beast) : REQUIRED_CARDS.slice(),
  };
}

/* BUG-2026-08-28-02: Traegt ein geretteter Profilblock ueberhaupt Text? Reine
   Formpruefung — ohne sie wuerde ein leeres Geruest als Rettung durchgehen. */
function hatProfilText(block) {
  return Boolean(block && typeof block.profileText === "string" && block.profileText.trim().length > 0);
}

/* EINE 30-TAGE-ZEILE JE ANALYSE (27.09.2026): Die Zeile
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
   in public/__tests__/datenschutz-deckung.test.js. */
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

async function callSingleLarge(messages, remainingBudget, attemptLabel, aufruf, onLiveText, dauer) {
  /* VOR dem try: Der Fehlerpfad protokolliert das Profil ebenfalls, und eine
     im try angelegte Variable gibt es im catch nicht. Genau daran sind beim
     ersten Anlauf zwei Pruefungen umgefallen. */
  let aktivesProfil = null;
  if (dauer && attemptLabel !== "first") textmengeZaehlen(dauer, { wiederholungen: 1 }); /* zusaetzlicher Versuch */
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
      onLiveText: onLiveText || undefined,
    });
    const stages = [];
    const parsed = parseSafely(result.text, {
      requireSchema: false /* unser Schema unterscheidet sich vom Live-Schema (categories sitzt unter standard/beast) */,
      onRepair: (stage, err) => stages.push(stage + (err ? `:${err.name || "Error"}` : "")),
    });
    /* Dauer sammeln; geschrieben wird sie einmal je Analyse (loggeKiDauer). */
    if (dauer) {
      dauer.httpMs += result.httpMs || 0;
      dauer.waitMs += result.waitMs || 0;
      dauer.wiederholungen += result.wiederholungen || 0;
      dauer.gemessen = true;
      textmengeZaehlen(dauer, result);
    }
    console.log(
      JSON.stringify({
        step: "mistral-single-large-details",
        /* Befund aus dem zweiten Review (30.08.2026): Ohne diese Angabe war im
           Fehlerfall nicht feststellbar, mit welchen Werten die Analyse lief —
           bei einem Vorfall die erste Frage. `null` heisst: kein Profil aktiv,
           es galten die Code-Werte. */
        profil: aktivesProfil || null,
        model: modell,
        attempt: attemptLabel,
        status: parsed ? "ok" : "parse-failed",
        finishReason: result.finishReason,
        promptTokens: result.promptTokens,
        outputTokens: result.outputTokens,
        /* v2.5: Erfolgskontrolle Prompt-Cache. cachedTokens/promptTokens ist die
           Trefferquote; 0 bei ausgeschaltetem Flag ODER Cache-Miss. */
        cachedTokens: result.cachedTokens,
        repairStages: stages,
      })
    );
    return parsed;
  } catch (err) {
    /* BUG-2026-08-28-02: Rettung vor dem Fehlerpfad. Reisst die Uhr, steht im
       Strom oft ein fast vollstaendiges Ergebnis — am 28.08. lagen bei jedem
       gescheiterten Lauf beide Profiltexte fertig in Firestore und wurden
       trotzdem verworfen. `parseSafely` bringt die Reparatur fuer
       abgeschnittenes JSON bereits mit (Stufe truncation-recovery); sie war
       hier nur nie erreichbar, weil der Teiltext mit dem Stack-Frame starb.
       Greift die Rettung nicht, laeuft alles exakt wie bisher weiter. */
    if (hatRettbarenTeiltext(err)) {
      const rettungsStufen = [];
      const gerettet = parseSafely(err.teiltext, {
        requireSchema: false,
        onRepair: (stufe, e) => rettungsStufen.push(stufe + (e ? `:${e.name || "Error"}` : "")),
      });
      /* Der seriöse Text steht seit 01.11.2026 hinter den Karten: Bricht die Antwort
         davor ab und folgt kein zweiter Versuch mehr, sind die Karten mehr wert als
         gar kein Ergebnis. Folgt einer, ist er der bessere Weg. */
      const folgtNeuversuch =
        attemptLabel === "first" &&
        (err.verbindungsabbruch ||
          neuversuchNachZeitgrenze(err, modellEinstellungen(modellDer(dauer)), remainingBudget));
      const brauchbar =
        gerettet &&
        (hatProfilText(gerettet.standard) ||
          hatProfilText(gerettet.beast) ||
          (!folgtNeuversuch && Object.keys(gerettet.standard?.categories || {}).length > 0));
      console.log(
        JSON.stringify({
          step: "single-large-rettung",
          attempt: attemptLabel,
          status: brauchbar ? "gerettet" : "nicht-rettbar",
          teiltextZeichen: err.teiltext.length,
          repairStages: rettungsStufen,
        })
      );
      if (brauchbar) return gerettet;
    }

    /* BUG-2026-08-17-06: Zwei abgebrochene Laeufe (11.08. und 14.08.2026)
       erreichten niemanden — die Analyse starb still. Den Alarm loest seit
       01.10.2026 der Ausgang des Auftrags aus (jobs.js, einer je gescheiterter
       Analyse, ob nun der erste Aufruf, der Neuversuch oder die Nachfrage
       scheiterte). Diese Warnung sagt, WARUM; ein Tierfoto, das trotzdem
       sein Profil bekommt, loest so keinen Fehlalarm mehr aus. */
    /* Erster Abriss: Warnung, es folgt ein Neuversuch (runSingleLargeCall). */
    if (dauer) textmengeZaehlen(Object.assign(dauer, { kiFehler: err }), { wiederholungen: err && err.wiederholungen });
    if (
      attemptLabel === "first" &&
      neuversuchNachZeitgrenze(err, modellEinstellungen(modellDer(dauer)), remainingBudget)
    ) {
      err.verbindungsabbruch = true; /* derselbe Weg wie ein Abriss: ein stiller zweiter Versuch */
    }
    if (err && err.verbindungsabbruch && attemptLabel === "first") {
      meldeAbbruchMitNeuversuch({ profil: aktivesProfil, attempt: attemptLabel, err });
      throw err;
    }
    console.warn(
      JSON.stringify({
        severity: "WARNING",
        step: "mistral-single-large-details",
        /* Befund aus dem zweiten Review (30.08.2026): Ohne diese Angabe war im
           Fehlerfall nicht feststellbar, mit welchen Werten die Analyse lief —
           bei einem Vorfall die erste Frage. `null` heisst: kein Profil aktiv,
           es galten die Code-Werte. */
        profil: aktivesProfil || null,
        attempt: attemptLabel,
        status: attemptLabel === "retry" ? "nachfrage-gescheitert" : "error",
        error: err.message,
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
    if (isRateLimitError(err)) {
      const e = new Error("Mistral rate limit exceeded");
      e.code = "rate_limit";
      throw e;
    }
    throw err;
  }
}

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
