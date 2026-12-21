/* Audit 21.12.2026: Wartestellen, an denen die Seite ohne Aussage stehen blieb,
   und Meldungen eines schon ersetzten Fotos. Echte Seite, gestelltes Netz. */
import { describe, it, test, expect, vi, afterEach } from "vitest";
import { ladeSeite, foto, antwort, exifMitDurchgereichtenBytes, TEXTE } from "./ganze-seite.js";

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
