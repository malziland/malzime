"use strict";

/**
 * kurzauftrag.js — Auftrag und festes Antwortschema fuer Modelle, die beides
 * brauchen (modell-einstellungen.js, `kurzauftrag: true`).
 *
 * Der Auftrag wird aus dem normalen ABGELEITET (locales/<sprache>/kurzauftrag.js
 * nennt nur die Unterschiede): Eine Regel, die in prompts.js dazukommt — etwa
 * zum Kinderschutz —, gilt damit fuer jedes Modell. Passt eine der Stellen
 * nicht mehr, bricht der Aufbau ab; kurzauftrag.test.js faengt das vor der
 * Auslieferung.
 *
 * Das Schema erzwingt jede Karte: Ohne Schema liess Mistral 5 Nano bei 2 von
 * 42 Analysen Karten weg, mit Schema bei 0 von 84 (gemessen 19.12.2026).
 */

const { loadPrompts, loadKurzauftrag, loadMuster } = require("./i18n");
const { alsWort } = require("./sicherheit");

/** @param {string} text
 * @param {Textaenderung} aenderung */
function anwenden(text, { text: alt, von, bis, nach, neu, anzahl = 1 }) {
  const stelle = /** @type {string} */ (alt || von || nach);
  const gefunden = text.split(stelle).length - 1;
  if (gefunden !== anzahl) {
    throw new Error(`kurzauftrag: Stelle ${gefunden}-mal statt ${anzahl}-mal gefunden: "${stelle.slice(0, 60)}"`);
  }
  if (alt) return text.split(alt).join(neu);
  const anfang = text.indexOf(stelle);
  if (nach) return text.slice(0, anfang + nach.length) + neu + text.slice(anfang + nach.length);
  const ende = text.indexOf(/** @type {string} */ (bis), anfang + /** @type {string} */ (von).length);
  if (ende < 0) throw new Error(`kurzauftrag: Ende fehlt nach "${/** @type {string} */ (von).slice(0, 60)}"`);
  return text.slice(0, anfang) + neu + text.slice(ende);
}

/** Schema aus der Formvorlage: dieselben Felder in derselben Reihenfolge (die
   Live-Anzeige braucht `label` vor `value`), alle Pflicht, keine weiteren.
   @param {unknown} wert
   @param {string[]} worte
   @param {string} [name]
   @returns {object} */
function schemaAus(wert, worte, name = "") {
  if (name === "confidence") return { type: "string", enum: worte };
  if (name === "subject") return { type: "string", enum: ["HUMAN", "MIXED", "ANIMAL_ONLY", "OTHER"] };
  if (Array.isArray(wert)) return { type: "array", items: { type: "string" } };
  if (wert && typeof wert === "object") {
    return {
      type: "object",
      additionalProperties: false,
      required: Object.keys(wert),
      properties: Object.fromEntries(Object.entries(wert).map(([n, w]) => [n, schemaAus(w, worte, n)])),
    };
  }
  return { type: "string" };
}
/** @param {string} name
 * @param {object} schema */
const alsSchema = (name, schema) => ({ name, strict: true, schema });

const WERBE_SCHEMA = alsSchema("werbung", schemaAus({ ad_targeting: [""] }, []));

/** @type {Map<string, { varianten: string[], schema: object }>} */
const fertig = new Map();
/** { varianten, schema } je Sprache, einmal je Instanz gebaut.
 * @param {string} lang */
function kurzauftragFuer(lang) {
  if (!fertig.has(lang)) {
    const { aenderungen, sicherheit } = loadKurzauftrag(lang);
    const muster = loadMuster(lang);
    const inWorten = (/** @type {string} */ k, /** @type {unknown} */ v) =>
      k === "confidence" ? alsWort(/** @type {number} */ (v), sicherheit) : v;
    const varianten = loadPrompts(lang).singleLargePromptVarianten.map((auftrag, i) => {
      const vorlage = JSON.stringify(muster[i], null, 2);
      if (!auftrag.endsWith(vorlage)) throw new Error(`kurzauftrag: Formvorlage ${i} steht nicht am Ende`);
      const regeln = aenderungen.reduce(anwenden, auftrag.slice(0, -vorlage.length));
      return regeln + JSON.stringify(muster[i], inWorten, 2);
    });
    fertig.set(lang, { varianten, schema: alsSchema("profil", schemaAus(muster[0], sicherheit)) });
  }
  return fertig.get(lang);
}

module.exports = { kurzauftragFuer, WERBE_SCHEMA, _anwenden: anwenden };
