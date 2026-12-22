/**
 * Die zwei lokalen Server (scripts/vorschau.mjs, scripts/e2e-server.mjs) geben
 * nur Dateien aus public/ heraus und nur an diesen Rechner (K-K01, 21.12.2026).
 */
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const WURZEL = path.resolve(__dirname, "../../..");

function freierPort() {
  return new Promise((fertig, scheitern) => {
    const s = net.createServer();
    s.once("error", scheitern);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => fertig(port));
    });
  });
}

/* Roh ueber http.request: fetch() raeumt "../" schon vor dem Senden weg. */
function hole(port, pfad, host = "127.0.0.1") {
  return new Promise((fertig, scheitern) => {
    const anfrage = http.request({ host, port, path: pfad, timeout: 3000 }, (antwort) => {
      let text = "";
      antwort.on("data", (t) => (text += t));
      antwort.on("end", () => fertig({ status: antwort.statusCode, text }));
    });
    anfrage.on("timeout", () => anfrage.destroy(new Error("ZEITGRENZE")));
    anfrage.on("error", scheitern);
    anfrage.end();
  });
}

const fremdeAdressen = () =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => !a.internal && a.family === "IPv4")
    .map((a) => a.address);

describe.each(["vorschau.mjs", "e2e-server.mjs"])("scripts/%s", (skript) => {
  let prozess;
  let port;

  beforeAll(async () => {
    port = await freierPort();
    prozess = spawn(process.execPath, [path.join(WURZEL, "scripts", skript), String(port)], {
      cwd: WURZEL,
      stdio: "ignore",
    });
    const ende = Date.now() + 10000;
    for (;;) {
      try {
        await hole(port, "/");
        return;
      } catch (fehler) {
        if (Date.now() > ende) throw fehler;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  }, 15000);

  afterAll(() => prozess.kill());

  test("liefert die Startseite", async () => {
    const antwort = await hole(port, "/");
    expect(antwort.status).toBe(200);
    expect(antwort.text).toContain("<title>malziME");
  });

  test.each([
    ["verschluesselt", "/..%2fpackage.json"],
    ["im Klartext", "/../package.json"],
    ["ueber einen Unterordner", "/js/..%2f..%2ffunctions%2fpackage.json"],
    ["ueber einen Nachbarordner mit gleichem Anfang", "/..%2fpublic-daneben"],
  ])("gibt nichts ausserhalb von public/ heraus: %s", async (_art, pfad) => {
    const antwort = await hole(port, pfad);
    expect(antwort.status).toBe(404);
    expect(antwort.text).not.toContain('"scripts"');
  });

  test("uebersteht eine kaputte Adresse", async () => {
    expect((await hole(port, "/%E0%A4%A")).status).toBe(404);
    expect((await hole(port, "/%00")).status).toBe(404);
    expect((await hole(port, "/")).status).toBe(200);
  });

  test("ist aus dem Netz nicht erreichbar", async () => {
    for (const adresse of fremdeAdressen()) {
      await expect(hole(port, "/", adresse)).rejects.toThrow(/ECONNREFUSED/);
    }
  });
});

/* Ohne Netzwerkkarte hat der Lauf oben nichts zu messen — deshalb zusaetzlich
   am Quelltext: Gelauscht wird nur ueber den gemeinsamen Baustein. */
test("beide Server lauschen ueber lokal-lauschen.mjs", () => {
  for (const skript of ["vorschau.mjs", "e2e-server.mjs"]) {
    const text = fs.readFileSync(path.join(WURZEL, "scripts", skript), "utf8");
    expect(text).toMatch(/^(await )?lokalLauschen\(/m);
    expect(text).not.toMatch(/\.listen\(/);
  }
});

test("public-verzeichnis.mjs: neue Dateien kommen dazu, geloeschte fallen weg", () => {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "public-"));
  const code = `import { verzeichnis } from ${JSON.stringify(path.join(WURZEL, "scripts", "public-verzeichnis.mjs"))};
    import fs from "node:fs";
    const ordner = ${JSON.stringify(ordner)};
    const datei = ordner + "/a.txt";
    const suche = verzeichnis(ordner);
    const da = () => console.log(suche("/a.txt") === datei ? "da" : suche("/a.txt"));
    da(); fs.writeFileSync(datei, "x"); da(); fs.unlinkSync(datei); da();`;
  const lauf = spawnSync("node", ["--input-type=module", "-e", code], { encoding: "utf8" });
  fs.rmSync(ordner, { recursive: true });
  expect(lauf.stdout.trim().split("\n")).toEqual(["null", "da", "null"]);
});
