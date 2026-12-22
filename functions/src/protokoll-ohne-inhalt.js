"use strict";

/**
 * protokoll-ohne-inhalt.js — was vom Analyseweg ins Betriebsprotokoll darf.
 *
 * Laut Datenschutzerklaerung traegt es keine Inhalte. Zwei Wege fuehrten an
 * dieser Zusage vorbei (Abnahme 22.12.2026): die Meldung eines Fehlers, den
 * JavaScript selbst wirft, und der Name einer Karte, den die KI erfindet.
 */

const { REQUIRED_CARDS } = require("./mistral-antwort");

/* Fehler, die JavaScript selbst wirft, zitieren in ihrer Meldung gern den Wert,
   an dem sie scheitern — auf dem Analyseweg waere das Text der KI ueber einen
   Menschen ("Cannot create property ... on string '...'"). Ins Protokoll kommt
   ihre Meldung nur in diesen Formen, die allein Namen aus unserem Code tragen. */
const MELDUNG_OHNE_INHALT = [
  /^(?:terminated|fetch failed)$/,
  /^Cannot (?:read|set) properties of (?:undefined|null) \((?:reading|setting) '[\w$]{1,60}'\)$/,
  /^[\w$]{1,60}(?:\.[\w$]{1,60}){0,4} is not a function$/,
];

/**
 * Meldung eines Fehlers fuers Protokoll, nie mit Text aus der KI-Antwort. Unsere
 * eigenen Fehler (`Error`) tragen feste Texte und bleiben, wie sie sind.
 * @param {Fehler|null|undefined} err
 */
function meldungOhneInhalt(err) {
  const text = String((err && err.message) || "");
  const vonJavaScript = err instanceof TypeError || err instanceof SyntaxError || err instanceof RangeError;
  if (!vonJavaScript || MELDUNG_OHNE_INHALT.some((form) => form.test(text))) return text;
  return `${err.name} (Meldung nicht protokolliert)`;
}

/** Den Namen einer Karte waehlt die KI; ausserhalb unserer Liste koennte er
   selbst ein Sperrwort sein und kommt deshalb nicht ins Protokoll.
   @param {string} feld */
function nurBekannteKarte(feld) {
  const [, name] = /^categories\.(\w+)/.exec(feld) || [];
  return !name || REQUIRED_CARDS.includes(name) ? feld : feld.replace(name, "unbekannt");
}

module.exports = { meldungOhneInhalt, nurBekannteKarte };
