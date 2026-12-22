/* ── Eine Fehlermeldung steht auf dem Bildschirm ─────────────────────────
   Seit 22.12.2026 ein eigenes Modul (vorher Teil von api.js): die zwei
   Handgriffe, die auf jedem Fehlerweg des Analyse-Ablaufs dazugehoeren —
   melden, was das Kind sieht, und wegraeumen, was daneben falsch aussaehe. */

import { elements } from "./dom.js";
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

/* Fehlerweg: Live-Anzeige weg UND die waehrend des Laufs schon gezeigten
   Kategorie-Karten — neben der Fehlermeldung saehen sie aus wie ein halbes
   Profil (Fund der Pruefrunde 01.10.2026). Nicht in liveAnzeige.abbrechen():
   Das laeuft auch nach dem Rendern eines fertigen Ergebnisses. */
export function liveAbbrechenWegenFehler() {
  liveAnzeige.abbrechen();
  if (elements.facts) elements.facts.innerHTML = "";
}
