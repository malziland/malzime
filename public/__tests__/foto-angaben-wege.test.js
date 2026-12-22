/* Was prepareImage() aus den Zusatzdaten des Fotos macht (22.12.2026),
   festgehalten am Stand vor der Zerlegung. Datenschutz: `exif` geht an den
   Server und traegt hoechstens Hersteller und Modell; Ort und Aufnahmezeit
   kommen getrennt zurueck und bleiben im Browser. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("../lib/exifr/lite.esm.mjs", () => ({ default: { parse: vi.fn() } }));
vi.mock("../js/heic.js", () => ({ heicZuCanvas: vi.fn() }));
import exifr from "../lib/exifr/lite.esm.mjs";
import { heicZuCanvas } from "../js/heic.js";
import { prepareImage } from "../js/exif.js";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const HEIC = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0]);
const ZEIT = new Date("2026-05-04T10:20:30.000Z");
const ALLES = { Make: " Apple ", Model: " iPhone 15 ", DateTimeOriginal: ZEIT, latitude: 48.2, longitude: 16.37 };

let laedt, ziel;
beforeEach(() => {
  laedt = true;
  ziel = "data:image/jpeg;base64,QUJD";
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
  vi.stubGlobal(
    "Image",
    class {
      width = 80;
      height = 60;
      set src(_) {
        setTimeout(() => (laedt ? this.onload() : this.onerror()), 0);
      }
    }
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ drawImage() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => ziel);
  exifr.parse.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const bereite = (tags, bytes = JPEG, optionen = {}) => {
  if (tags instanceof Error) exifr.parse.mockRejectedValue(tags);
  else exifr.parse.mockResolvedValue(tags);
  return prepareImage({ size: 2048, type: "image/jpeg" }, { bytes: bytes.buffer.slice(0), ...optionen });
};

describe("prepareImage: Zusatzdaten des Fotos", () => {
  it("DATENSCHUTZ: an den Server gehen nur Hersteller und Modell, Ort und Zeit stehen getrennt", async () => {
    const a = await bereite({ ...ALLES, SerialNumber: "GEHEIM", GPSAltitude: 300, OwnerName: "GEHEIM" });
    expect(a).toEqual({
      imageBase64: "QUJD",
      mimeType: "image/jpeg",
      dateiname: "upload.jpg",
      exif: { make: "Apple", model: "iPhone 15" },
      dateTimeOriginal: "2026-05-04T10:20:30.000Z",
      gps: { latitude: 48.2, longitude: 16.37 },
    });
    expect(exifr.parse).toHaveBeenCalledWith(expect.any(ArrayBuffer), { gps: true, silentErrors: true });
  });

  it.each([
    ["keine Angaben", null],
    ["leere Angaben", {}],
    ["Bibliothek wirft", new Error("kaputt")],
  ])("%s: das Foto kommt trotzdem durch, ohne erfundene Werte", async (_name, tags) => {
    const a = await bereite(tags);
    expect(a.imageBase64).toBe("QUJD");
    expect([a.exif, a.dateTimeOriginal, a.gps]).toEqual([{}, null, null]);
  });

  it("nur eine der Angaben: die anderen fehlen", async () => {
    expect((await bereite({ Make: "Canon" })).exif).toEqual({ make: "Canon" });
    expect((await bereite({ Model: 5 })).exif).toEqual({ model: "5" });
  });

  it("Aufnahmezeit als Text bleibt der Text", async () => {
    expect((await bereite({ DateTimeOriginal: "0000:00:00" })).dateTimeOriginal).toBe("0000:00:00");
  });

  it("wirft eine Angabe beim Lesen, bleibt stehen, was davor gelesen war", async () => {
    const a = await bereite({ ...ALLES, DateTimeOriginal: new Date(NaN) });
    expect([a.exif, a.dateTimeOriginal, a.gps]).toEqual([{ make: "Apple", model: "iPhone 15" }, null, null]);
    const b = await bereite({ ...ALLES, Model: Object.create(null) });
    expect([b.exif, b.dateTimeOriginal, b.gps]).toEqual([{ make: "Apple" }, null, null]);
  });
});

describe("prepareImage: Typ, Name und Fehler beim Verkleinern", () => {
  it.each([
    ["image/png", "upload.png"],
    ["image/webp", "upload.webp"],
    ["image/gif", "upload.gif"],
    ["image/avif", "upload.jpg"],
  ])("%s heisst %s", async (typ, name) => {
    ziel = `data:${typ};base64,QUJD`;
    const a = await bereite(null);
    expect([a.mimeType, a.dateiname]).toEqual([typ, name]);
  });

  it("wirft das Verkleinern, traegt der Fehler Format, Groesse und Zeit — und die HEIC-Flaeche ist frei", async () => {
    laedt = false;
    const quelle = { width: 80, height: 60, getContext() {} };
    heicZuCanvas.mockResolvedValue(quelle);
    HTMLCanvasElement.prototype.toDataURL.mockImplementation(() => {
      throw new Error("speicher");
    });
    const err = await bereite(null, HEIC, { auswahlZeit: Date.now() - 500 }).catch((e) => e);
    expect(err).toMatchObject({ message: "speicher", fileFormat: "heic", fileSizeKb: 2 });
    expect(err.msSeitAuswahl).toBeGreaterThanOrEqual(500);
    expect([quelle.width, quelle.height]).toEqual([0, 0]);
  });

  it("schon vorhandene Diagnosefelder bleiben unveraendert", async () => {
    HTMLCanvasElement.prototype.toDataURL.mockImplementation(() => {
      throw Object.assign(new Error("speicher"), { fileFormat: "SCHON-DA" });
    });
    const err = await bereite(null).catch((e) => e);
    expect(err.fileFormat).toBe("SCHON-DA");
    expect(err).not.toHaveProperty("fileSizeKb");
  });

  it("ein Bild, das der Browser selbst geoeffnet hat, behaelt seine Groesse", async () => {
    const bilder = [];
    const Vorher = globalThis.Image;
    vi.stubGlobal(
      "Image",
      class extends Vorher {
        constructor() {
          super();
          bilder.push(this);
        }
      }
    );
    await bereite(null);
    expect(bilder.map((b) => [b.width, b.height])).toEqual([[80, 60]]);
  });
});
