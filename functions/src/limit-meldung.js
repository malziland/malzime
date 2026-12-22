/**
 * limit-meldung.js — Ist die Nachricht "Stundenlimit erreicht" faellig?
 * Reine Rechnung am Zustand; gerufen von counter.js, verschickt von
 * handle-enqueue.js.
 *
 * Bis 21.12.2026 meldete nur der Einlass, der das Limit GENAU traf (P5-K05).
 * Trug der Worker zwei Auftraege nach oder wurde das Limit gesenkt, sprang der
 * Stand darueber hinweg, und niemand erfuhr davon. Jetzt meldet jeder Einlass
 * bei vollem Limit, auch ein abgewiesener — solange `limitMeldung` in
 * stats/current nichts anderes sagt:
 *   reserviertAm: ein Einlass verschickt gerade; gilt MELDUNG_RESERVIERT_MS
 *   gemeldetAm:   verschickt; gilt ein Zeitfenster lang fuer dieses `limit`
 *   marke:        der Einlass, der reserviert hat
 * Ein Boost (anderes Limit) und ein Reset machen die Meldung wieder frei.
 */

/* BLEIBT IM CODE — Riegel gegen doppelten Versand, keine Betriebsgroesse: muss
   laenger sein als die Zeitgrenze des Versands (5 s, notify.js). */
const MELDUNG_RESERVIERT_MS = 60 * 1000;

/** `marke` (optional): Findet ein Einlass nach verlorener Bestaetigung seine
 *  eigene Reservierung vor, gilt sie weiter (P2-K02).
 * @param {Zaehlerstand} data
 * @param {number} limit
 * @param {number} now
 * @param {number} windowMs
 * @param {number} [marke] */
function meldungFaellig(data, limit, now, windowMs, marke) {
  const m = data.limitMeldung;
  if (!m || m.limit !== limit || (marke !== undefined && m.marke === marke)) return true;
  return now - (m.gemeldetAm || 0) >= windowMs && now - (m.reserviertAm || 0) >= MELDUNG_RESERVIERT_MS;
}

module.exports = { meldungFaellig, MELDUNG_RESERVIERT_MS };
