/* P1-K12 (Audit 21.12.2026): Fuellt ein Autofill-Werkzeug das versteckte Feld
   „website“, endete jede Analyse stumm. Echte Seite, gestelltes Netz. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { ladeSeite, foto, hochgeladen, exifMitDurchgereichtenBytes } from "./ganze-seite.js";

vi.mock("../js/exif.js", (original) => exifMitDurchgereichtenBytes(original));

const FRIST = { timeout: 6000 };
vi.setConfig({ testTimeout: 20000 });
let seite;
afterEach(() => {
  if (seite) seite.ende();
  vi.restoreAllMocks();
});

describe("Ausgefuelltes Honigtopf-Feld", () => {
  it("nichts geht hinaus, eine Meldung steht da, die Fehlererfassung erfaehrt es — und der zweite Versuch geht", async () => {
    seite = await ladeSeite();
    seite.$("website").value = "https://beispiel.example";
    seite.waehle(foto("eins"));
    await vi.waitFor(() => expect(seite.$("status").textContent).toContain("Something went wrong"), FRIST);
    expect(seite.uploads()).toHaveLength(0);
    expect(seite.state.isAnalyzing).toBe(false);
    expect(seite.$("scanAnim").classList.contains("active")).toBe(false);
    await vi.waitFor(() => expect(seite.meldungen()).toHaveLength(1), FRIST);
    expect(JSON.parse(seite.meldungen()[0])).toMatchObject({ phase: "analyse-blockiert", errorDetail: "honigtopf" });
    expect(JSON.stringify(seite.meldungen())).not.toContain("beispiel.example");

    /* Die Meldung sagt „versuch es noch einmal“ — das muss dann auch gehen. */
    seite.waehle(foto("zwei"));
    await vi.waitFor(() => expect(seite.uploads().map(hochgeladen)).toEqual(["zwei"]), FRIST);
  });
});
