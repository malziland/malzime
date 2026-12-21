/* Audit 21.12.2026: Abfolgen beim Sprachwechsel. Echte Seite, gestelltes Netz. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { ladeSeite, foto, antwort, hochgeladen, exifMitDurchgereichtenBytes, TEXTE } from "./ganze-seite.js";

vi.mock("../js/exif.js", (original) => exifMitDurchgereichtenBytes(original));

vi.setConfig({ testTimeout: 20000 });
const FRIST = { timeout: 8000 };
let seite;
afterEach(() => {
  if (seite) seite.ende();
  vi.restoreAllMocks();
});

const klick = (sprache) => document.querySelector(`.sprach-knopf[data-lang="${sprache}"]`).click();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

describe("Zwei schnelle Klicks auf DE und EN (P1-K09)", () => {
  /* Die Seite startet englisch (Browser-Sprache von jsdom); Deutsch laedt langsam. */
  async function mitLangsamemDeutsch() {
    const wartend = [];
    seite = await ladeSeite((u) =>
      u.includes("/locales/de") ? new Promise((r) => wartend.push(() => r(antwort(TEXTE.de)))) : undefined
    );
    return wartend;
  }

  it("zurueck zur stehenden Sprache geklickt: Die spaete Datei schaltet nicht mehr um", async () => {
    const wartend = await mitLangsamemDeutsch();
    klick("de");
    await pause(10);
    klick("en");
    wartend[0]();
    await pause(50);
    expect(document.documentElement.lang).toBe("en");
    expect(seite.$("status").textContent).toBe("");
    expect(sessionStorage.getItem("malzime-sprache")).not.toBe("de");
  });

  it("Kontrolle: Ein einzelner Klick schaltet um, auch wenn die Datei spaet kommt", async () => {
    const wartend = await mitLangsamemDeutsch();
    klick("de");
    await pause(10);
    wartend[0]();
    await vi.waitFor(() => expect(document.documentElement.lang).toBe("de"), FRIST);
    expect(sessionStorage.getItem("malzime-sprache")).toBe("de");
  });

  it("dreimal geklickt (DE, EN, DE): Deutsch gilt, auch wenn die erste Datei zuletzt kommt", async () => {
    const wartend = await mitLangsamemDeutsch();
    klick("de");
    klick("en");
    klick("de");
    await pause(10);
    expect(wartend).toHaveLength(2);
    wartend[1]();
    await vi.waitFor(() => expect(document.documentElement.lang).toBe("de"), FRIST);
    wartend[0]();
    await pause(20);
    expect(document.documentElement.lang).toBe("de");
    expect(seite.$("status").textContent).toBe("");
  });
});

describe("Sprachwechsel startet die Analyse neu (P1-K11)", () => {
  it("mit den schon gelesenen Bytes: Die Fotodatei wird nicht ein zweites Mal gelesen", async () => {
    seite = await ladeSeite();
    const bild = foto("kind", "KINDERFOTO");
    /* Wie auf manchen Android-Geraeten: Nur das erste Lesen gelingt. */
    bild.arrayBuffer = vi
      .fn()
      .mockResolvedValueOnce(new Uint8Array([..."KINDERFOTO"].map((z) => z.charCodeAt(0))).buffer)
      .mockRejectedValue(new DOMException("x", "NotReadableError"));
    seite.waehle(bild);
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(1), FRIST);
    const auswahlZeit = seite.state.auswahlZeit;
    const zeitsprung = seite.state.zeitsprung;
    await pause(20);
    klick("de");
    [...document.querySelectorAll("[data-sw-los]")].at(-1).click(); /* die Rueckfrage „laeuft“ */
    await vi.waitFor(() => expect(seite.uploads()).toHaveLength(2), FRIST);
    expect(seite.uploads().map(hochgeladen)).toEqual(["KINDERFOTO", "KINDERFOTO"]);
    expect(JSON.parse(seite.uploads()[1].optionen.body).lang).toBe("de");
    expect(bild.arrayBuffer).toHaveBeenCalledTimes(1);
    expect(seite.$("status").textContent).toBe("");
    expect(document.querySelectorAll("#imagePreview img")).toHaveLength(1);
    /* Die Diagnose eines Lesefehlers misst ab der echten Auswahl. */
    expect(seite.state.auswahlZeit).toBe(auswahlZeit);
    expect(seite.state.zeitsprung).toBe(zeitsprung);
  });
});
