/* Die Typpruefung der Server-Seite (scripts/typpruefung.mjs server) prueft sich
   hier selbst: der echte Pruefer ueber einer Kopie von functions/src, in die
   der Test Fehler einbaut. Browser-Seite, Liste und Auswege:
   public/__tests__/typpruefung.test.js. */
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const WURZEL = path.join(__dirname, "..", "..", "..");
const SKRIPT = path.join(WURZEL, "scripts", "typpruefung.mjs");
const LANG = 60000;

let ordner;
beforeEach(() => {
  ordner = fs.mkdtempSync(path.join(os.tmpdir(), "typpruefung-"));
  for (const teil of ["functions/src", "functions/scripts/typen", "scripts/typen"]) {
    fs.cpSync(path.join(WURZEL, teil), path.join(ordner, teil), {
      recursive: true,
      filter: (quelle) => path.basename(quelle) !== "__tests__",
    });
  }
  fs.symlinkSync(path.join(WURZEL, "functions", "node_modules"), path.join(ordner, "functions", "node_modules"));
});
afterEach(() => fs.rmSync(ordner, { recursive: true, force: true }));

function laufe() {
  const l = spawnSync(process.execPath, [SKRIPT, "server", "--wurzel", ordner], { encoding: "utf8" });
  return { code: l.status, text: l.stdout + l.stderr };
}
const inKopie = (...pfad) => path.join(ordner, "functions", "src", ...pfad);

test(
  "Kontrolle: die unveraenderte Kopie ist in Ordnung",
  () => {
    const r = laufe();
    expect(r.text).toMatch(/Typpruefung server: \d\d+ Dateien geprueft, 0 Fund/);
    expect(r.code).toBe(0);
  },
  LANG
);

test(
  "meldet Typfehler in neuen Dateien und in den gemeinsamen Formen",
  () => {
    fs.writeFileSync(inKopie("neu.js"), '"use strict";\nmodule.exports = { laenge: Math.abs("drei") };\n');
    fs.writeFileSync(
      inKopie("locales", "neu.js"),
      "/** @param {Auftrag} job */\nmodule.exports = (job) => job.gibtEsNicht;\n"
    );
    const r = laufe();
    expect(r.text).toMatch(/functions\/src\/neu\.js:2 {2}TS2345/);
    expect(r.text).toMatch(/functions\/src\/locales\/neu\.js:2 {2}TS2339/);
    expect(r.code).toBe(1);
  },
  LANG
);

test(
  "meldet einen Tippfehler in der Typdatei selbst, statt die Form still fallen zu lassen",
  () => {
    const datei = path.join(ordner, "functions", "scripts", "typen", "server.d.ts");
    const vorher = fs.readFileSync(datei, "utf8");
    fs.writeFileSync(datei, vorher.replace("result: Ergebnis | null", "result: Ergbnis | null"));
    expect(fs.readFileSync(datei, "utf8")).not.toBe(vorher);
    const r = laufe();
    expect(r.text).toMatch(/server\.d\.ts:\d+ {2}TS2\d+/);
    expect(r.code).toBe(1);
  },
  LANG
);

test(
  "ist nicht gruen, wenn der Pruefer fehlt",
  () => {
    fs.rmSync(path.join(ordner, "functions", "node_modules"));
    const r = laufe();
    expect(r.text).toMatch(/NICHT MESSBAR: functions\/node_modules\/typescript fehlt/);
    expect(r.code).toBe(2);
  },
  LANG
);
