"use strict";

/**
 * mistral-strom.js — eine Mistral-Antwort lesen, waehrend sie entsteht.
 *
 * Nimmt den Datenstrom auseinander, haengt die Textstuecke aneinander und
 * reicht der Live-Anzeige weiter, was schon gezeigt werden darf. Zeitgrenze,
 * Wiederholung und Fehler des Aufrufs liegen in mistral-http.js; abgetrennt von
 * dort am 22.12.2026.
 */

const { extrahiereLiveText } = require("./mistral-antwort");
const { pruefeFehlermeldung } = require("./mistral-fehler");
const { liveOhneHarteWoerter, ohneAngefangeneWoerter } = require("./minor-safety");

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
let liveIntervalMs = 2000;

/** @param {number} [ms] */
function _setLiveIntervalMsForTest(ms) {
  liveIntervalMs = typeof ms === "number" ? ms : 2000;
}

/** Der Text eines Stuecks. Analog zum Nicht-Stream-Pfad: multimodale Antworten
   koennen ihn als Array von {type:"text"}-Teilen liefern.
   @param {unknown} delta
   @returns {string} */
function textAusDelta(delta) {
  if (typeof delta === "string") return delta;
  if (!Array.isArray(delta)) return "";
  return delta
    .filter((teil) => teil && teil.type === "text")
    .map((teil) => teil.text)
    .join("");
}

/** Die Daten einer Zeile, oder undefined, wenn sie keine traegt.
 * @param {string} zeile
 * @returns {KiStueck|undefined} */
function datenDerZeile(zeile) {
  if (!zeile.startsWith("data:")) return undefined; /* Leerzeilen, Kommentare */
  const nutzlast = zeile.slice(5).trim(); /* nimmt auch ein \r vor dem \n weg (CRLF) */
  if (nutzlast === "[DONE]") return undefined; /* Ende-Marker traegt keine Daten */
  try {
    const daten = JSON.parse(nutzlast);
    /* Auch `null` oder eine Zahl ist gueltiges JSON, traegt aber nichts. */
    return daten && typeof daten === "object" ? daten : undefined;
  } catch (_) {
    return undefined; /* defensiv: eine unlesbare Zeile kippt nicht den Aufruf */
  }
}

/** Traegt ein Datenstueck in den Stand der Antwort ein.
 * @param {KiStueck} chunk
 * @param {KiRohantwort} stand */
function uebernimmStueck(chunk, stand) {
  pruefeFehlermeldung(chunk, stand.text);
  const choice = chunk.choices?.[0];
  stand.text += textAusDelta(choice?.delta?.content);
  if (choice?.finish_reason) stand.finishReason = choice.finish_reason;
  if (chunk.usage) stand.usage = chunk.usage; /* kommt im letzten Chunk */
}

/** Verarbeitet alle KOMPLETTEN Zeilen und gibt den Rest zurueck: Er wartet auf
   den naechsten Chunk.
   @param {string} rohtext
   @param {KiRohantwort} stand
   @returns {string} */
function uebernimmZeilen(rohtext, stand) {
  const zeilen = rohtext.split("\n");
  const rest = zeilen.pop();
  for (const zeile of zeilen) {
    const chunk = datenDerZeile(zeile);
    if (chunk !== undefined) uebernimmStueck(chunk, stand);
  }
  return /** @type {string} */ (rest); /* split liefert mindestens ein Stueck */
}

/** Eine Live-Welle, still bei Fehlern. Solange nicht einmal der Standard-Text
   begonnen hat (standard === null), gibt es nichts zu melden — Beast beginnt
   ohnehin erst nach dem Standard-Profil.
   @param {string} text
   @param {LiveEmpfaenger} onLiveText */
function sendeLiveWelle(text, onLiveText) {
  try {
    /* Kinderschutz: Karten mit einem Wort der harten Liste erscheinen live
       nicht, das Fazit nur bis vor den Treffer und ohne halbe Woerter. */
    const live = liveOhneHarteWoerter(extrahiereLiveText(text, ohneAngefangeneWoerter));
    /* Callback nicht awaiten (nebenlaeufig) — aber eine Rejection MUSS
       abgefangen werden, sonst stuerzt der Prozess ab. */
    if (live.standard !== null) Promise.resolve(onLiveText(live)).catch(() => {});
  } catch (_) {
    /* still: Der Live-Text ist reiner Komfort, nie Pflicht. */
  }
}

/**
 * Liest eine Mistral-Antwort im SSE-Stream-Format zu Ende und liefert
 * `{ text, finishReason, usage }`. Nebenlaeufig wird hoechstens alle
 * `liveIntervalMs` der Live-Text extrahiert und an `onLiveText` gegeben —
 * Fehler im Callback oder in der Extraktion werden still geschluckt, sie
 * duerfen den Aufruf NIE scheitern lassen.
 *
 * BUG-2026-08-28-02: Der bereits gelesene Text wird in `spur.text` nach aussen
 * mitgefuehrt. Reisst die Uhr mitten im Strom, wirft der Reader einen
 * AbortError und der Text waere sonst mit dem Stack-Frame verloren — obwohl
 * darin ein fast vollstaendiges Ergebnis steht.
 * @param {Response} res
 * @param {LiveEmpfaenger} onLiveText
 * @param {{ text?: string }} spur
 * @returns {Promise<KiRohantwort>}
 */
async function leseStreamAntwort(res, onLiveText, spur) {
  const reader = /** @type {ReadableStream<Uint8Array>} */ (res.body).getReader();
  /* {stream: true}: haelt unvollstaendige Mehrbyte-Sequenzen (Umlaute,
     Emojis) zurueck, bis die restlichen Bytes im naechsten Chunk ankommen —
     ohne das entstuenden Ersatzzeichen mitten im Text. */
  const decoder = new TextDecoder("utf-8");
  /** @type {KiRohantwort} */
  const stand = { text: "", finishReason: "unknown", usage: {} };
  let zeilenRest = ""; /* noch nicht durch \n abgeschlossene SSE-Rohdaten */
  let letzteWelle = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) return stand;
    zeilenRest = uebernimmZeilen(zeilenRest + decoder.decode(value, { stream: true }), stand);
    spur.text = stand.text;

    const jetzt = Date.now();
    if (jetzt - letzteWelle >= liveIntervalMs) {
      letzteWelle = jetzt;
      sendeLiveWelle(stand.text, onLiveText);
    }
  }
}

module.exports = { leseStreamAntwort, _setLiveIntervalMsForTest };
