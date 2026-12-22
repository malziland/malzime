/* Keine neue Funktion mit mehr als 15 Wegen (Umbau-Plan, 21.12.2026).
   Wege = zyklomatische Komplexitaet, gemessen mit der ESLint-Regel `complexity`.
   NIST nennt 10 als Richtwert und bis 15 als vertretbar.

   Was beim Einfuehren darueber lag, stand in scripts/funktionen-ausnahmen.json;
   seit 22.12.2026 ist die Liste leer. Sie darf nur KUERZER und KLEINER werden: Der Test ist rot, wenn eine
   Funktion neu darueber liegt, wenn eine Ausnahme waechst — und auch, wenn eine
   kleiner geworden ist, ohne dass die Zahl nachgezogen wurde. Sonst liesse die
   alte Zahl den gewonnenen Abstand unbemerkt wieder zu.

   Neue Liste ausgeben (nur nach einem Umbau, nie um eine neue grosse Funktion
   durchzulassen):  FUNKTIONEN_ZEIGEN=1 npx vitest run public/__tests__/funktionen-hoechstens-15-wege.test.js */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import process from "node:process";
import { ESLint } from "eslint";

const WURZEL = join(import.meta.dirname, "..", "..");
const GRENZE = 15;
/* Wird jemand kleiner, sinkt diese Zahl mit; sie steigt nie. */
const HOECHSTENS_AUSNAHMEN = 0;
const AUSNAHMEN = JSON.parse(readFileSync(join(WURZEL, "scripts", "funktionen-ausnahmen.json"), "utf8"));

/** Die laengste Funktion der Programmdateien, gezaehlt wie in der Stil-Pruefung. */
async function laengsteFunktion(muster, sourceType) {
  const regel = ["error", { max: 1, skipBlankLines: false, skipComments: false }];
  const eslint = new ESLint({
    cwd: WURZEL,
    overrideConfigFile: true,
    allowInlineConfig: false,
    overrideConfig: [
      { ignores: ["**/__tests__/**", "public/lib/**"] },
      {
        files: ["**/*.{js,mjs,cjs}"],
        languageOptions: { ecmaVersion: 2024, sourceType },
        rules: { "max-lines-per-function": regel },
      },
    ],
  });
  const laengen = (await eslint.lintFiles(muster))
    .flatMap((datei) => datei.messages)
    .map((m) => Number(/too many lines \((\d+)\)/.exec(m.message)?.[1]));
  return Math.max(...laengen);
}

async function messe(muster, sourceType, text) {
  const eslint = new ESLint({
    cwd: WURZEL,
    overrideConfigFile: true,
    /* Ein `eslint-disable` in der Datei darf die Grenze nicht aushebeln. */
    allowInlineConfig: false,
    overrideConfig: [
      { ignores: ["**/__tests__/**", "public/lib/**"] },
      {
        files: ["**/*.{js,mjs,cjs}"],
        languageOptions: { ecmaVersion: 2024, sourceType },
        rules: { complexity: ["error", GRENZE] },
      },
    ],
  });
  const ergebnisse = text === undefined ? await eslint.lintFiles(muster) : await eslint.lintText(text);
  const funde = {};
  for (const datei of ergebnisse) {
    const pfad = relative(WURZEL, datei.filePath ?? "probe.js")
      .split(sep)
      .join("/");
    for (const meldung of datei.messages) {
      if (meldung.fatal) throw new Error(`${pfad}: ${meldung.message}`);
      if (meldung.ruleId !== "complexity") continue;
      const wege = Number(meldung.message.match(/complexity of (\d+)/)[1]);
      const name = meldung.message.match(/'([^']+)'/)?.[1] ?? "ohne-namen";
      const schluessel = `${pfad}#${name}`;
      /* Zwei gleichnamige in einer Datei: Es zaehlt die groessere, die Anzahl steht dabei. */
      const bisher = funde[schluessel];
      funde[schluessel] = { wege: Math.max(wege, bisher?.wege ?? 0), anzahl: (bisher?.anzahl ?? 0) + 1 };
    }
  }
  return { funde, dateien: ergebnisse.length };
}

/** Vergleicht Messung und Liste; leere Antwort = in Ordnung. */
function abweichungen(funde, liste) {
  const meldungen = [];
  for (const [name, { wege, anzahl }] of Object.entries(funde)) {
    const erlaubt = liste[name];
    if (erlaubt === undefined) meldungen.push(`${name}: ${wege} Wege, erlaubt sind ${GRENZE} — zerlegen`);
    else if (anzahl > 1) meldungen.push(`${name}: ${anzahl} Funktionen gleichen Namens ueber der Grenze`);
    else if (wege > erlaubt) meldungen.push(`${name}: ${wege} Wege, die Ausnahme erlaubt ${erlaubt}`);
    else if (wege < erlaubt) meldungen.push(`${name}: nur noch ${wege} Wege — Ausnahme von ${erlaubt} nachziehen`);
  }
  for (const name of Object.keys(liste)) {
    if (!funde[name]) meldungen.push(`${name}: nicht mehr ueber ${GRENZE} — Ausnahme streichen`);
  }
  return meldungen;
}

describe("Funktionen haben hoechstens 15 Wege", () => {
  let gemessen;
  beforeAll(async () => {
    const browser = await messe(["public/**/*.{js,mjs,cjs}"], "module");
    const server = await messe(["functions/src/**/*.{js,mjs,cjs}"], "commonjs");
    gemessen = { funde: { ...browser.funde, ...server.funde }, dateien: browser.dateien + server.dateien };
    if (process.env.FUNKTIONEN_ZEIGEN) {
      const liste = Object.fromEntries(
        Object.entries(gemessen.funde)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, { wege }]) => [name, wege])
      );
      console.log(JSON.stringify(liste, null, 2));
    }
  }, 60000);

  it("misst alle Programmdateien, nicht nichts", () => {
    expect(gemessen.dateien).toBeGreaterThan(100);
  });

  it("nichts Neues ueber der Grenze, keine Ausnahme gewachsen, keine veraltet", () => {
    expect(abweichungen(gemessen.funde, AUSNAHMEN)).toEqual([]);
  });

  it("die Liste der Ausnahmen wird nur kuerzer", () => {
    expect(Object.keys(AUSNAHMEN)).toHaveLength(HOECHSTENS_AUSNAHMEN);
  });

  /* Schluss-Audit 22.12.2026, S5-K02: Nach dem Umbau stand die Grenze des Servers
     96 Zeilen ueber der laengsten Funktion, und niemand merkte es. */
  it.each([
    ["eslint.config.mjs", "public/**/*.{js,mjs,cjs}", "module"],
    ["functions/eslint.config.js", "functions/src/**/*.{js,mjs,cjs}", "commonjs"],
  ])("die Laengengrenze in %s ist die laengste Funktion von heute", async (datei, muster, art) => {
    const grenze = /"max-lines-per-function": \["error", \{ max: (\d+)/.exec(readFileSync(join(WURZEL, datei), "utf8"));
    expect(Number(grenze?.[1])).toBe(await laengsteFunktion([muster], art));
  });

  it("erkennt eine Funktion mit 16 Wegen und laesst eine mit 15 durch", async () => {
    const mit = (n) => `export function probe(a) {\n${"if (a) a();\n".repeat(n - 1)}}\n`;
    expect(Object.values((await messe(null, "module", mit(16))).funde)).toEqual([{ wege: 16, anzahl: 1 }]);
    expect((await messe(null, "module", mit(15))).funde).toEqual({});
    expect(Object.keys((await messe(null, "module", `/* eslint-disable */\n${mit(16)}`)).funde)).toHaveLength(1);
  });

  it("meldet neu, gewachsen, geschrumpft, verschwunden und doppelt", () => {
    const f = (wege, anzahl = 1) => ({ wege, anzahl });
    expect(abweichungen({ a: f(20) }, { a: 20 })).toEqual([]);
    expect(abweichungen({ a: f(16) }, {})[0]).toMatch(/zerlegen/);
    expect(abweichungen({ a: f(21) }, { a: 20 })[0]).toMatch(/erlaubt 20/);
    expect(abweichungen({ a: f(19) }, { a: 20 })[0]).toMatch(/nachziehen/);
    expect(abweichungen({}, { a: 20 })[0]).toMatch(/streichen/);
    expect(abweichungen({ a: f(20, 2) }, { a: 20 })[0]).toMatch(/gleichen Namens/);
  });
});
