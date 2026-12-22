"use strict";

/**
 * live-smoke.sh, Probe 4a (Beifund zum Audit 21.12.2026): Die Probe „fremder
 * Ursprung bekommt keine Zustimmung“ zaehlte nur Zustimmungszeilen. Scheiterte
 * curl selbst, gab es keine Zeile, und die Probe war gruen, ohne etwas gemessen
 * zu haben. Ausgefuehrt wird nur dieser Abschnitt, mit einem curl-Ersatz.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const WURZEL = path.join(__dirname, "../../..");
const quelle = fs.readFileSync(path.join(WURZEL, "scripts/live-smoke.sh"), "utf8");
const abschnitt = quelle.slice(quelle.indexOf("# 4a) DIREKTWEG"), quelle.indexOf("# 5) OPS-2026-08-13-42"));

let dir;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-smoke-"));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Antwort je Ursprung: eigener, fremder. null = curl scheitert. */
function lauf(eigen, fremd) {
  const antwort = (text) => (text === null ? "exit 7" : `printf '%b' '${text}'`);
  fs.writeFileSync(
    path.join(dir, "curl"),
    `#!/bin/sh\ncase "$*" in *boese.example*) ${antwort(fremd)} ;; *) ${antwort(eigen)} ;; esac\n`
  );
  fs.chmodSync(path.join(dir, "curl"), 0o755);
  const e = spawnSync("bash", ["-c", `set -euo pipefail\nFEHLER=0\n${abschnitt}\necho "FEHLER=$FEHLER"`], {
    cwd: WURZEL,
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
  });
  return e.stdout + e.stderr;
}

const JA = "HTTP/2 204\\r\\naccess-control-allow-origin: https://malzi.me\\r\\n";
const NEIN = "HTTP/2 204\\r\\nvary: Origin\\r\\n";

test("der Abschnitt ist gefunden", () => {
  expect(abschnitt).toContain("boese.example");
});

test("eigener Ursprung zugelassen, fremder nicht: beides gruen", () => {
  const aus = lauf(JA, NEIN);
  expect(aus).toContain("fremder Ursprung bekommt keine Zustimmung");
  expect(aus).toContain("FEHLER=0");
});

test("fremder Ursprung bekommt Zustimmung: rot", () => {
  expect(lauf(JA, JA)).toMatch(/Server-CORS zu weit[\s\S]*FEHLER=1/);
});

test("curl scheitert an der Negativprobe: nicht messbar ist rot", () => {
  const aus = lauf(JA, null);
  expect(aus).toMatch(/Negativprobe: NICHT MESSBAR/);
  expect(aus).toContain("FEHLER=1");
});
