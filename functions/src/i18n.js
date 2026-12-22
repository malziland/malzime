"use strict";

/**
 * i18n.js — Backend-Loader für sprachspezifische Inhalte.
 *
 * Lädt beim Cold Start das Manifest und stellt Funktionen bereit
 * um die richtige Sprache aufzulösen und Content-Module zu laden.
 */

const fs = require("fs");
const path = require("path");

const localesDir = path.join(__dirname, "locales");
const manifestRaw = JSON.parse(fs.readFileSync(path.join(localesDir, "manifest.json"), "utf8"));
/* BUG-007: Manifest-Struktur validieren — fehlendes languages-Array wuerde zu TypeError fuehren */
if (!Array.isArray(manifestRaw.languages) || typeof manifestRaw.default !== "string") {
  throw new Error("Invalid locale manifest: missing languages array or default string");
}
/** @type {{ languages: string[], default: string }} */
const manifest = manifestRaw;

/**
 * Löst einen angefragten Sprachcode gegen das Manifest auf.
 * Gibt die Sprache zurück wenn verfügbar, sonst den Default.
 *
 * @param {unknown} requestedLang — Sprachcode aus dem Request (z.B. "en")
 * @returns {string} — Aufgelöster Sprachcode (z.B. "de")
 */
function resolveLanguage(requestedLang) {
  if (typeof requestedLang === "string" && manifest.languages.includes(requestedLang)) {
    return requestedLang;
  }
  return manifest.default;
}

/**
 * Lädt das Tier-Profil-Content-Modul für eine Sprache.
 * Fallback auf Default wenn das Modul nicht existiert.
 *
 * @param {string} lang — Aufgelöster Sprachcode
 * @returns {Tiertexte} — Content-Modul (names, grammar, normal, boost)
 */
function loadAnimals(lang) {
  const modulePath = path.join(localesDir, lang, "animals.js");
  if (fs.existsSync(modulePath)) {
    return require(modulePath);
  }
  return require(path.join(localesDir, manifest.default, "animals.js"));
}

/**
 * Lädt das Prompt-Content-Modul für eine Sprache.
 * Fallback auf Default wenn das Modul nicht existiert.
 *
 * @param {string} lang — Aufgelöster Sprachcode
 * @returns {Auftragstexte} — Content-Modul (singleLargePrompt, beastAdsSystem, beastAdsUser, brandBlocklistBlock, injectionWarning)
 */
function loadPrompts(lang) {
  const modulePath = path.join(localesDir, lang, "prompts.js");
  if (fs.existsSync(modulePath)) {
    return require(modulePath);
  }
  return require(path.join(localesDir, manifest.default, "prompts.js"));
}

/** Sprachdateien des Kurzauftrags (kurzauftrag.js): Unterschiede zum normalen
   Auftrag und die Formvorlagen. Fallback wie oben.
   @param {string} lang
   @param {string} datei */
function loadDatei(lang, datei) {
  const modulePath = path.join(localesDir, lang, datei);
  return require(fs.existsSync(modulePath) ? modulePath : path.join(localesDir, manifest.default, datei));
}
/** @param {string} lang
 * @returns {Kurzauftragstexte} */
const loadKurzauftrag = (lang) => loadDatei(lang, "kurzauftrag.js");
/** @param {string} lang
 * @returns {Formvorlage[]} */
const loadMuster = (lang) => loadDatei(lang, "muster.js");

module.exports = { resolveLanguage, loadAnimals, loadPrompts, loadKurzauftrag, loadMuster, manifest };
