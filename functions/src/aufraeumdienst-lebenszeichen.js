"use strict";

/**
 * aufraeumdienst-lebenszeichen.js — wer bewacht den Aufraeumdienst? (S4-K01)
 *
 * Der Aufraeumdienst (handle-reap.js) loescht nach den zugesagten Fristen und
 * traegt fast alle Wachen. Blieb er aus oder haengen, meldete das niemand.
 * Er schreibt darum nach jedem Lauf, in dem nichts liegen blieb,
 * den Zeitpunkt nach `stats/aufraeumdienst` (hoechstens alle zehn Minuten), und
 * die taegliche Wache (`laufzeitWache`, 7:20) sieht nach. Umgekehrt bewacht er
 * sie (erinnerungs-waechter.js): Jeder der zwei meldet den Ausfall des anderen.
 */

const { datenbank } = require("./db");
const { mitZeitgrenze, wienerZeit } = require("./wachen-hilfen");

const DOKUMENT = "stats/aufraeumdienst";
/* BLEIBT IM CODE — Schreibabstand und Schwelle der Alarmierung, keine
   Betriebseinstellung. AUSSCHLIESSLICH: 60 Minuten nein, 61 ja. */
const SCHREIBEN_ALLE_MS = 10 * 60 * 1000;
const HOECHSTALTER_MS = 60 * 60 * 1000;

let zuletztGeschrieben = 0;

/** Nach einem vollstaendigen Lauf. Wirft nie: Fehlt es, meldet die taegliche Wache. */
async function schreibeAufraeumdienstLebenszeichen() {
  const jetzt = Date.now();
  if (jetzt >= zuletztGeschrieben && jetzt - zuletztGeschrieben < SCHREIBEN_ALLE_MS) return;
  try {
    await mitZeitgrenze(datenbank().doc(DOKUMENT).set({ letzterLauf: jetzt }));
    zuletztGeschrieben = jetzt;
  } catch (err) {
    console.warn(
      JSON.stringify({
        severity: "WARNING",
        step: "reap",
        warning: "aufraeumdienst-lebenszeichen-fehlgeschlagen",
        code: (err && /** @type {Fehler} */ (err).code) || null,
      })
    );
  }
}

/** Ist das Lebenszeichen frisch? Meldet sonst per Push und als Fehlerzeile. Wirft,
 *  wenn es sich auch beim zweiten Mal nicht lesen laesst (der Aufrufer protokolliert).
 * @param {{ melder: Melder }} angaben
 * @returns {Promise<{ auffaellig: boolean }>} */
async function pruefeAufraeumdienst({ melder }) {
  const lesen = () => mitZeitgrenze(datenbank().doc(DOKUMENT).get());
  const snap = /** @type {Stand<{ letzterLauf?: number }>} */ (await lesen().catch(lesen));
  const letzter = Number((snap.exists && snap.data().letzterLauf) || 0);
  if (letzter && Date.now() - letzter <= HOECHSTALTER_MS) return { auffaellig: false };
  console.error(
    JSON.stringify({
      severity: "ERROR",
      step: "aufraeumdienst-wache",
      error: "aufraeumdienst-lebenszeichen-veraltet",
      letzterLauf: letzter ? new Date(letzter).toISOString() : null,
    })
  );
  await melder(
    `Der Aufraeumdienst ist ${letzter ? `seit ${wienerZeit(letzter)} Uhr nicht mehr` : "noch nie"} vollstaendig gelaufen. ` +
      "Fotos und Ergebnisse werden womoeglich nicht nach 2 Stunden geloescht, und die Meldungen zu Guthaben, " +
      "Wartezeit und Wartungsmodus fallen aus. Was tun: RUNBOOK, Abschnitt Aufraeumdienst steht."
  );
  return { auffaellig: true };
}

module.exports = { schreibeAufraeumdienstLebenszeichen, pruefeAufraeumdienst };
