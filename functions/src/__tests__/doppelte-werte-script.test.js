/**
 * scripts/pruefe-doppelte-werte.py: welche Schreibweisen einer Zahl der Waechter
 * sieht (P6-K07, 21.12.2026). Vorher sah er nur `const GROSS = Zahl;` am
 * Zeilenanfang; `let`, Objektwerte und eine Zahl im setTimeout gingen durch.
 */
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const WURZEL = path.resolve(__dirname, "../../..");
const SKRIPT = "scripts/pruefe-doppelte-werte.py";
let nachbau;

beforeAll(() => {
  nachbau = fs.mkdtempSync(path.join(os.tmpdir(), "malzime-doppelte-werte-"));
  fs.mkdirSync(path.join(nachbau, "scripts"));
  fs.mkdirSync(path.join(nachbau, "functions/src"), { recursive: true });
  fs.copyFileSync(path.join(WURZEL, SKRIPT), path.join(nachbau, SKRIPT));
  for (const datei of fs.readdirSync(path.join(WURZEL, "functions/src")).filter((d) => d.endsWith(".js"))) {
    fs.copyFileSync(path.join(WURZEL, "functions/src", datei), path.join(nachbau, "functions/src", datei));
  }
});

afterAll(() => fs.rmSync(nachbau, { recursive: true, force: true }));

function waechterMit(zeilen) {
  fs.writeFileSync(path.join(nachbau, "functions/src/probe.js"), `"use strict";\n${zeilen}\n`);
  const lauf = spawnSync("python3", [path.join(nachbau, SKRIPT)], { encoding: "utf8" });
  return { code: lauf.status, ausgabe: lauf.stdout + lauf.stderr };
}

test("der heutige Stand besteht, und jede Ausnahme steht mit Grund in der Ausgabe", () => {
  const r = waechterMit("");
  expect(r.ausgabe).toContain("Keine doppelten Betriebswerte.");
  expect(r.code).toBe(0);
  expect(r.ausgabe).toMatch(/Ausnahme {2}notify\.js: setTimeout — \S+/);
});

test.each([
  ["const am Zeilenanfang", "const NEUE_GRENZE_MS = 45000;", "NEUE_GRENZE_MS"],
  ["let", "let NEUE_GRENZE_MS = 45000;", "NEUE_GRENZE_MS"],
  ["klein geschrieben", "const neueGrenzeMs = 45_000;", "neueGrenzeMs"],
  ["in einer Funktion", "function f() {\n  const GRENZE_MS = 45 * 1000;\n}", "GRENZE_MS"],
  ["Objektwert in einer Zeile", "const G = { neueGrenzeMs: 45000 };", "neueGrenzeMs"],
  ["Objektwert in eigener Zeile", "const G = {\n  a: true,\n  neueGrenzeMs: 45 * 1000,\n};", "neueGrenzeMs"],
  ["letzter Objektwert ohne Komma", "const G = {\n  neueGrenzeMs: 45000\n};", "neueGrenzeMs"],
  ["Zahl im setTimeout", "setTimeout(() => f(1, 2), 45000);", "setTimeout"],
])("%s: Fund", (_was, zeilen, name) => {
  const r = waechterMit(zeilen);
  expect(r.code).toBe(1);
  expect(r.ausgabe).toContain(`${name} — weder im Einstellungssatz noch als 'BLEIBT IM CODE' begruendet`);
});

test("ein Feld des Einstellungssatzes als Objektwert ist eine zweite Definition", () => {
  const r = waechterMit("const V = { stundenlimit: 1200 };");
  expect(r.code).toBe(1);
  expect(r.ausgabe).toContain("stundenlimit — steht als 'stundenlimit' im Einstellungssatz — zweite Definition");
});

test.each([
  ["begruendet darueber", "/* BLEIBT IM CODE — Probe. */\nlet neueGrenzeMs = 45000;"],
  [
    "begruendet ueber dem ganzen Objekt",
    `/* BLEIBT IM CODE — Probe.${"\n   Zeile".repeat(20)} */\nconst G = {\n  a: 1,\n  neueGrenzeMs: 45000,\n};`,
  ],
  ["kleine Zahl", "let zaehler = 0;\nconst g = { versuche: 3 };"],
  ["nur im Kommentar", "// let neueGrenzeMs = 45000;\n/* { neueGrenzeMs: 45000 } */"],
  ["Rechnung mit einem Satzwert", "const f = (w) => w.requestBudgetMs / 1000;"],
])("%s: kein Fund", (_was, zeilen) => {
  const r = waechterMit(zeilen);
  expect(r.ausgabe).toContain("Keine doppelten Betriebswerte.");
  expect(r.code).toBe(0);
});
