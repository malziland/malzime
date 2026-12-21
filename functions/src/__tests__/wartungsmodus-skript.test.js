"use strict";

/* scripts/wartungsmodus.sh (P5-K13) und die Notfall-Anleitungen (P5-K07,
   P5-K11). Das Skript laeuft gegen untergeschobene Befehle: `gcloud`, `curl`
   und `sleep` kommen aus einem Ordner, der als EINZIGER vor den Systemordnern
   im Suchpfad steht, dazu eine Adresse, die es nie gibt. Kein Netz. */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const WURZEL = path.join(__dirname, "../../..");
const SKRIPT = path.join(WURZEL, "scripts/wartungsmodus.sh");

let ordner;
beforeEach(() => {
  ordner = fs.mkdtempSync(path.join(os.tmpdir(), "wartungsmodus-"));
});
afterEach(() => fs.rmSync(ordner, { recursive: true, force: true }));

/* `curl` zaehlt seine Aufrufe, legt den Rumpf ab und spielt je Aufruf eine
   Antwort ("AUS" = Netz weg). */
function lauf(argumente, antworten, { secret = "geheim" } = {}) {
  const befehl = (name, inhalt) =>
    fs.writeFileSync(path.join(ordner, name), `#!/bin/bash\n${inhalt}\n`, { mode: 0o755 });
  befehl("gcloud", secret ? `echo ${secret}` : "exit 1");
  befehl("sleep", "exit 0");
  antworten.forEach((a, i) => fs.writeFileSync(path.join(ordner, `antwort-${i + 1}`), a));
  befehl(
    "curl",
    `n=$(( $(cat "${ordner}/n" 2>/dev/null || echo 0) + 1 )); echo $n > "${ordner}/n"
while [ $# -gt 0 ]; do [ "$1" = "-d" ] && printf '%s' "$2" > "${ordner}/rumpf"; shift; done
a="$(cat "${ordner}/antwort-$n" 2>/dev/null || echo AUS)"
[ "$a" = AUS ] && exit 7
printf '%s' "$a"`
  );
  const r = spawnSync("bash", [SKRIPT, ...argumente], {
    encoding: "utf8",
    timeout: 20000,
    env: { PATH: `${ordner}:/usr/bin:/bin`, HOME: ordner, MALZIME_BASIS: "https://wartung.invalid" },
  });
  const rumpf = path.join(ordner, "rumpf");
  return {
    status: r.status,
    text: r.stdout + r.stderr,
    rumpf: fs.existsSync(rumpf) ? fs.readFileSync(rumpf, "utf8") : null,
  };
}
const AN = '{"maintenance":{"enabled":true}}';
const AUS = '{"maintenance":{"enabled":false}}';

test("Netzaussetzer beim Schalten und beim Nachmessen: neuer Versuch, dann BESTAETIGT", () => {
  const r = lauf(["ein"], ["AUS", '{"ok":true}', "AUS", AUS, AN]);
  expect(r.text).toContain("BESTAETIGT: maintenance.enabled = true");
  expect(r.text).toContain("nicht lesbar");
  expect(r.status).toBe(0);
});

test("Anfuehrungszeichen, Rueckstrich und Umlaut im Text kommen unveraendert an", () => {
  const text = 'Wir sagen "gleich zurück" \\ bald';
  const r = lauf(["ein", text], ['{"ok":true}', AN]);
  expect(JSON.parse(r.rumpf)).toEqual({ enabled: true, message: text });
});

test("aus: schaltet mit leerem Text aus", () => {
  const r = lauf(["aus"], ['{"ok":true}', AUS]);
  expect(JSON.parse(r.rumpf)).toEqual({ enabled: false, message: "" });
  expect(r.status).toBe(0);
});

test("bleibt alles tot: Abbruch mit Meldung statt stummem Ende, mit dem Weg ohne Datenbank", () => {
  const r = lauf(["ein"], []);
  expect(r.status).toBe(1);
  expect(r.text).toContain("ABBRUCH");
  expect(r.text).toContain("Warteschlange");
});

test("Zugang fehlt: Abbruch mit Meldung statt stummem Ende", () => {
  const r = lauf(["ein"], [], { secret: "" });
  expect(r.status).toBe(2);
  expect(r.text).toContain("ADMIN_SECRET_EU nicht lesbar");
});

test("Kostenbremse weg: Die Anleitung haelt zuerst die Warteschlange an (P5-K07)", () => {
  const doku = fs.readFileSync(path.join(WURZEL, "docs/RUNBOOK.md"), "utf8");
  const abschnitt = doku.split("### »Zähler UND Netz fehlgeschlagen«")[1].split("\n### ")[0];
  const pause = abschnitt.indexOf("gcloud tasks queues pause analyze-queue");
  expect(pause).toBeGreaterThan(-1);
  expect(pause).toBeLessThan(abschnitt.indexOf("Hebel 1"));
  const hebel1 = doku.split("### 1. Wartungsmodus")[1].split("\n### ")[0];
  expect(hebel1).toContain("gcloud tasks queues pause analyze-queue");
});

test("kein Rat mehr, den unveraenderten Wert neu zu speichern (P5-K11)", () => {
  const skript = fs.readFileSync(path.join(WURZEL, "scripts/warteschlange-pruefen.sh"), "utf8");
  expect(skript).not.toContain("noch einmal speichern");
  expect(skript).toContain("--setzen");
});
