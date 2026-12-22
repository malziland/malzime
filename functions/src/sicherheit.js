"use strict";

/**
 * sicherheit.js — wie sicher sich die KI bei einer Karte ist: in Worten oder
 * als Zahl. Large 3 und Large 4 schreiben eine Zahl. Modelle mit Kurzauftrag
 * waehlen eines von vier Worten (locales/<sprache>/kurzauftrag.js,
 * `sicherheit`); die Anzeige braucht die Zahl.
 */

const { manifest, loadKurzauftrag } = require("./i18n");

/* BLEIBT IM CODE — Uebersetzung, keine Betriebseinstellung. `ab`: Untergrenze,
   mit der die Zahlen der Formvorlagen zu Worten werden. */
const STUFEN = [
  { ab: 0.88, wert: 0.92 },
  { ab: 0.7, wert: 0.8 },
  { ab: 0.55, wert: 0.62 },
  { ab: 0, wert: 0.4 },
];
const OHNE_ANGABE = 0.5;

const WORT_ZU_ZAHL = new Map(
  manifest.languages.flatMap((lang) => loadKurzauftrag(lang).sicherheit.map((wort, i) => [wort, STUFEN[i].wert]))
);

/** @param {number} zahl
 * @param {string[]} worte */
const alsWort = (zahl, worte) => worte[STUFEN.findIndex((s) => zahl >= s.ab)];

/** @param {unknown} angabe */
function alsZahl(angabe) {
  if (typeof angabe === "number") return Math.max(0, Math.min(1, angabe));
  const zahl = typeof angabe === "string" ? WORT_ZU_ZAHL.get(angabe.trim().toLowerCase()) : undefined;
  return zahl === undefined ? OHNE_ANGABE : zahl;
}

module.exports = { alsWort, alsZahl, STUFEN };
