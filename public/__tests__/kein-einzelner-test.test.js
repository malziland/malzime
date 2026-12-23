/* Ein beim Fehlersuchen vergessenes `test.only` schaltet die uebrigen Tests ab,
   und der Lauf bleibt gruen (Schluss-Audit 22.12.2026, S5-K01). Dasselbe tun
   `fit`, `fdescribe`; `xit`, `xtest`, `xdescribe`, `.fixme` und `.failing`
   nehmen einen Test heraus. Keines davon darf in einer Testdatei stehen. `.skip`
   prueft scripts/pruefungen/checks/test-blind.py. */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const WURZEL = join(import.meta.dirname, "..", "..");
const ORDNER = ["e2e", "functions/src/__tests__", "public/__tests__"];
const VERBOTEN =
  /\b(?:test|it|describe)(?:\s*\.\s*\w+)*\s*(?:\.\s*(?:only|fixme|failing|fails|todo)\b|\[\s*["'`](?:only|skip|fixme|failing|fails|todo)["'`]\s*\])|(?<![\w.$])(?:fit|fdescribe|xit|xtest|xdescribe)(?:\(|\.\w|\[)/;

const verstoesse = (text) =>
  text
    .split("\n")
    .map((zeile, i) => [i + 1, zeile.trim()])
    .filter(([, zeile]) => VERBOTEN.test(zeile));

describe("kein Test schaltet andere ab", () => {
  const dateien = ORDNER.flatMap((ordner) =>
    readdirSync(join(WURZEL, ordner), { recursive: true })
      .filter((name) => /\.js$/.test(name))
      .map((name) => join(ordner, String(name)))
  ).filter((name) => !name.endsWith("kein-einzelner-test.test.js"));

  it("liest alle drei Ordner", () => {
    for (const ordner of ORDNER) expect(dateien.filter((d) => d.startsWith(ordner)).length).toBeGreaterThan(15);
  });

  it("in keiner Testdatei", () => {
    const funde = dateien.flatMap((d) =>
      verstoesse(readFileSync(join(WURZEL, d), "utf8")).map(([nr, zeile]) => `${d}:${nr} ${zeile}`)
    );
    expect(funde).toEqual([]);
  });

  /* In zwei Stuecken, sonst haelt test-blind.py die Proben fuer uebersprungene Tests. */
  it.each([
    ["test", '.only("a", () => {})'],
    ["describe", '.only("a", () => {})'],
    ["test", '.describe.only("a", () => {})'],
    ["it", '.concurrent.only("a", () => {})'],
    ["test", '["only"]("a", () => {})'],
    ["fit", '("a", () => {})'],
    ["fdescribe", '("a", () => {})'],
    ["xtest", '("a", () => {})'],
    ["x", 'describe("a", () => {})'],
    ["x", 'it.each([1])("a", () => {})'],
    ["test", '.fixme("a", () => {})'],
    ["test", '.failing("a", () => {})'],
  ])("erkennt %s%s", (wort, rest) => expect(verstoesse(wort + rest)).toHaveLength(1));

  it.each([
    'test("only", () => {})',
    "test.each([1])",
    "seite.fit(1)",
    "const only = 1;",
    'expect(modell.fit("x"))',
    '"Du bist fit."',
  ])("laesst durch: %s", (zeile) => expect(verstoesse(zeile)).toEqual([]));
});

it("Playwright bricht bei `.only` selbst ab", () => {
  expect(readFileSync(join(WURZEL, "playwright.config.js"), "utf8")).toMatch(/^ {2}forbidOnly: true,$/m);
});
