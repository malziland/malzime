"use strict";

/**
 * verify-infrastructure.sh: der Diagnose-Speicher (P6-K08) und alle Zeitplaene
 * (P5-K03), 21.12.2026. Vorher war am Diagnose-Speicher nur der Filter geprueft
 * und von den Zeitplaenen nur der des Aufraeumdienstes.
 *
 * Kein echtes gcloud: Attrappen im PATH.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const WURZEL = path.join(__dirname, "../../..");
const SKRIPT = path.join(WURZEL, "scripts/verify-infrastructure.sh");
const FARBCODES = /\x1b\[[0-9;]*m/g; // eslint-disable-line no-control-regex
const ZIEL = "logging.googleapis.com/projects/malzime/locations/europe-west1/buckets/client-diagnostics";
let dir;

/* gcloud-Attrappe: Antwortet nur auf die Aufrufe dieser Pruefung, wie Google es
   taete; alles andere scheitert. So ist auch der echte Aufruf gemessen, nicht
   nur der Einspeisepunkt. */
const GCLOUD = `#!/bin/sh
case "$*" in
  "logging sinks describe client-diagnostics-sink --project=malzime --format=value(destination)") echo "${ZIEL}" ;;
  "logging buckets describe client-diagnostics --location=europe-west1 --project=malzime --format=value(retentionDays)") echo 30 ;;
  "scheduler jobs describe firebase-schedule-reapJobs-europe-west1 --location=europe-west1 --project=malzime --format=value(state)") echo ENABLED ;;
  "scheduler jobs describe firebase-schedule-laufzeitWache-europe-west1 --location=europe-west1 --project=malzime --format=value(state)") echo PAUSED ;;
  *) exit 1 ;;
esac
`;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "verify-diagnose-"));
  for (const w of ["gcloud", "gsutil", "curl", "gh"]) {
    fs.writeFileSync(path.join(dir, w), w === "gcloud" ? GCLOUD : "#!/bin/sh\nexit 1\n");
    fs.chmodSync(path.join(dir, w), 0o755);
  }
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function zeilen(muster, einspeisung, zusatz = {}) {
  const umgebung = { ...process.env, ...zusatz, PATH: `${dir}:${process.env.PATH}` };
  for (const [name, inhalt] of Object.entries(einspeisung)) {
    umgebung[name] = path.join(dir, name);
    fs.writeFileSync(umgebung[name], inhalt);
  }
  const lauf = spawnSync("bash", [SKRIPT], { encoding: "utf8", env: umgebung });
  return `${lauf.stdout}${lauf.stderr}`
    .replace(FARBCODES, "")
    .split("\n")
    .filter((z) => muster.test(z))
    .map((z) => z.trim());
}

describe("Diagnose-Speicher client-diagnostics (P6-K08)", () => {
  const diagnose = (tage, ziel = ZIEL) =>
    zeilen(/client-diagnostics \(|Sink .*: Ziel/, { INFRA_PROBE_DIAGNOSE: `ziel=${ziel}\ntage=${tage}\n` });

  test("30 Tage und das richtige Ziel: beides gruen", () => {
    expect(diagnose(30)).toEqual([
      `✓ Diagnose-Sink »client-diagnostics-sink«: Ziel: ${ZIEL}`,
      "✓ client-diagnostics (europe-west1): Aufbewahrung in Tagen (Datenschutz-Zusage): 30",
    ]);
  });

  test.each([
    ["31 Tage", 31, "SOLL »30«, IST »31«"],
    ["nicht messbar", "", "SOLL »30«, IST »<leer>«"],
  ])("Dauer %s: rot", (_was, tage, text) => {
    expect(diagnose(tage)[1]).toMatch(/^✗/);
    expect(diagnose(tage)[1]).toContain(text);
  });

  test.each([
    ["ein Speicher ausserhalb der EU", ZIEL.replace("europe-west1", "global")],
    ["nicht messbar", ""],
  ])("Ziel der Weiche: %s ist rot", (_was, ziel) => {
    expect(diagnose(30, ziel)[0]).toMatch(/^✗ Diagnose-Sink »client-diagnostics-sink«: Ziel: SOLL/);
  });

  test("Sollwert = Datenschutzerklaerung, deutsch und englisch, fuer alle drei Eintraege", () => {
    const soll = fs.readFileSync(SKRIPT, "utf8").match(/^DIAGNOSE_AUFBEWAHRUNG_TAGE=(\d+)$/m)[1];
    for (const [datei, titel] of [
      [
        "datenschutz.html",
        ["Kinderschutz-Auswertung", "Meldungen deines Browsers", "Deine Bewertung im Realitäts-Check"],
      ],
      ["en/privacy.html", ["Child-protection check", "Reports from your browser", "Your rating in the reality check"]],
    ]) {
      const text = fs.readFileSync(path.join(WURZEL, "public", datei), "utf8").replace(/&nbsp;/g, " ");
      for (const t of titel) {
        const block = text.split(`<h3>${t} <span class="dauer-plakette">`)[1];
        expect(block).toBeDefined();
        expect(block).toMatch(new RegExp(`^${soll} (Tage|days)</span>`));
        expect(block.split("</div>")[0]).toMatch(
          new RegExp(`<strong>(Wie lange|How long):</strong> ${soll} (Tage|days)\\.`)
        );
      }
    }
  });
});

describe("jeder Zeitplan aus index.js (P5-K03)", () => {
  const plaene = (inhalt) => zeilen(/Zeitpl/, { INFRA_PROBE_SCHEDULER: inhalt }).filter((z) => /^[✓✗]/.test(z));
  const ALLE = ["reapJobs", "erinnerung", "laufzeitWache"];

  test("alle an: drei gruene Zeilen", () => {
    expect(plaene(ALLE.map((n) => `${n}=ENABLED\n`).join(""))).toEqual(
      ALLE.map((n) => `✓ Zeitplan »firebase-schedule-${n}-europe-west1«: ENABLED`)
    );
  });

  test.each(ALLE)("%s pausiert oder verschwunden: rot, die anderen bleiben gruen", (name) => {
    const rest = ALLE.filter((n) => n !== name).map((n) => `${n}=ENABLED\n`);
    const pausiert = plaene([...rest, `${name}=PAUSED\n`].join(""));
    expect(pausiert.filter((z) => z.startsWith("✗"))).toEqual([
      `✗ Zeitplan »${name}« ist »PAUSED«, SOLL ENABLED — ${name} laeuft nicht`,
    ]);
    expect(plaene(rest.join("")).filter((z) => z.startsWith("✗"))).toEqual([
      `✗ Zeitplan »${name}« NICHT ermittelbar — ungeprueft gilt als nicht bestanden`,
    ]);
  });
});

test("ein als neu genannter Zeitplan haelt seine erste Auslieferung nicht auf, ein anderer schon", () => {
  const z = (neu) =>
    zeilen(/Zeitplan »/, { INFRA_PROBE_SCHEDULER: "reapJobs=ENABLED\n" }, { INFRA_NEUE_ZEITPLAENE: neu }).filter((x) =>
      x.startsWith("✗")
    );
  expect(z("erinnerung")).toEqual([
    "✗ Zeitplan »laufzeitWache« NICHT ermittelbar — ungeprueft gilt als nicht bestanden",
  ]);
  expect(z("")).toHaveLength(2);
});

test("ohne Einspeisung wird gcloud mit den richtigen Namen gefragt", () => {
  const z = zeilen(/Zeitplan »|client-diagnostics \(|Sink .*: Ziel/, { INFRA_PROBE_NTFY: "x" });
  expect(z).toEqual([
    `✓ Diagnose-Sink »client-diagnostics-sink«: Ziel: ${ZIEL}`,
    "✓ client-diagnostics (europe-west1): Aufbewahrung in Tagen (Datenschutz-Zusage): 30",
    "✓ Zeitplan »firebase-schedule-reapJobs-europe-west1«: ENABLED",
    "✗ Zeitplan »erinnerung« NICHT ermittelbar — ungeprueft gilt als nicht bestanden",
    "✗ Zeitplan »laufzeitWache« ist »PAUSED«, SOLL ENABLED — laufzeitWache laeuft nicht",
  ]);
});

/* Beifund 21.12.2026: Die bash 3.2 des Macs zaehlt unter einer UTF-8-Umgebung
   das erste Byte von « zum Variablennamen. Mit `set -u` brach das Skript dann an
   der Zeile ab, die eine abgeschaltete TTL melden sollte. */
describe("Variable direkt vor einem Sonderzeichen", () => {
  test("abgeschaltete TTL wird gemeldet, und die Pruefung laeuft danach weiter", () => {
    process.env.LC_ALL = "de_AT.UTF-8";
    try {
      const z = zeilen(/TTL auf jobs|Zeitplan »reapJobs|^ERGEBNIS/, { INFRA_PROBE_TTL: "CREATING" });
      expect(z[0]).toBe("✗ Firestore-TTL auf jobs/expiresAt ist »CREATING«, SOLL ACTIVE — das 24-h-Netz fehlt");
      expect(z.at(-1)).toMatch(/^ERGEBNIS/);
    } finally {
      delete process.env.LC_ALL;
    }
  });

  test("kein Skript schreibt $NAME ohne Klammern vor ein Sonderzeichen", () => {
    const { stdout } = spawnSync("git", ["-C", WURZEL, "ls-files", "*.sh", "scripts/hooks"], { encoding: "utf8" });
    const skripte = stdout.split("\n").filter(Boolean);
    expect(skripte).toContain("scripts/verify-infrastructure.sh");
    const funde = skripte.flatMap(
      (datei) =>
        fs
          .readFileSync(path.join(WURZEL, datei), "utf8")
          .split("\n")
          .flatMap((z, i) => (/\$[A-Za-z_]\w*[^\x00-\x7f]/.test(z) ? [`${datei}:${i + 1}`] : [])) // eslint-disable-line no-control-regex
    );
    expect(funde).toEqual([]);
  });
});
