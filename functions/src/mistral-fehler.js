"use strict";

/**
 * mistral-fehler.js — Fehlerantworten von Mistral in einen Fehler uebersetzen.
 *
 * NIE ANTWORTTEXT IN DIE MELDUNG (P4-K02, 21.12.2026): Jede Meldung landet im
 * Betriebsprotokoll, und das haelt seit 16.10.2026 30 Tage. Zitiert Mistral die
 * Eingabe oder ist die Antwort kein JSON, stuenden sonst Profilsaetze darin.
 * Herein kommen nur Status und Fehlercode, als Zahlen; was ein Code bedeutet,
 * steht in Mistrals Error glossary (docs.mistral.ai).
 */

const { markiereAbbruch } = require("./verbindungsfehler");

/** Antwort mit einem Fehlerstatus. `abrechnungsCode` liest die Guthaben-Wache.
 * @param {number} status
 * @param {string} rumpf
 * @returns {Fehler} */
function httpFehler(status, rumpf) {
  const code = /"code"\s*:\s*"?(\d{3,5})(?!\d)/.exec(rumpf)?.[1] || null;
  /** @type {Fehler} */
  const err = Object.assign(new Error(`Mistral HTTP ${status}${code ? ` (Code ${code})` : ""}`), { status });
  if (status === 402 || status === 403) err.abrechnungsCode = /"code"\s*:\s*"?(\d{4})(?!\d)/.exec(rumpf)?.[1] || null;
  return err;
}

/** Der Rumpf liess sich nicht lesen. Ist er kein JSON, zitiert die Meldung von
   Node.js die ersten Zeichen der Antwort: dann ein fester Text.
   @param {Fehler} err
   @returns {Fehler} */
const leseFehler = (err) =>
  err && err.name === "SyntaxError" ? new Error("Mistral-Antwort ist kein lesbares JSON") : markiereAbbruch(err, "");

/** Mistral kann auch mit HTTP 200 eine Fehlermeldung schicken, als Rumpf oder als
   Zeile mitten im Strom. Bis 21.12.2026 wurde sie ueberlesen und sah aus wie
   eine leere Antwort (P3-K05). Sie gilt wie ein Verbindungsabriss: Teiltext
   retten, sonst einmal neu fragen. In die Meldung kommt nur der Fehlercode.
   @param {KiStueck} rumpf
   @param {string} [teiltext] */
function pruefeFehlermeldung(rumpf, teiltext = "") {
  if (!rumpf || typeof rumpf !== "object" || !(rumpf.error || rumpf.object === "error")) return;
  const angabe = /** @type {KiStueck} */ (rumpf.error && typeof rumpf.error === "object" ? rumpf.error : rumpf);
  const code = /^\d{3,5}$/.test(String(angabe.code)) ? Number(angabe.code) : null;
  /** @type {Fehler} */
  const err = new Error(`Mistral meldet einen Fehler in der Antwort${code ? ` (Code ${code})` : ""}`);
  if (/** @type {number} */ (code) >= 400 && /** @type {number} */ (code) < 600)
    err.status = /** @type {number} */ (code);
  throw Object.assign(err, { verbindungsabbruch: true, teiltext });
}

/** Der Fehler, mit dem ein Aufruf an unserer eigenen Zeitgrenze endet.
 * @param {number} ms */
const zeitFehler = (ms) => Object.assign(new Error(`Mistral request timeout after ${ms}ms`), { code: "timeout" });

module.exports = { httpFehler, leseFehler, pruefeFehlermeldung, zeitFehler };
