/* Audit 21.12.2026: Was geschieht, wenn der Server das Foto annimmt oder
   ablehnt, seine Antwort aber nicht ganz ankommt. Echte Seite, gestelltes Netz. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { ladeSeite, foto, antwort, exifMitDurchgereichtenBytes } from "./ganze-seite.js";

vi.mock("../js/exif.js", (original) => exifMitDurchgereichtenBytes(original));

const FRIST = { timeout: 8000 };
vi.setConfig({ testTimeout: 20000 });
let seite;
afterEach(() => {
  if (seite) seite.ende();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const rumpfReisstAb = () => ({
  ...antwort({}),
  json: () => Promise.reject(new TypeError("network error")),
});
const nummern = (s) => s.uploads().map((a) => JSON.parse(a.optionen.body).einreichung);

describe("Die Zusage kommt an, ihr Inhalt nicht (P1-K06)", () => {
  it("wird still neu versucht, mit derselben Einreichungs-Nummer, und der Auftrag laeuft", async () => {
    let versuche = 0;
    seite = await ladeSeite((u) => (u.includes("/api/enqueue") && ++versuche === 1 ? rumpfReisstAb() : undefined));
    seite.waehle(foto("kind"));
    await vi.waitFor(() => expect(sessionStorage.length).toBeGreaterThan(0), FRIST);
    await vi.waitFor(() => expect(seite.aufrufe.some((a) => a.u.includes("jobId=AUFTRAG-2"))).toBe(true), FRIST);
    expect(seite.uploads()).toHaveLength(2);
    expect(nummern(seite)[0]).toMatch(/^[A-Za-z0-9-]{16,64}$/);
    expect(new Set(nummern(seite)).size).toBe(1);
    expect(seite.$("status").textContent).toBe("");
  }, 15000);

  it("wird waehrenddessen ein anderes Foto gewaehlt, meldet die Seite den angenommenen Auftrag ab", async () => {
    let rumpfDa;
    let nr = 0;
    seite = await ladeSeite((u, optionen) => {
      if (!u.includes("/api/enqueue") || ++nr > 1) return undefined;
      return {
        ...antwort({}),
        /* Wie der Browser: Ein abgebrochener Aufruf laesst auch den Rumpf scheitern. */
        json: () =>
          new Promise((fertig, fehler) => {
            rumpfDa = () => fertig({ jobId: "VERWAIST", resultToken: "tv" });
            optionen.signal.addEventListener("abort", () => fehler(new DOMException("x", "AbortError")));
          }),
      };
    });
    seite.waehle(foto("eins"));
    await vi.waitFor(() => expect(rumpfDa).toBeTypeOf("function"), FRIST);
    seite.waehle(foto("zwei"));
    await new Promise((r) => setTimeout(r, 50)); /* der Abbruch ist durch, erst dann kommt der Rumpf */
    rumpfDa();
    const abmeldungen = () => seite.aufrufe.filter((a) => a.optionen.method === "DELETE").map((a) => a.u);
    await vi.waitFor(() => expect(abmeldungen().some((u) => u.includes("jobId=VERWAIST"))).toBe(true), FRIST);
    expect(abmeldungen()).toHaveLength(1);
  }, 15000);
});
