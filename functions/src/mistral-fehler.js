"use strict";

/**
 * mistral-fehler.js — Fehlerantworten von Mistral in einen Fehler uebersetzen.
 * In die Meldung kommen nur Status und Fehlercode.
 */

/* Mistral kann auch mit HTTP 200 eine Fehlermeldung schicken, als Rumpf oder als
   Zeile mitten im Strom. Bis 21.12.2026 wurde sie ueberlesen und sah aus wie
   eine leere Antwort (P3-K05). Sie gilt wie ein Verbindungsabriss: Teiltext
   retten, sonst einmal neu fragen. In die Meldung kommt nur der Fehlercode. */
function pruefeFehlermeldung(rumpf, teiltext = "") {
  if (!rumpf || typeof rumpf !== "object" || !(rumpf.error || rumpf.object === "error")) return;
  const angabe = rumpf.error && typeof rumpf.error === "object" ? rumpf.error : rumpf;
  const code = /^\d{3,5}$/.test(String(angabe.code)) ? Number(angabe.code) : null;
  const err = new Error(`Mistral meldet einen Fehler in der Antwort${code ? ` (Code ${code})` : ""}`);
  if (code >= 400 && code < 600) err.status = code;
  throw Object.assign(err, { verbindungsabbruch: true, teiltext });
}

/* Der Fehler, mit dem ein Aufruf an unserer eigenen Zeitgrenze endet. */
const zeitFehler = (ms) => Object.assign(new Error(`Mistral request timeout after ${ms}ms`), { code: "timeout" });

module.exports = { pruefeFehlermeldung, zeitFehler };
