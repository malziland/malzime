"use strict";

/**
 * scripts/pruefe-erreichbarkeit.mjs (P5-K06, 21.12.2026): Der Nachtlauf fragt
 * die Website von aussen ab. Kein Netz: Antworten ueber FETCH_ATTRAPPE.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, execFile, execFileSync } = require("child_process");
const tls = require("tls");

const WURZEL = path.join(__dirname, "../../..");
const SKRIPT = path.join(WURZEL, "scripts/pruefe-erreichbarkeit.mjs");
const { SITE_URL } = require("../domains");
const SEITE = `${SITE_URL}/`;
// Dieselbe Adresse, die der Browser der Besucher nimmt (public/js/api-basis.js).
const STATS = `${
  fs.readFileSync(path.join(WURZEL, "public/js/api-basis.js"), "utf8").match(/"\/api\/stats": "([^"]+)"/)[1]
}/api/stats`;
const ECHTE_SEITE = fs.readFileSync(path.join(WURZEL, "public/index.html"), "utf8");

const GUT = { [SEITE]: { body: ECHTE_SEITE }, [STATS]: { body: { maintenance: { enabled: false } } } };
const inTagen = (tage) => new Date(Date.now() + tage * 86400000).toISOString();

let dir;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "erreichbarkeit-"));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function lauf(antworten = {}, ablauf = inTagen(60)) {
  const datei = path.join(dir, "netz.json");
  fs.writeFileSync(datei, JSON.stringify({ ...GUT, ...antworten }));
  const e = spawnSync("node", [SKRIPT], {
    encoding: "utf8",
    env: {
      ...process.env,
      FETCH_ATTRAPPE: datei,
      ERREICHBARKEIT_ZERTIFIKAT: ablauf,
      ERREICHBARKEIT_PAUSE_MS: "1",
    },
  });
  return { rc: e.status, aus: e.stdout + e.stderr, versuche: (e.stdout.match(/^Versuch /gm) || []).length };
}

test("alles in Ordnung: gruen beim ersten Versuch, ohne Warten", () => {
  const e = lauf();
  expect(e.aus).toContain("ERGEBNIS: Website erreichbar, Zertifikat gueltig, Wartungsmodus aus.");
  expect([e.rc, e.versuche]).toEqual([0, 1]);
});

test.each([
  ["Seite nicht erreichbar (DNS weg)", { [SEITE]: null }, "FEHLT  Startseite: Attrappe"],
  ["Seite antwortet mit 404", { [SEITE]: { status: 404, body: "" } }, "antwortet mit 404 statt 200"],
  ["Seite leitet um", { [SEITE]: { status: 302, body: ECHTE_SEITE } }, "antwortet mit 302 statt 200"],
  ["leere Seite mit 200", { [SEITE]: { body: "" } }, "nicht mit unserer Seite"],
  ["fremde Seite mit 200", { [SEITE]: { body: "<h1>Domain zu verkaufen</h1>" } }, "nicht mit unserer Seite"],
  ["Wartungsmodus an", { [STATS]: { body: { maintenance: { enabled: true } } } }, "FEHLT  Wartungsmodus: ist AN"],
  ["Wartungsmodus nicht ablesbar", { [STATS]: { body: {} } }, "nicht ablesbar"],
  ["Schnittstelle antwortet mit 503", { [STATS]: { status: 503, body: {} } }, "antwortet mit 503 statt 200"],
  ["Schnittstelle liefert kein JSON", { [STATS]: { body: "<html>" } }, "FEHLT  Wartungsmodus:"],
])("%s: rot nach genau drei Versuchen", (_was, antworten, text) => {
  const e = lauf(antworten);
  expect(e.aus).toContain(text);
  expect(e.aus).toContain(`::error::${SITE_URL} ist nach 3 Versuchen nicht in Ordnung`);
  expect([e.rc, e.versuche]).toEqual([1, 3]);
});

test("Zertifikat: knapp ueber 14 Tagen gruen, knapp darunter, abgelaufen und unlesbar rot", () => {
  expect(lauf({}, inTagen(14.01)).rc).toBe(0);
  expect(lauf({}, inTagen(13.99)).rc).toBe(1);
  expect(lauf({}, inTagen(-1)).aus).toContain("FEHLT  Zertifikat: gilt noch -1.0 Tage");
  expect(lauf({}, "unsinn").aus).toContain("Ablaufdatum nicht lesbar");
  expect(lauf({}, "fehler").rc).toBe(1);
});

test("Aussetzer beim ersten und zweiten Versuch, dritter gut: gruen", () => {
  const e = lauf({ [SEITE]: [null, { status: 503, body: "" }, GUT[SEITE]] });
  expect([e.rc, e.versuche]).toEqual([0, 3]);
});

test("im Betrieb liegen acht Minuten zwischen den Versuchen — eine Auslieferung passt dazwischen", () => {
  const quelle = fs.readFileSync(SKRIPT, "utf8");
  expect(quelle).toMatch(/ERREICHBARKEIT_PAUSE_MS \|\| 8 \* 60_000/);
  expect(quelle).not.toMatch(/method:|Authorization|secrets/i);
});

describe("Nachtlauf", () => {
  const wf = fs.readFileSync(path.join(WURZEL, ".github/workflows/sicherheit-nachts.yml"), "utf8");
  const [kopf, rumpf] = wf.split("\njobs:\n");
  // Je Job ein Block: von "  name:" bis zum naechsten Namen mit zwei Leerzeichen Einzug.
  const bloecke = Object.fromEntries(
    rumpf.split(/^ {2}(?=[a-z][a-z-]*:$)/m).flatMap((b) => (/^[a-z]/.test(b) ? [[b.split(":")[0], b]] : []))
  );
  const pruefjobs = Object.keys(bloecke).filter((j) => j !== "alarm");

  test("ruft die Pruefung in einem eigenen Job auf", () => {
    expect(pruefjobs).toHaveLength(4);
    expect(bloecke.erreichbarkeit.match(/run: .*/g)).toEqual(["run: node scripts/pruefe-erreichbarkeit.mjs"]);
  });

  test("der Alarm wartet auf jeden Pruefjob, wertet jeden aus und nennt jeden", () => {
    const { alarm } = bloecke;
    expect(
      alarm
        .match(/needs: \[(.*)\]/)[1]
        .split(", ")
        .sort()
    ).toEqual([...pruefjobs].sort());
    const bedingung = alarm.slice(alarm.indexOf("if: >-"), alarm.indexOf("runs-on:"));
    for (const job of pruefjobs) {
      expect(bedingung).toContain(`needs.${job}.result != 'success'`);
      const name = alarm.match(new RegExp(`([A-Z_]+): \\$\\{\\{ needs\\.${job}\\.result \\}\\}`))[1];
      expect(alarm).toContain(`[ "$${name}" != "success" ]`);
      expect(alarm).toMatch(new RegExp(`TEXT=.*\\$${name}[,.]`));
    }
  });

  test("eine Aenderung am Skript loest auf Zweigen einen Probelauf aus", () => {
    expect(kopf).toContain("      - scripts/pruefe-erreichbarkeit.mjs\n");
  });
});

describe("Zertifikat, echte Verbindung zu einem Server auf diesem Rechner", () => {
  const datei = (name) => path.join(dir, name);
  let server;
  beforeAll(async () => {
    fs.writeFileSync(
      datei("ssl.cnf"),
      "[req]\ndistinguished_name=d\nx509_extensions=e\nprompt=no\n[d]\nCN=localhost\n[e]\nsubjectAltName=DNS:localhost\n"
    );
    const schluessel = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "30", "-config", datei("ssl.cnf")];
    execFileSync("openssl", [...schluessel, "-keyout", datei("k.pem"), "-out", datei("c.pem")], { stdio: "ignore" });
    server = tls.createServer({ key: fs.readFileSync(datei("k.pem")), cert: fs.readFileSync(datei("c.pem")) });
    server.on("tlsClientError", () => {});
    await new Promise((bereit) => server.listen(0, "127.0.0.1", bereit));
  });
  afterAll(() => server.close());

  const frage = (umgebung) =>
    new Promise((fertig) => {
      const code = `import { zertifikatAblauf, zertifikatFehler } from ${JSON.stringify(SKRIPT)};
        console.log(zertifikatFehler({ code: "CERT_HAS_EXPIRED" }).message);
        await zertifikatAblauf("localhost", ${server.address().port}).then(
          (d) => console.log("TAGE", Math.round((d - Date.now()) / 86400000)), (e) => console.log("FEHLER", e.code));`;
      const env = { ...process.env, ERREICHBARKEIT_ZERTIFIKAT: "", ...umgebung };
      execFile("node", ["--input-type=module", "-e", code], { env }, (_err, aus) => fertig(aus));
    });

  test("ein vertrauenswuerdiges liefert sein Datum, ein fremdes bricht ab", async () => {
    expect(await frage({ NODE_EXTRA_CA_CERTS: datei("c.pem") })).toContain("TAGE 30");
    expect(await frage({})).toContain("FEHLER DEPTH_ZERO_SELF_SIGNED_CERT");
  });

  test("ein abgelaufenes wird beim Namen genannt", async () => {
    expect(await frage({})).toContain("Zertifikat ist abgelaufen");
  });
});
