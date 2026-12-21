/**
 * Jede Sprache aus locales/manifest.json ist auf dem Server vollstaendig
 * (P6-K05, 21.12.2026). Vorher blieb eine Sprache ohne muster.js in jedem Test
 * gruen, und der Server lehnte in ihr jede Analyse ab. Anleitung:
 * docs/SETUP.md, "Neue Sprache hinzufuegen".
 */
const fs = require("node:fs");
const path = require("node:path");
const { manifest, loadPrompts, loadAnimals, loadMuster } = require("../i18n");
const { kurzauftragFuer } = require("../kurzauftrag");
const { applyMinorSafety } = require("../minor-safety");

const ORDNER = path.join(__dirname, "../locales");
const WEBSITE = path.join(__dirname, "../../../public/locales/manifest.json");
const DATEIEN = ["prompts.js", "muster.js", "animals.js", "kurzauftrag.js"];

/* Der Kinderschutz-Filter und die Altersauslese lesen den Text der KI mit
   Wortlisten je Sprache (minor-safety-woerter.js, alters-lesbarkeit-woerter.js).
   Ohne Eintrag dort gaebe es in der neuen Sprache keinen Schutz. Je Sprache:
   ein Alterssatz mit 14 Jahren, eine Werbung der harten Liste, eine, die nur
   bei Minderjaehrigen wegfaellt, und eine harmlose als Gegenprobe. */
const SCHUTZ_PROBEN = {
  de: { alter: "Du bist etwa vierzehn Jahre alt.", immer: "Schusswaffen", minor: "Sportwetten", harmlos: "Turnschuhe" },
  en: { alter: "You are about fourteen years old.", immer: "Firearms", minor: "Sports betting", harmlos: "Sneakers" },
};

/* Aufbau statt Inhalt: dieselben Schluessel in jeder Tiefe. */
function aufbau(wert) {
  if (Array.isArray(wert)) return "Liste";
  if (wert && typeof wert === "object") {
    return Object.fromEntries(
      Object.keys(wert)
        .sort()
        .map((k) => [k, aufbau(wert[k])])
    );
  }
  return typeof wert;
}

test("Server und Website bieten dieselben Sprachen an", () => {
  const website = JSON.parse(fs.readFileSync(WEBSITE, "utf8"));
  expect([...manifest.languages].sort()).toEqual([...website.languages].sort());
});

describe.each(manifest.languages)("Sprache %s", (lang) => {
  test.each(DATEIEN)("%s liegt im Sprachordner", (datei) => {
    expect(fs.existsSync(path.join(ORDNER, lang, datei))).toBe(true);
  });

  test("Auftraege, Vorlagen und Tierprofile haben denselben Aufbau wie die Standardsprache", () => {
    expect(aufbau(loadPrompts(lang))).toEqual(aufbau(loadPrompts(manifest.default)));
    expect(aufbau(loadAnimals(lang))).toEqual(aufbau(loadAnimals(manifest.default)));
    expect(loadMuster(lang).map(aufbau)).toEqual(loadMuster(manifest.default).map(aufbau));
  });

  test("der Kurzauftrag passt auf den Auftrag dieser Sprache", () => {
    expect(kurzauftragFuer(lang).varianten).toHaveLength(loadMuster(lang).length);
  });

  test("Kinderschutz-Filter und Altersauslese verstehen die Sprache", () => {
    const probe = SCHUTZ_PROBEN[lang];
    expect(probe).toBeDefined();
    const profil = { ad_targeting: [probe.immer, probe.minor, probe.harmlos], categories: {} };
    const bericht = applyMinorSafety({ boost: profil }, { alterText: probe.alter, lang });
    expect(bericht.alter).toBe(14);
    expect(profil.ad_targeting).toEqual([probe.harmlos]);
  });
});
