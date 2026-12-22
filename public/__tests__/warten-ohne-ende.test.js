/* Audit 21.12.2026: Wartestellen, an denen die Seite ohne Aussage stehen blieb,
   und Meldungen eines schon ersetzten Fotos. Echte Seite, gestelltes Netz. */
import { describe, it, test, expect, vi, afterEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ladeSeite, foto, antwort, exifMitDurchgereichtenBytes, TEXTE } from "./ganze-seite.js";

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), "..");

vi.mock("../js/exif.js", (original) => exifMitDurchgereichtenBytes(original));

const FRIST = { timeout: 6000 };
const TEXT = TEXTE.en;
const wartefigur = (s) => s.$("scanAnim").classList.contains("active");
vi.setConfig({ testTimeout: 20000 });
let seite;
afterEach(() => {
  if (seite) seite.ende();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Ein ueberholtes Foto meldet sich nicht mehr (P1-K04)", () => {
  it("„zu gross“ des ersten Fotos erscheint nicht im Durchgang des zweiten", async () => {
    seite = await ladeSeite();
    let liefere;
    const gross = foto("gross");
    gross.arrayBuffer = () => new Promise((r) => (liefere = () => r(new ArrayBuffer(26 * 1024 * 1024))));
    seite.waehle(gross);
    await vi.waitFor(() => expect(liefere).toBeTypeOf("function"), FRIST);
    seite.waehle(foto("klein"));
    await vi.waitFor(() => expect(seite.uploads().length).toBe(1), FRIST);
    liefere();
    await new Promise((r) => setTimeout(r, 100));
    expect(seite.$("status").textContent).toBe("");
    expect(wartefigur(seite)).toBe(true);
    expect(seite.meldungen().filter((m) => m.includes("datei-zu-gross"))).toEqual([]);
  });
});

describe("Ein Beispielbild, das nicht ankommt (P1-K05)", () => {
  test.each([
    ["404", () => antwort(new Blob(["<html>404"], { type: "text/html" }), 404)],
    ["503 mit Bildtyp", () => antwort(new Blob(["x"], { type: "image/jpeg" }), 503)],
    ["Anmeldeseite eines WLANs", () => antwort(new Blob(["<html>Login"], { type: "text/html" }))],
  ])("%s: Verbindungsmeldung, kein Durchgang", async (_name, bild) => {
    seite = await ladeSeite((u) => (u.includes("/img/demo/") ? bild() : undefined));
    seite.beispielbild("selfie");
    await vi.waitFor(() => expect(seite.$("status").textContent).toContain(TEXT["error.networkError"]), FRIST);
    expect(seite.uploads()).toHaveLength(0);
    expect(seite.state.isAnalyzing).toBe(false);
    expect(wartefigur(seite)).toBe(false);
    expect(seite.state.lastFile).toBe(null);
  });
});

describe("Jede Wartestelle endet mit einer Aussage (P1-K03)", () => {
  const nie = () => new Promise(() => {});
  /* Bis hierher laeuft die echte Uhr, ab hier die gestellte. */
  const vorspulen = async (ms) => {
    await vi.advanceTimersByTimeAsync(ms);
  };
  const uhrStellen = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

  it("das Geraet liefert das Foto nie: nach zwei Minuten die Lesefehler-Meldung", async () => {
    seite = await ladeSeite();
    uhrStellen();
    const cloud = foto("cloud");
    cloud.arrayBuffer = nie;
    seite.waehle(cloud);
    await vorspulen(110000);
    expect(wartefigur(seite)).toBe(true); /* grosszuegig: ein langsames Foto bekommt seine Zeit */
    await vorspulen(15000);
    expect(seite.$("status").textContent).toContain(TEXT["error.readFailed"]);
    expect(wartefigur(seite)).toBe(false);
    expect(seite.state.isAnalyzing).toBe(false);
    expect(seite.state.uploadLaeuft).toBe(false);
    const meldung = seite.meldungen().map((m) => JSON.parse(m));
    expect(meldung.filter((m) => m.phase === "image-read").map((m) => m.errorDetail)).toEqual(["Zeitgrenze"]);
  });

  it("kommt das Foto nach der Frist doch noch, startet nichts mehr von selbst", async () => {
    seite = await ladeSeite();
    uhrStellen();
    let liefere;
    const spaet = foto("spaet");
    spaet.arrayBuffer = () => new Promise((r) => (liefere = () => r(new ArrayBuffer(3))));
    seite.waehle(spaet);
    await vorspulen(125000);
    liefere();
    await vorspulen(5000);
    expect(seite.uploads()).toHaveLength(0);
    expect(seite.$("status").textContent).toContain(TEXT["error.readFailed"]);
  });

  it("eine Ablehnung ohne Rumpf: bis dahin laeuft die Wartefigur, dann steht die Meldung", async () => {
    seite = await ladeSeite((u) => (u.includes("/api/enqueue") ? { ...antwort({}, 503), json: nie } : undefined));
    uhrStellen();
    seite.waehle(foto("x"));
    await vorspulen(5000);
    expect(seite.uploads()).toHaveLength(1);
    expect(wartefigur(seite)).toBe(true);
    await vorspulen(20000);
    expect(seite.$("status").textContent).toContain(TEXT["error.serverBusy"]);
    expect(wartefigur(seite)).toBe(false);
    expect(seite.state.isAnalyzing).toBe(false);
  });

  it("wird waehrend einer haengenden Ablehnung neu gewaehlt, gehoert der Bildschirm dem neuen Foto", async () => {
    let nr = 0;
    seite = await ladeSeite((u) =>
      u.includes("/api/enqueue") && ++nr === 1 ? { ...antwort({}, 503), json: nie } : undefined
    );
    uhrStellen();
    seite.waehle(foto("eins"));
    await vorspulen(3000);
    seite.waehle(foto("zwei"));
    await vorspulen(20000);
    expect(seite.uploads()).toHaveLength(2);
    expect(seite.$("status").textContent).toBe("");
    expect(wartefigur(seite)).toBe(true);
  });

  it("Beispielbild haengt: Wartefigur sofort beim Tippen, nach einer Minute die Verbindungsmeldung", async () => {
    seite = await ladeSeite((u) => (u.includes("/img/demo/") ? nie() : undefined));
    uhrStellen();
    seite.beispielbild("selfie");
    await vorspulen(10);
    expect(wartefigur(seite)).toBe(true);
    expect(seite.$("scanText").textContent).toBe(TEXT["scan.upload"]);
    await vorspulen(61000);
    expect(seite.$("status").textContent).toContain(TEXT["error.networkError"]);
    expect(wartefigur(seite)).toBe(false);
  });

  it("Beispielbild laedt neben einer laufenden Analyse: deren Anzeige bleibt unberuehrt", async () => {
    seite = await ladeSeite((u) => (u.includes("/img/demo/") ? nie() : undefined));
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(seite.$("scanText").textContent).not.toBe(TEXT["scan.upload"]), FRIST);
    const vorher = seite.$("scanText").textContent;
    seite.beispielbild("selfie");
    await new Promise((r) => setTimeout(r, 50));
    expect(seite.$("scanText").textContent).toBe(vorher);
    expect(wartefigur(seite)).toBe(true);
  });

  it("die Sprachdatei haengt: Die Seite startet trotzdem und nimmt das Foto an", async () => {
    uhrStellen();
    const laden = ladeSeite((u) => (u.includes("/locales/en") ? nie() : undefined));
    await vorspulen(31000);
    seite = await laden;
    seite.waehle(foto("x"));
    await vorspulen(5000);
    expect(seite.uploads()).toHaveLength(1);
  });

  it("Beispielbild scheitert neben einer laufenden Analyse: deren Wartefigur bleibt", async () => {
    seite = await ladeSeite((u) => (u.includes("/img/demo/") ? antwort(new Blob(["x"]), 404) : undefined));
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(seite.$("scanText").textContent).not.toBe(TEXT["scan.upload"]), FRIST);
    seite.beispielbild("selfie");
    await vi.waitFor(() => expect(seite.$("status").textContent).toContain(TEXT["error.networkError"]), FRIST);
    expect(wartefigur(seite)).toBe(true);
  });

  it("die Sprachdatei kommt erst nach der Frist: Die Texte ziehen nach, auch der Wartetext", async () => {
    uhrStellen();
    let liefere;
    const laden = ladeSeite((u) =>
      u.includes("/locales/en") ? new Promise((r) => (liefere = () => r(antwort(TEXT)))) : undefined
    );
    await vorspulen(16000);
    seite = await laden;
    expect(document.documentElement.lang).toBe("de"); /* bis dahin stehen die deutschen Texte im HTML */
    seite.beispielbild("selfie");
    await vorspulen(10);
    liefere();
    await vorspulen(10);
    expect(document.documentElement.lang).toBe("en");
    expect(seite.$("scanText").textContent).not.toMatch(/^[a-z]+\.[a-zA-Z]+$/);
    expect(document.querySelector('[data-i18n="hero.badge"]')?.textContent ?? TEXT["hero.badge"]).toBe(
      TEXT["hero.badge"]
    );
    await vorspulen(3000);
    expect(JSON.parse(seite.uploads()[0].optionen.body)).toMatchObject({ lang: "en" });
  });

  it("die zweite Sprachdatei haengt: Der Wechsel sagt, dass er nicht ging", async () => {
    seite = await ladeSeite((u) => (u.includes("/locales/de") ? nie() : undefined));
    uhrStellen();
    document.querySelector('.sprach-knopf[data-lang="de"]').click();
    await vorspulen(31000);
    expect(seite.$("status").textContent).toContain(TEXT["sprache.ladefehler"]);
    expect(document.documentElement.lang).toBe("en");
  });

  it("der HEIC-Dekoder laedt nie: ein Oeffnungsfehler mit Ort statt endlosem Warten", async () => {
    uhrStellen();
    const { heicZuCanvas, setDekoderLaderForTest } = await import("../js/heic.js");
    setDekoderLaderForTest(nie);
    const lauf = heicZuCanvas(new Uint8Array(3)).catch((e) => e);
    await vorspulen(125000);
    setDekoderLaderForTest(null);
    expect((await lauf).errorDetail).toBe("heic:laden:zeitgrenze");
  });
});

/* Zwei Unterseiten mit eigenem Abruf; ein haengendes Netz haelt sich an den Abbruch. */
describe("Unterseiten: Haengt das Netz, steht am Ende eine Meldung", () => {
  const seiteLaden = (datei) => {
    vi.resetModules();
    document.documentElement.innerHTML = readFileSync(join(PUBLIC, datei), "utf8");
    document.querySelectorAll("script").forEach((el) => el.remove());
    window.matchMedia = () => ({ matches: true, addEventListener() {} });
    vi.useFakeTimers();
  };
  const haengt = (o = {}) =>
    new Promise((_, nein) => o.signal?.addEventListener("abort", () => nein(new DOMException("x", "AbortError"))));
  afterEach(() => vi.useRealTimers());

  it.each([
    ["der Fingerabdruck selbst", () => undefined, /gescheitert/],
    [
      "eine einzelne Datei",
      (u) => (u === "/build-info.json" ? { dateien: { "app.js": "sha256:0" } } : undefined),
      /1 Datei/,
    ],
  ])("Echtheits-Pruefung: %s", async (_name, liefert, text) => {
    seiteLaden("datenschutz.html");
    vi.spyOn(globalThis, "fetch").mockImplementation((u, o) => {
      const rumpf = liefert(u);
      return rumpf ? Promise.resolve({ ok: true, json: async () => rumpf }) : haengt(o);
    });
    document.documentElement.lang = "de";
    await import("../js/echtheit-pruefen.js");
    document.getElementById("echtheitKnopf").click();
    await vi.advanceTimersByTimeAsync(59000);
    expect(document.getElementById("echtheitErgebnis").textContent).toBe("");
    await vi.advanceTimersByTimeAsync(2000);
    expect(document.getElementById("echtheitErgebnis").textContent).toMatch(text);
    expect(document.getElementById("echtheitKnopf").disabled).toBe(false);
  });
});

/* Der Fehler hinter P1-K03 war ein Netzaufruf ohne Zeitgrenze, auf den der
   Ablauf wartet. Ein neuer faellt hier auf: Er geht ueber fetchWithTimeout oder
   mitFrist (js/netz-hilfen.js) — oder steht mit Grund in dieser Liste. */
describe("Kein Netzaufruf ohne Zeitgrenze", () => {
  const OHNE_FRIST_ERLAUBT = {
    "app.js": 1 /* /api/stats: eigene Frist von 20 s, umfasst den Rumpf */,
    "js/auftrag-abmelden.js": 1 /* niemand wartet darauf */,
    "js/error-logger.js": 1 /* niemand wartet darauf */,
    "js/foto-helfer.js": 1 /* liegt innerhalb der Lese-Frist (exif.js, leseFoto) */,
    "js/echtheit-pruefen.js": 1 /* eigene Frist von 60 s, umfasst den Rumpf */,
    "js/geocoding.js": 1 /* eigene Frist von 15 s, umfasst den Rumpf */,
    "js/i18n.js": 1 /* mitFrist um jedes Warten; eine spaete Datei wird nachgereicht */,
    "js/heic.js": 1 /* mitFrist um das ganze Laden (heicZuCanvas) */,
    "js/demo.js": 1 /* mitFrist um holeBild */,
    "js/netz-hilfen.js": 1 /* fetchWithTimeout selbst */,
    "js/telemetry-logger.js": 2 /* niemand wartet darauf */,
    "js/ui.js": 1 /* Nebenabfrage je 30 s, niemand wartet darauf */,
  };
  const ohneFrist = (quelle) =>
    quelle
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/mitFrist\(\s*fetch\(/g, "")
      .match(/(?<![\w.])fetch\(/g)?.length || 0;

  it("nur die begruendeten Stellen rufen fetch ohne Frist auf", () => {
    const dateien = ["app.js", ...readdirSync(join(PUBLIC, "js")).map((d) => `js/${d}`)].filter((d) =>
      d.endsWith(".js")
    );
    expect(dateien.length).toBeGreaterThan(30);
    const gefunden = Object.fromEntries(
      dateien.map((d) => [d, ohneFrist(readFileSync(join(PUBLIC, d), "utf8"))]).filter(([, n]) => n > 0)
    );
    expect(gefunden).toEqual(OHNE_FRIST_ERLAUBT);
  });

  it("Positivkontrolle: Das Suchmuster findet einen nackten Aufruf und uebergeht einen mit Frist", () => {
    expect(ohneFrist('const a = await fetch("/x");')).toBe(1);
    expect(ohneFrist('mitFrist(\n  fetch("/x"), 5)')).toBe(0);
    expect(ohneFrist('fetchWithTimeout("/x", {}, 5)')).toBe(0);
  });
});
