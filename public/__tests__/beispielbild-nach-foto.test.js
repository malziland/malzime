/* P1-K01 (Audit 21.12.2026): Nach einem hochgeladenen Foto lud ein Beispielbild
   das hochgeladene Foto ein zweites Mal hoch, und dessen Profil stand unter dem
   Beispielbild. War das Foto unlesbar oder zu gross, scheiterte danach auch
   jedes Beispielbild. Geprueft wird der INHALT des Hochgeladenen. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { ladeSeite, foto, hochgeladen, exifMitDurchgereichtenBytes, TEXTE } from "./ganze-seite.js";

vi.mock("../js/exif.js", (original) => exifMitDurchgereichtenBytes(original));

const FRIST = { timeout: 6000 };
vi.setConfig({ testTimeout: 20000 });
let seite;
afterEach(() => {
  if (seite) seite.ende();
  vi.restoreAllMocks();
});

describe("Beispielbild nach einem hochgeladenen Foto", () => {
  it("laedt das Beispielbild hoch, nicht noch einmal das Foto davor", async () => {
    seite = await ladeSeite();
    seite.waehle(foto("kind", "KINDERFOTO"));
    await vi.waitFor(() => expect(seite.uploads().length).toBe(1), FRIST);
    seite.beispielbild("selfie");
    await vi.waitFor(() => expect(seite.uploads().length).toBe(2), FRIST);
    expect(seite.uploads().map(hochgeladen)).toEqual(["KINDERFOTO", "DEMOBILD"]);
    expect(seite.state.lastFile.name).toBe("demo-selfie.jpg");
  });

  it("und umgekehrt: ein Foto nach einem Beispielbild ist das Foto", async () => {
    seite = await ladeSeite();
    seite.beispielbild("selfie");
    await vi.waitFor(() => expect(seite.uploads().length).toBe(1), FRIST);
    seite.waehle(foto("kind", "KINDERFOTO"));
    await vi.waitFor(() => expect(seite.uploads().length).toBe(2), FRIST);
    expect(seite.uploads().map(hochgeladen)).toEqual(["DEMOBILD", "KINDERFOTO"]);
  });

  it("geht auch, wenn das Foto davor nicht lesbar war", async () => {
    seite = await ladeSeite();
    const kaputt = foto("kaputt");
    kaputt.arrayBuffer = () => Promise.reject(new DOMException("x", "NotReadableError"));
    const echterLeser = globalThis.FileReader;
    globalThis.FileReader = class {
      readAsArrayBuffer() {
        this.error = { name: "NotReadableError" };
        this.onerror();
      }
    };
    try {
      seite.waehle(kaputt);
      await vi.waitFor(() => expect(seite.$("status").textContent).toContain(TEXTE.en["error.readFailed"]), FRIST);
    } finally {
      globalThis.FileReader = echterLeser;
    }
    seite.beispielbild("selfie");
    await vi.waitFor(() => expect(seite.uploads().length).toBe(1), FRIST);
    expect(hochgeladen(seite.uploads()[0])).toBe("DEMOBILD");
    expect(seite.$("status").textContent).toBe("");
  });

  it("geht auch, wenn das Foto davor zu gross war", async () => {
    seite = await ladeSeite();
    const gross = foto("gross");
    gross.arrayBuffer = async () => new ArrayBuffer(26 * 1024 * 1024);
    seite.waehle(gross);
    await vi.waitFor(() => expect(seite.$("status").textContent).toContain(TEXTE.en["error.fileTooLarge"]), FRIST);
    seite.beispielbild("selfie");
    await vi.waitFor(() => expect(seite.uploads().length).toBe(1), FRIST);
    expect(hochgeladen(seite.uploads()[0])).toBe("DEMOBILD");
    expect(seite.$("status").textContent).toBe("");
  });
});
