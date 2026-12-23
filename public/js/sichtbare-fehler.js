/* ── Eine Fehlermeldung steht auf dem Bildschirm ─────────────────────────
   Seit 22.12.2026 ein eigenes Modul (vorher Teil von api.js): die zwei
   Handgriffe, die auf jedem Fehlerweg des Analyse-Ablaufs dazugehoeren —
   melden, was das Kind sieht, und wegraeumen, was daneben falsch aussaehe. */

import { elements } from "./dom.js";
import { state } from "./state.js";
import { kartenAufbauVerwerfen } from "./render.js";
import * as realitaetsCheck from "./realitaets-check.js";
import * as liveAnzeige from "./live-anzeige.js";
import { logClientError } from "./error-logger.js";
import { wakeLockStatus } from "./wake-lock.js";

/** SICHTBAR HEISST GEMELDET (16.09.2026): Sechs Fehlermeldungen, die ein Kind
   auf dem Bildschirm sieht, gingen nie an die Fehlererfassung — die Auswertung
   des Workshop-Tags konnte deshalb nur die Faelle zaehlen, die ohnehin gemeldet
   wurden. Die Meldung traegt den Schluessel des angezeigten Textes als
   Fehlerart; weitere Felder nur aus der festen Liste des Melders.
   @param {string} schluessel
   @param {string} phase
   @param {Fehlerkontext} [zusatz] */
export function meldeSichtbarenFehler(schluessel, phase, zusatz = {}) {
  logClientError(new Error(schluessel), { phase, wakeLock: wakeLockStatus(), ...zusatz });
}

/** Alles vom Profil weg: vor einem neuen Durchgang, und wenn das Zeichnen
   mittendrin gescheitert ist. */
export function profilWegraeumen() {
  /* v3.1: Der Realitäts-Check des vorigen Ergebnisses ist hinfällig —
     Antworten, Sperre, Ergebnis und Karte vollständig zurück. */
  realitaetsCheck.zuruecksetzen();
  /* Auch einen noch wartenden Aufbau: Sonst erscheint der Ort des vorigen Fotos
     neben dem neuen (Schluss-Audit 22.12.2026, S1-K02). */
  if (elements.gpsMap) kartenAufbauVerwerfen();
  const { facts, privacy, targeting, dataValue, simulation, exportPdf } = elements;
  for (const bereich of [facts, privacy, targeting, dataValue, simulation]) {
    if (bereich) bereich.innerHTML = "";
  }
  if (exportPdf) exportPdf.classList.add("export-btn--hidden");
}

/* Fehlerweg: Live-Anzeige weg UND die waehrend des Laufs schon gezeigten
   Kategorie-Karten — neben der Fehlermeldung saehen sie aus wie ein halbes
   Profil (Fund der Pruefrunde 01.10.2026). Nicht in liveAnzeige.abbrechen():
   Das laeuft auch nach dem Rendern eines fertigen Ergebnisses. */
export function liveAbbrechenWegenFehler() {
  liveAnzeige.abbrechen();
  profilWegraeumen();
  state.lastData = null;
}
