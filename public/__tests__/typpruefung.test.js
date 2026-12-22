/* Die Typpruefung (scripts/typpruefung.mjs) prueft sich hier selbst: Sie laeuft
   mit dem echten Pruefer ueber eine Kopie der Browser-Dateien, in die der Test
   Fehler einbaut. Die Server-Seite hat denselben Beweis in
   functions/src/__tests__/typpruefung-script.test.js — jeder Pipeline-Job
   installiert nur seinen Teil der Pakete. */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { auswege, auswegeInTypdatei } from "../../scripts/typpruefung.mjs";

const WURZEL = join(import.meta.dirname, "..", "..");
const SKRIPT = join(WURZEL, "scripts", "typpruefung.mjs");
const lies = (...pfad) => readFileSync(join(WURZEL, ...pfad), "utf8");

describe("Liste der ungeprueften Dateien", () => {
  it("ist leer und bleibt es: Wer hier etwas dazuschreibt, laesst eine Datei ungeprueft", () => {
    expect(JSON.parse(lies("scripts", "typen", "ungeprueft.json"))).toEqual([]);
  });
});

describe("Typpruefung mit dem echten Pruefer", () => {
  let ordner;
  beforeEach(() => {
    ordner = mkdtempSync(join(tmpdir(), "typpruefung-"));
    for (const teil of [
      "public/js",
      "public/app.js",
      "public/foto-helfer-sw.js",
      "public/lib/exifr",
      "scripts/typen",
    ]) {
      cpSync(join(WURZEL, teil), join(ordner, teil), { recursive: true });
    }
    symlinkSync(join(WURZEL, "node_modules"), join(ordner, "node_modules"));
  });
  afterEach(() => rmSync(ordner, { recursive: true, force: true }));

  const laufe = () => {
    const l = spawnSync(process.execPath, [SKRIPT, "browser", "--wurzel", ordner], { encoding: "utf8" });
    return { code: l.status, text: l.stdout + l.stderr };
  };
  const schreibe = (pfad, text) => writeFileSync(join(ordner, pfad), text);

  it("Kontrolle: Die unveraenderte Kopie ist in Ordnung", () => {
    const r = laufe();
    expect(r.text).toMatch(/Typpruefung browser: \d\d+ Dateien geprueft, 0 Fund/);
    expect(r.code).toBe(0);
  }, 60000);

  it("meldet einen Typfehler in einer neuen Datei, auch im Unterordner und in der Hilfsdatei", () => {
    mkdirSync(join(ordner, "public/js/neu"));
    schreibe("public/js/neu/datei.js", 'export const laenge = Math.abs("drei");\n');
    schreibe("public/foto-helfer-sw.js", `${lies("public", "foto-helfer-sw.js")}\nself.gibtEsNicht();\n`);
    const r = laufe();
    expect(r.text).toMatch(/public\/js\/neu\/datei\.js:1 {2}TS2345/);
    expect(r.text).toMatch(/public\/foto-helfer-sw\.js:\d+ {2}TS2339/);
    expect(r.code).toBe(1);
  }, 60000);

  it("meldet einen moeglichen Zugriff auf null und eine Angabe ohne Typ (strenge Pruefung)", () => {
    schreibe(
      "public/js/neu.js",
      'export const breite = document.getElementById("x").offsetWidth;\nexport function f(a) {\n  return a;\n}\n'
    );
    const r = laufe();
    expect(r.text).toMatch(/neu\.js:1 {2}TS2531/);
    expect(r.text).toMatch(/neu\.js:2 {2}TS7006/);
    expect(r.code).toBe(1);
  }, 60000);

  it("laesst sich in einer Datei nicht abschalten", () => {
    schreibe("public/js/neu.js", '// @ts-nocheck\nexport const laenge = Math.abs("drei");\n');
    const r = laufe();
    expect(r.text).toMatch(/neu\.js:1 {2}@ts-nocheck/);
    expect(r.code).toBe(1);
  }, 60000);

  it("verlangt, dass eine fehlerfreie Datei aus der Liste gestrichen wird", () => {
    schreibe("scripts/typen/ungeprueft.json", '["public/js/dom.js"]');
    const r = laufe();
    expect(r.text).toMatch(/public\/js\/dom\.js hat keinen Typfehler \(mehr\) — aus der Liste streichen/);
    expect(r.code).toBe(1);
  }, 60000);

  it("ist nicht gruen, wenn die Messung selbst scheitert", () => {
    schreibe("scripts/typen/tsconfig.json", '{ "include": ["../../public/js/dom.js"] }');
    const wenige = laufe();
    expect(wenige.text).toMatch(/NICHT MESSBAR/);
    expect(wenige.code).toBe(2);
    schreibe("scripts/typen/tsconfig.json", lies("scripts", "typen", "tsconfig.json"));
    for (const kaputt of ["", "[", "{}", "[1]"]) {
      schreibe("scripts/typen/ungeprueft.json", kaputt);
      const r = laufe();
      expect(r.text).toMatch(/NICHT MESSBAR: scripts\/typen\/ungeprueft\.json/);
      expect(r.code).toBe(2);
    }
    schreibe("scripts/typen/ungeprueft.json", "[]");
    rmSync(join(ordner, "node_modules"));
    const ohne = laufe();
    expect(ohne.text).toMatch(/NICHT MESSBAR: node_modules\/typescript fehlt/);
    expect(ohne.code).toBe(2);
  }, 60000);
});

describe("Auswege, die eine Stelle ungeprueft liessen", () => {
  it.each([
    ["// @ts-ignore\nf();", /@ts-ignore/],
    ["/* @ts-nocheck */", /@ts-nocheck/],
    ["/*\n * @ts-ignore\n */", /@ts-ignore/],
    ["// @ts-expect-error\nf();", /ohne Begruendung/],
    ["/** @type {any} */\nlet a;", /\{any\}/],
    ["/** @param {{ a: string, b: any[] }} p */", /prueft nichts/],
    ["/**\n * @returns {Promise<any>} */", /prueft nichts/],
    ["/** @param {*} p */", /\{\*\}/],
    ["/** @param {Function} p */", /\{Function\}/],
    /* Fremde Abnahme 22.12.2026: Diese Formen blieben still gruen. */
    ["/*\n   @ts-ignore\n*/", /@ts-ignore/],
    ["/*\n   @ts-expect-error\n*/", /ohne Begruendung/],
    ["// @TS-NOCHECK", /@TS-NOCHECK/],
    ["/** @param {...any} p */", /prueft nichts/],
    ["/** @param {...*} p */", /prueft nichts/],
    ["/** @param {*=} p */", /prueft nichts/],
    ["/** @param {!*} p */", /prueft nichts/],
    ["/** @param {function} p */", /prueft nichts/],
    ["/** @type any */", /prueft nichts/],
    ["/** @arg {any} p */", /prueft nichts/],
    ["/** @argument {any} p */", /prueft nichts/],
    ["/** @prop {any} p */", /prueft nichts/],
    ["/** @template [T=any] */", /prueft nichts/],
    ["/** @extends {Array<any>} */", /prueft nichts/],
  ])("%j", (text, erwartet) => {
    const funde = auswege(text);
    expect(funde).toHaveLength(1);
    expect(funde[0].text).toMatch(erwartet);
  });

  it.each([
    ["// @ts-expect-error Safari kennt die Angabe seit Version 14 anders\nf();"],
    ['/** @param {"any"|"none"} p any Function */'],
    ["/** @type {{ any: string, companyName: string }} */"],
    ["const s = '@type {any}';"],
    ["/** @param {function(string): void} p */"],
    ["/** @template [T=string] any */"],
    ["/**\n * @param {{\n *   a: string,\n *   b: number\n * }} p */"],
  ])("kein Fehlalarm: %j", (text) => {
    expect(auswege(text)).toEqual([]);
  });

  it("gilt auch fuer die Typdateien", () => {
    expect(auswegeInTypdatei("interface A {\n  b: any;\n  /** any */\n  c: string;\n}")).toEqual([
      { zeile: 2, text: '"b: any;" prueft nichts' },
    ]);
    expect(auswegeInTypdatei("interface A {\n  /** x */ b: any;\n}")).toHaveLength(1);
    expect(auswegeInTypdatei("// @ts-ignore\ninterface A {}")).toHaveLength(1);
    expect(auswegeInTypdatei("/* any\n   any */\ninterface A {} // any")).toEqual([]);
  });
});

/* Die Typen sagen: Diese Elemente gibt es. Sie versprechen damit etwas ueber
   das HTML, das der Pruefer nicht sehen kann. */
describe("Feste Elemente stehen im HTML", () => {
  it.each([
    ["dom.js", "index.html", 30],
    ["stats.js", "stats.html", 10],
    ["echtheit-pruefen.js", "datenschutz.html", 4],
  ])("%s: jedes gesuchte Element steht in %s", (skript, seite, mindestens) => {
    const html = lies("public", seite);
    const ids = [...lies("public", "js", skript).matchAll(/getElementById\("([^"]+)"\)/g)].map((t) => t[1]);
    expect(ids.length).toBeGreaterThanOrEqual(mindestens);
    expect(ids.filter((id) => !html.includes(`id="${id}"`))).toEqual([]);
  });
});
