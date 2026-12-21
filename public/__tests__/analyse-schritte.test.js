/**
 * analyse-schritte.test.js — die einzelnen Schritte eines Durchgangs (P1-K13).
 *
 * Audit 21.12.2026: Von 62 probeweise ausgebauten Schritten in
 * `analyzeImageQueued` (js/api.js) bemerkte kein Modultest 22. Hier steht je
 * Schritt der Fall, in dem er zaehlt — an der echten Seite, gemessen an dem,
 * was ein Kind sieht. Wer die Funktion umbaut, merkt hier, was er verliert.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { ladeSeite, foto, antwort, ergebnis, hochgeladen, exifMitDurchgereichtenBytes, TEXTE } from "./ganze-seite.js";

vi.mock("../js/exif.js", (original) => exifMitDurchgereichtenBytes(original));

const FRIST = { timeout: 9000 };
vi.setConfig({ testTimeout: 30000 });
let seite;
afterEach(() => {
  if (seite) seite.ende();
  seite = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete navigator.onLine;
});

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const status = () => document.getElementById("status").textContent;
const wartet = () => document.getElementById("scanAnim").classList.contains("active");
const fertig = (text) => ({ status: "done", result: ergebnis(text) });
const gemerkt = async () => (await import("../js/auftrag-speicher.js")).getStoredJobId();

/* Ein Foto, das kein Leseweg des Browsers herausgibt. `gib` haelt das Ende auf. */
function unlesbaresFoto(name, gib = Promise.resolve()) {
  const nein = async () => {
    await gib;
    throw new DOMException("x", "NotFoundError");
  };
  vi.spyOn(FileReader.prototype, "readAsArrayBuffer").mockImplementation(() => {
    throw new DOMException("x", "NotFoundError");
  });
  return Object.assign(foto(name), { arrayBuffer: nein });
}

/* Antwortet nie, haelt sich aber an den Abbruch-Schalter — wie das echte Netz. */
const haengt = (optionen) =>
  new Promise((_, nein) =>
    optionen.signal?.addEventListener("abort", () => nein(new DOMException("abgebrochen", "AbortError")))
  );

describe("Neues Foto nach einem fertigen Profil", () => {
  async function mitProfil(zweitesEinreihen) {
    let nr = 0;
    seite = await ladeSeite((u, o) => {
      if (u.includes("/api/enqueue")) return ++nr === 1 ? undefined : zweitesEinreihen(o);
      if (u.includes("/api/job-status")) return antwort(fertig("PROFIL EINS"));
      return undefined;
    });
    seite.waehle(foto("eins"));
    await vi.waitFor(() => expect(seite.$("exportPdf").classList.contains("export-btn--hidden")).toBe(false), FRIST);
    await vi.waitFor(() => expect(seite.state.isAnalyzing).toBe(false), FRIST);
  }

  it("alles vom Profil davor ist weg: Karten, Werbung, Datenwert, PDF-Knopf, Realitaets-Check", async () => {
    await mitProfil(haengt);
    const teile = ["facts", "privacy", "gpsMap", "targeting", "dataValue", "simulation"];
    /* Auch, was dieses eine Ergebnis nicht gefuellt hat, darf nicht stehen bleiben. */
    for (const id of teile) if (!seite.$(id).innerHTML) seite.$(id).innerHTML = "<p>von vorhin</p>";
    seite.$("realCheck").hidden = false;
    seite.waehle(foto("zwei"));
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(2), FRIST);
    for (const id of teile) expect(seite.$(id).innerHTML, id).toBe("");
    expect(seite.$("exportPdf").classList.contains("export-btn--hidden")).toBe(true);
    expect(seite.$("realCheck").hidden).toBe(true);
  });

  it("scheitert das neue Foto, holt ein Neuladen nicht das Profil des alten zurueck", async () => {
    await mitProfil(() => antwort({}, 413));
    expect(await gemerkt()).toBe("AUFTRAG-1");
    seite.waehle(foto("zwei"));
    await vi.waitFor(() => expect(status()).toContain(TEXTE.en["error.imageTooLarge"]), FRIST);
    expect(await gemerkt()).toBeNull();
  });
});

describe("Zwei Fotos nacheinander", () => {
  it("der abgeloeste erste Durchgang fasst die Anzeige des zweiten nicht mehr an", async () => {
    seite = await ladeSeite((u, o) =>
      u.includes("/api/enqueue") && seite && seite.uploads().length > 1 ? haengt(o) : undefined
    );
    seite.waehle(foto("eins"));
    await vi.waitFor(() => expect(seite.$("scanText").textContent).toContain(TEXTE.en["queue.position"].slice(0, 5)), {
      timeout: 6000,
    });
    seite.waehle(foto("zwei"));
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(2), FRIST);
    await pause(2600); /* der erste merkt seine Abloesung spaetestens im naechsten Takt */
    expect(wartet()).toBe(true);
    expect(seite.$("scanText").textContent).toBe(TEXTE.en["scan.upload"]);
    expect(status()).toBe("");
  });

  it("der zweite beginnt die Wartefigur in seiner eigenen Phase, auch wenn der erste schon analysiert wurde", async () => {
    seite = await ladeSeite((u) => (u.includes("/api/job-status") ? antwort({ status: "processing" }) : undefined));
    /* Die wechselnden Saetze der Analyse, nicht mehr „Foto ist unterwegs“. */
    const wechselnd = () => expect(TEXTE.en["scan.messages"]).toContain(seite.$("scanText").textContent);
    seite.waehle(foto("eins"));
    await vi.waitFor(wechselnd, FRIST);
    seite.waehle(foto("zwei"));
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(2), FRIST);
    await vi.waitFor(wechselnd, FRIST);
  });

  it("das Lesen des ersten scheitert erst nach der Wahl des zweiten: keine Meldung", async () => {
    let gib;
    seite = await ladeSeite((u, o) => (u.includes("/api/enqueue") ? haengt(o) : undefined));
    const eins = unlesbaresFoto("eins", new Promise((r) => (gib = r)));
    seite.waehle(eins);
    await pause(50);
    const lesen = seite.state.fotoLesen.lesen;
    seite.waehle(foto("zwei"));
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
    gib();
    await expect(lesen).rejects.toThrow("read_failed");
    await pause(50);
    expect(status()).toBe("");
    expect(wartet()).toBe(true);
    expect(seite.meldungen()).toEqual([]);
  });

  it("ein abgebrochenes Hochladen ist kein Fehler, auch solange das Beispielbild noch laedt", async () => {
    seite = await ladeSeite((u, o) => {
      if (u.includes("/api/enqueue")) return haengt(o);
      if (u.includes("/img/demo/")) return new Promise(() => {});
      return undefined;
    });
    seite.waehle(foto("eins"));
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
    seite.beispielbild("selfie");
    await pause(200);
    expect(seite.uploads()[0].optionen.signal.aborted).toBe(true);
    expect(status()).toBe("");
    expect(wartet()).toBe(true);
    expect(seite.meldungen()).toEqual([]);
  });
});

describe("Der Server lehnt ab: Text, Wartefigur aus", () => {
  it.each([
    ["Warteschlange voll", 429, { blocked: "queueFull", retryAfterSeconds: 60 }, "error.queueFull"],
    ["Einstellungen fehlen", 503, { blocked: "configMissing" }, "blocked.configMissing"],
    ["ueberlastet", 500, {}, "error.serverBusy"],
    ["503 ohne Merkmal", 503, null, "error.serverBusy"],
    ["zu viele aus einem Netzwerk", 429, {}, "error.rateLimit"],
    ["Bild zu gross", 413, {}, "error.imageTooLarge"],
    ["kein Bild", 400, {}, "error.invalidFormat"],
  ])("%s (%i)", async (_name, code, rumpf, schluessel) => {
    seite = await ladeSeite((u) => (u.includes("/api/enqueue") ? antwort(rumpf, code) : undefined));
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(status()).toContain(TEXTE.en[schluessel].slice(0, 30)), FRIST);
    expect(wartet()).toBe(false);
    expect(seite.state.isAnalyzing).toBe(false);
  });
});

describe("Fehler vor und beim Hochladen", () => {
  it("das Foto laesst sich nicht lesen: der Lesefehler-Text, Wartefigur aus", async () => {
    seite = await ladeSeite();
    seite.waehle(unlesbaresFoto("x"));
    await vi.waitFor(() => expect(status()).toContain(TEXTE.en["error.readFailed"].slice(0, 30)), { timeout: 15000 });
    expect(wartet()).toBe(false);
    expect(seite.uploads()).toEqual([]);
  });

  it("ohne Internet: der Offline-Text; mit Internet: der Verbindungs-Text — und kein Abbruch-Schalter bleibt", async () => {
    for (const [online, schluessel] of [
      [false, "error.offline"],
      [true, "error.networkError"],
    ]) {
      seite = await ladeSeite((u) =>
        u.includes("/api/enqueue") ? Promise.reject(new TypeError("Failed to fetch")) : undefined
      );
      Object.defineProperty(navigator, "onLine", { value: online, configurable: true });
      seite.waehle(foto("x"));
      await vi.waitFor(() => expect(status()).toContain(TEXTE.en[schluessel].slice(0, 30)), { timeout: 12000 });
      expect(wartet()).toBe(false);
      expect(seite.state.currentAbortController).toBeNull();
      seite.ende();
    }
  });

  it("der Browser kann das Foto nicht anzeigen: Nach der Aufbereitung steht das umgerechnete Bild da", async () => {
    seite = await ladeSeite((u, o) => (u.includes("/api/enqueue") ? haengt(o) : undefined));
    seite.waehle(foto("x", "KINDERFOTO"));
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
    const bild = document.querySelector("#imagePreview img");
    bild.dispatchEvent(new Event("error")); /* so meldet es der Browser bei HEIC */
    expect(bild.src).toBe(`data:image/jpeg;base64,${window.btoa("KINDERFOTO")}`);
  });
});

describe("Zeiten", () => {
  it("wer in den ersten zwei Sekunden waehlt, laedt erst danach hoch", async () => {
    seite = await ladeSeite();
    /* ladeSeite stellt den Seitenstart 60 s zurueck — hier gilt er als gerade eben. */
    const echt = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => echt() - 60000);
    seite.waehle(foto("x"));
    await pause(900);
    expect(seite.uploads()).toEqual([]);
    expect(wartet()).toBe(true);
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
  });

  it("„wieder online“ vor der ersten Antwort loest einen frischen Durchgang nicht ab", async () => {
    seite = await ladeSeite((u) => (u.includes("/api/job-status") ? new Promise(() => {}) : undefined));
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(seite.aufrufe.some((a) => a.u.includes("/api/job-status"))).toBe(true), FRIST);
    const durchgang = seite.state.requestId;
    window.dispatchEvent(new Event("online"));
    await pause(50);
    expect(seite.state.requestId).toBe(durchgang);
  });

  it("die Obergrenze fuers Nachpruefen zaehlt je Auftrag, nicht ab dem ersten Abriss des Tabs", async () => {
    let netzWeg = false;
    seite = await ladeSeite((u) => {
      if (!u.includes("/api/job-status")) return undefined;
      if (netzWeg) return Promise.reject(new TypeError("Failed to fetch"));
      return antwort(seite.uploads().length > 1 ? fertig("PROFIL ZWEI") : { status: "queued", position: 1 });
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const abriss = async (name) => {
      seite.waehle(foto(name));
      await vi.advanceTimersByTimeAsync(1500);
      netzWeg = true;
      await vi.advanceTimersByTimeAsync(60000);
      expect(seite.state.wartetAufVerbindung).toBe(true);
    };
    await abriss("eins");
    vi.setSystemTime(Date.now() + 31 * 60 * 1000); /* laenger als die Obergrenze */
    netzWeg = false;
    await abriss("zwei");
    expect(seite.uploads().map(hochgeladen)).toEqual(["eins", "zwei"]);
    netzWeg = false;
    await vi.advanceTimersByTimeAsync(20000); /* ohne Ereignis: nur das Nachpruefen */
    expect(document.querySelector(".verdict-text")?.textContent || "").toContain("PROFIL ZWEI");
  });
});
