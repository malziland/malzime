/* P1-K07 (Audit 21.12.2026): Wechselt das Geraet kurz das WLAN, meldet der
   Browser „wieder online“, obwohl die Abfragen laufen. Der getippte Text
   verschwand dann vor den Augen der Klasse. Echte Seite, gestelltes Netz. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { ladeSeite, foto, antwort, exifMitDurchgereichtenBytes } from "./ganze-seite.js";

vi.mock("../js/exif.js", (original) => exifMitDurchgereichtenBytes(original));

vi.setConfig({ testTimeout: 20000 });
const FRIST = { timeout: 9000 };
let seite;
afterEach(() => {
  if (seite) seite.ende();
  vi.restoreAllMocks();
});

const WELLE = {
  status: "processing",
  liveText: "Hallo du, das ist der Text der KI, und er ist lang.",
  tippAnlaufMs: 0,
};
const getippt = () => document.getElementById("liveTextFest").textContent;
const abfragen = (s) => s.aufrufe.filter((a) => a.u.includes("/api/job-status")).length;

describe("„Wieder online“ bei einem gesunden Durchgang", () => {
  it("laesst den getippten Text stehen und fragt sofort nach statt erst im naechsten Takt", async () => {
    seite = await ladeSeite((u) => (u.includes("/api/job-status") ? antwort(WELLE) : undefined));
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(getippt().length).toBeGreaterThan(5), FRIST);
    const vorher = getippt();
    const durchgang = seite.state.requestId;
    const stand = abfragen(seite);
    window.dispatchEvent(new Event("online"));
    await new Promise((r) => setTimeout(r, 150));
    expect(abfragen(seite)).toBeGreaterThan(stand);
    expect(seite.state.requestId).toBe(durchgang);
    expect(getippt().startsWith(vorher)).toBe(true);
  });

  it("auch wenn das Hochladen laenger dauerte, als eine Abfrage darf", async () => {
    let fertig;
    seite = await ladeSeite((u) => {
      if (u.includes("/api/enqueue")) return new Promise((r) => (fertig = r));
      return u.includes("/api/job-status") ? new Promise(() => {}) : undefined;
    });
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(fertig).toBeTypeOf("function"), FRIST);
    seite.state.lastPollOk = Date.now() - 40000; /* so lange lief das Hochladen */
    fertig(antwort({ jobId: "AUFTRAG-1", resultToken: "ticket" }));
    await vi.waitFor(() => expect(abfragen(seite)).toBe(1), FRIST);
    const durchgang = seite.state.requestId;
    window.dispatchEvent(new Event("online"));
    await new Promise((r) => setTimeout(r, 50));
    expect(seite.state.requestId).toBe(durchgang);
  });

  it("auch nach einigen gescheiterten Abfragen, solange der Durchgang noch nicht aufgegeben hat", async () => {
    let netzWeg = false;
    seite = await ladeSeite((u) => {
      if (!u.includes("/api/job-status")) return undefined;
      return netzWeg ? Promise.reject(new TypeError("Failed to fetch")) : antwort(WELLE);
    });
    seite.waehle(foto("x"));
    await vi.waitFor(() => expect(getippt().length).toBeGreaterThan(5), FRIST);
    const vorher = getippt();
    netzWeg = true;
    await new Promise((r) => setTimeout(r, 4500));
    netzWeg = false;
    window.dispatchEvent(new Event("online"));
    await new Promise((r) => setTimeout(r, 150));
    expect(getippt().startsWith(vorher)).toBe(true);
    expect(seite.state.isAnalyzing).toBe(true);
    expect(seite.$("status").textContent).toBe("");
  });
});
