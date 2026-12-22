/* P1-K08 (Audit 21.12.2026): Antwortet /api/stats nach dem Laden langsam, wartet
   ein neu gewaehltes Foto darauf. In dieser Zeit holte die Wiederaufnahme das
   Profil des vorigen Fotos ab und zeigte es neben dem neuen. Echte Seite. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { ladeSeite, foto, antwort, ergebnis, hochgeladen, exifMitDurchgereichtenBytes } from "./ganze-seite.js";

vi.mock("../js/exif.js", (original) => exifMitDurchgereichtenBytes(original));

const FRIST = { timeout: 6000 };
vi.setConfig({ testTimeout: 20000 });
let seite;
afterEach(() => {
  if (seite) seite.ende();
  vi.restoreAllMocks();
});

const profilText = () => document.querySelector(".verdict-text")?.textContent || "";

/* Seite, in der /api/stats haengt, bis `frei()` gerufen wird. */
async function seiteMitHaengendenStats(status) {
  let frei;
  const stats = new Promise((r) => (frei = () => r(antwort({ current: { limitActive: false } }))));
  const s = await ladeSeite((u, o) => {
    if (u.includes("/api/stats")) return stats;
    if (u.includes("/api/job-status") && o.method !== "DELETE" && u.includes("jobId=ALT")) return antwort(status());
    return undefined;
  });
  (await import("../js/auftrag-speicher.js")).storeJobId("ALT", "ticket-alt");
  return { s, frei, api: await import("../js/api.js") };
}

/* S5-K06 (22.12.2026): Das Lesen des ersten Fotos dauert, inzwischen ist ein
   zweites gewaehlt. Kaeme die Vorschau des ersten danach noch, stuende ein
   fremdes Bild ueber dem Profil. */
describe("Zwei Fotos hintereinander", () => {
  it("das spaet gelesene erste ueberschreibt die Vorschau des zweiten nicht", async () => {
    seite = await ladeSeite();
    const bild = () => document.querySelector("#imagePreview img").src;
    let nr = 0;
    URL.createObjectURL = vi.fn(() => `blob:${++nr}`);
    let liefere;
    const erstes = foto("ERSTES");
    erstes.arrayBuffer = () => new Promise((r) => (liefere = () => r(new ArrayBuffer(3))));
    seite.waehle(erstes);
    await vi.waitFor(() => expect(liefere).toBeTypeOf("function"), FRIST);
    seite.waehle(foto("ZWEITES"));
    await vi.waitFor(() => expect(seite.uploads().map(hochgeladen)).toEqual(["ZWEITES"]), FRIST);
    const vorschau = bild();
    expect(vorschau).toContain("blob:");
    liefere();
    await new Promise((r) => setTimeout(r, 100));
    expect(bild()).toBe(vorschau);
  });
});

describe("Neues Foto, waehrend /api/stats noch haengt", () => {
  it("das Profil des vorigen Auftrags erscheint nicht mehr, und er wird abgemeldet", async () => {
    let fertig = false;
    const { s, frei, api } = await seiteMitHaengendenStats(() =>
      fertig ? { status: "done", result: ergebnis("ALTES PROFIL") } : { status: "queued", position: 1 }
    );
    seite = s;
    api.resumeQueueJob();
    await vi.waitFor(() => expect(s.aufrufe.some((a) => a.u.includes("jobId=ALT"))).toBe(true), FRIST);
    s.waehle(foto("NEU"));
    fertig = true;
    await new Promise((r) => setTimeout(r, 2600)); /* laenger als ein Abfragetakt */
    expect(profilText()).toBe("");
    expect(s.$("scanAnim").classList.contains("active")).toBe(true);
    const abgemeldet = s.aufrufe.filter((a) => a.optionen.method === "DELETE").map((a) => a.u);
    expect(abgemeldet).toHaveLength(1);
    expect(abgemeldet[0]).toContain("jobId=ALT");
    frei();
    await vi.waitFor(() => expect(s.uploads().map(hochgeladen)).toEqual(["NEU"]), FRIST);
  });

  it("die Wiederaufnahme haelt den Bildschirm wach und gibt ihn danach frei (P1-K10)", async () => {
    const release = vi.fn(async () => {});
    const request = vi.fn(async () => ({ released: false, release }));
    Object.defineProperty(navigator, "wakeLock", { value: { request }, configurable: true });
    try {
      const { s, api } = await seiteMitHaengendenStats(() => ({ status: "done", result: ergebnis("PROFIL") }));
      seite = s;
      await api.resumeQueueJob();
      expect(request).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      delete navigator.wakeLock;
    }
  });

  it("ein schon gezeigtes Profil steht nicht unter dem neuen Foto", async () => {
    const { s, frei, api } = await seiteMitHaengendenStats(() => ({
      status: "done",
      result: ergebnis("ALTES PROFIL"),
    }));
    seite = s;
    await api.resumeQueueJob();
    expect(profilText()).toContain("ALTES PROFIL");
    s.waehle(foto("NEU"));
    await new Promise((r) => setTimeout(r, 100));
    expect(profilText()).toBe("");
    expect(s.$("exportPdf").classList.contains("export-btn--hidden")).toBe(true);
    frei();
    await vi.waitFor(() => expect(s.uploads().map(hochgeladen)).toEqual(["NEU"]), FRIST);
  });

  it("waehrend des Wartens uebernimmt auch ein Tab-Wechsel oder „wieder online“ nicht", async () => {
    const { s, frei } = await seiteMitHaengendenStats(() => ({ status: "done", result: ergebnis("ALTES PROFIL") }));
    seite = s;
    s.waehle(foto("NEU"));
    await new Promise((r) => setTimeout(r, 20));
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((r) => setTimeout(r, 200));
    expect(profilText()).toBe("");
    frei();
    await vi.waitFor(() => expect(s.uploads()).toHaveLength(1), FRIST);
  });
});

describe("Beispielbild, waehrend das Foto davor noch gelesen wird", () => {
  it("beginnt dessen Hochladen erst danach, endet es, sobald das Beispielbild da ist", async () => {
    let bildDa;
    let fotoDa;
    const signale = [];
    seite = await ladeSeite((u, o) => {
      if (u.includes("/img/demo/"))
        return new Promise((r) => (bildDa = () => r(antwort(new Blob(["DEMOBILD"], { type: "image/jpeg" })))));
      if (!u.includes("/api/enqueue")) return undefined;
      signale.push(o.signal);
      return signale.length > 1
        ? undefined
        : new Promise((_, nein) => o.signal.addEventListener("abort", () => nein(new DOMException("x", "AbortError"))));
    });
    const langsam = foto("langsam");
    langsam.arrayBuffer = () => new Promise((r) => (fotoDa = () => r(new ArrayBuffer(3))));
    seite.waehle(langsam);
    await vi.waitFor(() => expect(fotoDa).toBeTypeOf("function"), FRIST);
    seite.beispielbild("selfie");
    await vi.waitFor(() => expect(bildDa).toBeTypeOf("function"), FRIST);
    fotoDa();
    await vi.waitFor(() => expect(signale).toHaveLength(1), FRIST);
    expect(signale[0].aborted).toBe(false);
    bildDa();
    await vi.waitFor(() => expect(signale).toHaveLength(2), FRIST);
    expect(signale[0].aborted).toBe(true);
    expect(hochgeladen(seite.uploads()[1])).toBe("DEMOBILD");
  });
});
