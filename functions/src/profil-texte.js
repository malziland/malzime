"use strict";

/**
 * profil-texte.js — welche Felder eines Profils ein Mensch als Fliesstext liest.
 *
 * EINE LISTE fuer alle, die solche Texte pruefen: Kinderschutz-Filter und
 * Meldung (minor-safety-fliesstext.js) und die Live-Anzeige (minor-safety-saetze.js).
 * Bis 21.12.2026 zaehlte jede Stelle selbst auf und vergass die Ueberschrift
 * der Karte, die die KI ebenso frei schreibt wie den Text (P3-K01). Kommt ein
 * sichtbares Textfeld dazu, gehoert es HIERHER; der Test
 * kinderschutz-alle-textfelder.test.js wird rot, wenn eines fehlt.
 *
 * Werbung und Trigger sind Listen mit eigenen Regeln und stehen nicht hier.
 */

const { loadMuster } = require("./i18n");

/** Eine Karte heisst im Ergebnis { label, value }, live { bezeichnung, wert }.
 * @param {Partial<Karte & LiveKarte>|null|undefined} karte
 * @returns {string[]} */
const kartenTexte = (karte) =>
  karte && typeof karte === "object"
    ? /** @type {string[]} */ (
        [karte.label, karte.value, karte.bezeichnung, karte.wert].filter((t) => typeof t === "string" && t)
      )
    : [];

/** Alle Fliesstexte eines fertigen Profils: { feld, art, schluessel, text }.
   `feld` steht so im Protokoll (nur der Name, nie der Text). Die Liste wird
   vor dem ersten Eingriff gebaut; eine Karte darf danach wegfallen.
   @param {KiProfil} profil
   @returns {Fliesstext[]} */
function fliesstexte(profil) {
  /** @type {Array<Partial<Fliesstext>>} */
  const texte = [{ feld: "profileText", art: "fazit", text: profil.profileText }];
  for (const [schluessel, karte] of Object.entries(profil.categories || {})) {
    if (!karte) continue;
    texte.push({ feld: `categories.${schluessel}.label`, art: "ueberschrift", schluessel, text: karte.label });
    texte.push({ feld: `categories.${schluessel}`, art: "karte", schluessel, text: karte.value });
  }
  return /** @type {Fliesstext[]} */ (texte.filter(({ text }) => typeof text === "string" && text));
}

/** Die feste Ueberschrift einer Karte aus der Formvorlage der Sprache;
   `undefined` bei einer Karte, die es dort nicht gibt.
   @param {string} schluessel
   @param {string} [lang] */
function festeUeberschrift(schluessel, lang) {
  const karten = loadMuster(lang || "de")[0].standard.categories;
  return Object.hasOwn(karten, schluessel) ? /** @type {Karte} */ (karten[schluessel]).label : undefined;
}

module.exports = { kartenTexte, fliesstexte, festeUeberschrift };
