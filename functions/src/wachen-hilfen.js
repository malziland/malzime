"use strict";

/**
 * wachen-hilfen.js — was mehrere Wachen brauchen (P5-K09, P5-K12).
 *
 * Vorher hatte nur die Guthaben-Wache eine Zeitgrenze um ihre Datenbank-
 * Zugriffe: Hing eine der Wachen davor, kam sie im selben Lauf des
 * Aufraeumdienstes nicht mehr dran.
 */

/* BLEIBT IM CODE — Schutzgrenze, keine Betriebseinstellung: So lange wartet
   eine Wache hoechstens auf einen Datenbank-Zugriff. */
const WARTEN_MS = 5000;

/** Wartet hoechstens `ms` auf das Versprechen, sonst Fehler mit code "zeitgrenze".
 *  Der haengende Zugriff selbst wird dabei nicht abgebrochen.
 * @template T
 * @param {Promise<T>} versprechen
 * @param {number} [ms]
 * @returns {Promise<T>} */
function mitZeitgrenze(versprechen, ms = WARTEN_MS) {
  /** @type {NodeJS.Timeout|undefined} */
  let uhr;
  /** @type {Promise<never>} */
  const grenze = new Promise((_, ablehnen) => {
    uhr = setTimeout(() => ablehnen(Object.assign(new Error("Zeitgrenze"), { code: "zeitgrenze" })), ms);
  });
  return Promise.race([versprechen, grenze]).finally(() => clearTimeout(uhr));
}

const WIENER_ZEIT = new Intl.DateTimeFormat("de-AT", {
  timeZone: "Europe/Vienna",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "21.10. 10:25" — Zeitpunkt in Wiener Zeit, fuer die Nachrichten.
 * @param {number} ms */
const wienerZeit = (ms) => WIENER_ZEIT.format(new Date(ms)).replace(",", "");

/** Eine Pruefung des taeglichen Laufs (index.js, laufzeitWache): mit eigener
   Zeitgrenze, ihr Ergebnis im Protokoll. Sie wirft nie, damit die naechste
   drankommt. Liefert sie nichts, hat sie ihre Zeile schon geschrieben.
   @param {string} step
   @param {number} hoechstensMs
   @param {() => Promise<object|null>} pruefung */
async function tagespruefung(step, hoechstensMs, pruefung) {
  try {
    const ergebnis = await mitZeitgrenze(pruefung(), hoechstensMs);
    if (ergebnis) console.log(JSON.stringify({ step, ...ergebnis }));
  } catch (fehler) {
    const grund = String(/** @type {Fehler} */ (fehler).message);
    console.error(JSON.stringify({ step, status: "fehler", grund }));
  }
}

module.exports = { mitZeitgrenze, tagespruefung, wienerZeit };
