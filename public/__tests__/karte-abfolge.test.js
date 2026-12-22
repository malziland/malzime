/* Aufbau der Karte Schritt fuer Schritt (22.12.2026), festgehalten am Stand vor
   der Zerlegung von renderGpsMap() (render.js). Leaflet ist hier eine Attrappe,
   die jeden Aufruf samt Reihenfolge aufschreibt; das echte Leaflet pruefen
   render-gps-nan.test.js und beispielbild-ort.test.js. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupDOM } from "./setup.js";

vi.mock("../js/i18n.js", () => ({
  t: (key) => key,
  getLanguage: () => "de",
  initI18n: () => Promise.resolve(),
  texteAbwarten: () => Promise.resolve(),
  applyTranslations: () => {},
}));
vi.mock("../js/error-logger.js", () => ({ logClientError: vi.fn() }));

const ORT = { gpsLatitude: 48.2, gpsLongitude: 16.37 };
let elements, state, render, logClientError, aufrufe, echtesL, echteMatchMedia;

beforeEach(async () => {
  vi.resetModules();
  setupDOM();
  ({ elements } = await import("../js/dom.js"));
  ({ state } = await import("../js/state.js"));
  ({ logClientError } = await import("../js/error-logger.js"));
  logClientError.mockClear();
  render = await import("../js/render.js");
  Object.assign(state, { pendingGeocode: null, geocodeCache: null, gpsMapInstance: null, lastFile: null });
  echteMatchMedia = window.matchMedia;
  echtesL = globalThis.L;
  aufrufe = [];
  const notiere = (name, antwort) =>
    vi.fn((...args) => {
      aufrufe.push([name, ...args]);
      return antwort;
    });
  const karte = { remove: notiere("remove"), attributionControl: { setPrefix: notiere("setPrefix") } };
  karte.setView = notiere("setView", karte);
  const ebene = (name) => ({ addTo: (ziel) => aufrufe.push([`${name}.addTo`, ziel === karte]) });
  globalThis.L = {
    map: notiere("map", karte),
    tileLayer: notiere("tileLayer", ebene("tileLayer")),
    divIcon: notiere("divIcon", "ZEIGER"),
    marker: notiere("marker", ebene("marker")),
  };
});
afterEach(() => {
  globalThis.L = echtesL;
  window.matchMedia = echteMatchMedia;
});

const takt = () => new Promise((r) => setTimeout(r, 0));
function zeichne(exif = ORT) {
  render.renderCurrentMode({
    profiles: { normal: { categories: {}, profileText: "Test" }, boost: null },
    privacyRisks: [],
    exif,
    meta: { mode: "multimodal" },
  });
}
const ortszeile = () => elements.gpsMap.querySelector(".gps-address")?.textContent;

describe("Karte: Aufbau", () => {
  it("jeder Schritt mit seinen Angaben, in dieser Reihenfolge", async () => {
    window.matchMedia = () => ({ matches: false });
    zeichne();
    await takt();
    expect(aufrufe).toEqual([
      ["map", "gpsMapLeaflet", { scrollWheelZoom: false, dragging: true }],
      ["setView", [48.2, 16.37], 15],
      ["setPrefix", '<a href="https://leafletjs.com" target="_blank" rel="noopener noreferrer">Leaflet</a>'],
      [
        "tileLayer",
        "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
        { attribution: "gps.osmCredit", referrerPolicy: "origin" },
      ],
      ["tileLayer.addTo", true],
      [
        "divIcon",
        { className: "gps-zeiger", html: expect.stringContaining("<svg"), iconSize: [28, 37], iconAnchor: [14, 37] },
      ],
      ["marker", [48.2, 16.37], { icon: "ZEIGER", title: "gps.popup" }],
      ["marker.addTo", true],
    ]);
    expect(state.gpsMapInstance).not.toBe(null);
    expect(elements.gpsMap.querySelector(".map-wrapper").children).toHaveLength(4);
    expect(elements.gpsMap.querySelector("h3").textContent).toBe("gps.sectionTitle");
    expect(elements.gpsMap.querySelector(".gps-hinweis").textContent).toBe("gps.zoomHint");
    expect(logClientError).not.toHaveBeenCalled();
  });

  it.each([
    ["am Finger", (q) => ({ matches: q === "(pointer: coarse)" }), false],
    ["ohne matchMedia", undefined, true],
  ])("%s: Ziehen erlaubt = %s", async (_name, matchMedia, ziehen) => {
    window.matchMedia = matchMedia;
    zeichne();
    await takt();
    expect(aufrufe[0][2]).toEqual({ scrollWheelZoom: false, dragging: ziehen });
  });

  it.each([[null], [{}], [{ gpsLatitude: 48.2 }], [{ gpsLatitude: "48.2", gpsLongitude: 16.37 }]])(
    "ohne zwei echte Zahlen (%j): kein Bereich, kein Aufruf",
    async (exif) => {
      zeichne(exif);
      await takt();
      expect(elements.gpsMap.innerHTML).toBe("");
      expect(aufrufe).toEqual([]);
    }
  );
});

describe("Karte: Ortszeile", () => {
  it("ohne Adresse stehen die Koordinaten mit fuenf Nachkommastellen", async () => {
    zeichne();
    await takt();
    expect(ortszeile()).toBe("48.20000, 16.37000");
    expect(state.geocodeCache).toBe(null);
  });

  it("die Adresse erscheint als Text, wird gemerkt und gilt beim naechsten Aufbau derselben Aufnahme", async () => {
    state.pendingGeocode = Promise.resolve("Gasse <b>1</b>");
    zeichne();
    await takt();
    expect(ortszeile()).toBe("Gasse <b>1</b>");
    expect(elements.gpsMap.querySelector("b")).toBe(null);
    expect(state.pendingGeocode).toBe(null);
    expect(state.geocodeCache).toEqual({ lat: 48.2, lng: 16.37, address: "Gasse <b>1</b>" });
    aufrufe.length = 0;
    zeichne();
    /* Ohne offene Ortsabfrage steht die neue Karte im selben Augenblick da:
       erst die alte weg, dann der Aufbau — kein Aufblitzen beim Moduswechsel. */
    expect(aufrufe.slice(0, 2).map((a) => a[0])).toEqual(["remove", "map"]);
    expect(ortszeile()).toBe("Gasse <b>1</b>");
  });

  it("mit offener Ortsabfrage ist die alte Karte sofort weg, die neue kommt mit der Antwort", async () => {
    zeichne();
    aufrufe.length = 0;
    state.pendingGeocode = Promise.resolve("NEUE ADRESSE");
    zeichne();
    expect(aufrufe.map((a) => a[0])).toEqual(["remove"]);
    expect(state.gpsMapInstance).toBe(null);
    expect(elements.gpsMap.innerHTML).toBe("");
    await takt();
    expect(ortszeile()).toBe("NEUE ADRESSE");
  });

  it.each([
    ["andere Breite", { gpsLatitude: 47, gpsLongitude: 16.37 }, "47.00000, 16.37000"],
    ["andere Laenge", { gpsLatitude: 48.2, gpsLongitude: 15 }, "48.20000, 15.00000"],
  ])("%s: die gemerkte Adresse gilt nicht", async (_name, exif, erwartet) => {
    state.geocodeCache = { lat: 48.2, lng: 16.37, address: "ALTE ADRESSE" };
    zeichne(exif);
    await takt();
    expect(ortszeile()).toBe(erwartet);
  });

  it("waehrend des Wartens ueberholt: gezeichnet wird genau einmal, der wartende Aufbau laesst alles stehen", async () => {
    let fertig;
    state.pendingGeocode = new Promise((r) => (fertig = r));
    zeichne();
    zeichne({ gpsLatitude: NaN, gpsLongitude: 1 }); /* der juengere hat keinen Ort */
    fertig("ADRESSE DES ALTEN");
    await takt();
    expect(elements.gpsMap.innerHTML).toBe("");
    expect(aufrufe).toEqual([]);
    expect(state.geocodeCache).toBe(null);
  });

  it("startet waehrend des Wartens eine neue Ortsabfrage, bleibt sie erhalten", async () => {
    let fertig;
    state.pendingGeocode = new Promise((r) => (fertig = r));
    zeichne();
    const neue = Promise.resolve("NEU");
    state.pendingGeocode = neue;
    fertig("ALT");
    await takt();
    expect(ortszeile()).toBe("ALT");
    expect(state.pendingGeocode).toBe(neue);
  });
});

describe("Karte: Ausfall mitten im Aufbau", () => {
  it.each(["setView", "tileLayer", "marker"])(
    "%s wirft: Ort bleibt, Kartenflaeche weg, eine Meldung",
    async (stelle) => {
      const wirft = () => {
        throw new Error("kaputt");
      };
      if (stelle === "setView") globalThis.L.map = () => ({ setView: wirft });
      else globalThis.L[stelle] = wirft;
      zeichne();
      await takt();
      expect(ortszeile()).toBe("48.20000, 16.37000");
      expect(elements.gpsMap.querySelector("#gpsMapLeaflet, .gps-hinweis")).toBe(null);
      expect(logClientError).toHaveBeenCalledTimes(1);
      expect(logClientError.mock.calls[0][1]).toEqual({ phase: "gps-karte-aufbau", errorDetail: "leaflet=da" });
      expect(JSON.stringify(logClientError.mock.calls)).not.toContain("48.2");
      expect(state.gpsMapInstance === null).toBe(stelle === "setView");
    }
  );
});
