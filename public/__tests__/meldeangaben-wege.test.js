/* Was der Browser ueber sich meldet, Feld fuer Feld (22.12.2026), festgehalten
   am Stand vor der Zerlegung von coarseUserAgent(), collectClientContext()
   (client-context.js) und logTelemetry() (telemetry-logger.js). Datenschutz:
   Keine Angabe darf dazukommen, keine genauer werden. */
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { coarseUserAgent, collectClientContext } from "../js/client-context.js";
import { logTelemetry } from "../js/telemetry-logger.js";

afterEach(() => vi.unstubAllGlobals());

describe("coarseUserAgent: Browser-Familie, Hauptversion, System — sonst nichts", () => {
  const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
  const CHROME = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.55";
  test.each([
    [`${WIN} ${CHROME} Safari/537.36 Edg/140.0.1.2`, "Edge 140 / Windows"],
    [`${WIN} ${CHROME} Safari/537.36 OPR/99.1`, "Opera 99 / Windows"],
    [`Mozilla/5.0 (Linux; Android 14; K) ${CHROME} Mobile Safari/537.36 EdgA/140.0.0.0`, "Edge 140 / Android"],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) CriOS/141.0 Mobile/15E148 Safari/604.1",
      "Chrome 141 / iOS",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) FxiOS/143.0 Mobile/15E148 Safari/605.1",
      "Firefox 143 / iOS",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Version/18.0 EdgiOS/140.0 Mobile/15E148 Safari/604.1",
      "Edge 140 / iOS",
    ],
    [`Mozilla/5.0 (Linux; Android 14; SM-A546B) ${CHROME} Mobile Safari/537.36`, "Chrome 141 / Android"],
    [
      "Mozilla/5.0 (Linux; Android 14; SM-A546B) SamsungBrowser/27.0 Chrome/125.0 Mobile Safari/537.36",
      "SamsungBrowser 27 / Android",
    ],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", "Firefox 140 / Linux"],
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME} Safari/537.36`, "Chrome 141 / macOS"],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Version/18.5 Mobile/15E148 Safari/604.1",
      "Safari 18 / iOS",
    ],
    ["Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1", "Safari / iOS"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.0 Safari/605.1.15", "Safari 26 / macOS"],
    ["Irgendein Programm 5.0 mit Kennung 4711", "other / other"],
    ["", "other / other"],
  ])("%s", (userAgent, erwartet) => {
    vi.stubGlobal("navigator", { userAgent });
    expect(coarseUserAgent()).toBe(erwartet);
  });

  test("ohne navigator: other; wirft der Zugriff: unknown", () => {
    vi.stubGlobal("navigator", undefined);
    expect(coarseUserAgent()).toBe("other / other");
    vi.stubGlobal("navigator", {
      get userAgent() {
        throw new Error("gesperrt");
      },
    });
    expect(coarseUserAgent()).toBe("unknown");
  });
});

describe("collectClientContext: jeder Ausgang", () => {
  const netz = { effectiveType: "3g", downlink: 1.26, rtt: 250, saveData: true, type: "wifi" };
  const NETZFELDER = { effectiveType: "3g", downlinkMbps: 1.3, rttMs: 250, saveData: true };
  function sammle(nav, bildschirm) {
    vi.stubGlobal("navigator", nav);
    vi.stubGlobal("screen", bildschirm);
    return collectClientContext();
  }

  test.each(["connection", "mozConnection", "webkitConnection"])("Netz aus navigator.%s", (name) => {
    expect(sammle({ [name]: netz }, undefined)).toEqual(NETZFELDER);
  });

  test("Werte mit falscher Art fehlen, statt durchgereicht zu werden", () => {
    const falsch = { effectiveType: 4, downlink: "9", rtt: null, saveData: "ja" };
    expect(sammle({ connection: falsch, language: 7, webdriver: "ja" }, { width: "390", height: 844 })).toEqual({});
    expect(sammle({ connection: {} }, { width: 390 })).toEqual({});
  });

  test("die Sprache ist auf zehn Zeichen gekuerzt", () => {
    expect(sammle({ language: "de-AT-x-geheim" }, undefined)).toEqual({ language: "de-AT-x-ge" });
  });

  test.each([
    [390, 999, "small"],
    [1000, 600, "medium"],
    [600, 1799, "medium"],
    [1800, 900, "large"],
  ])("Bildschirm %i × %i ist %s", (width, height, screen) => {
    expect(sammle(undefined, { width, height })).toEqual({ screen });
  });

  test("wirft eine Angabe, bleibt stehen, was davor gesammelt war", () => {
    const nav = {
      connection: netz,
      get language() {
        throw new Error("gesperrt");
      },
      webdriver: true,
    };
    expect(sammle(nav, { width: 390, height: 844 })).toEqual(NETZFELDER);
  });
});

describe("logTelemetry: jedes Feld", () => {
  let gesendet;
  beforeEach(() => {
    gesendet = [];
    vi.stubGlobal("fetch", (adresse, optionen) => {
      gesendet.push({ adresse, ...optionen, body: JSON.parse(optionen.body) });
      return Promise.reject(new Error("offline")); /* darf nirgends auftauchen */
    });
  });
  const LEER = { durationMs: 0, versuche: null, timings: null, meta: null };

  test("genau diese acht Felder in dieser Reihenfolge, sonst nichts", () => {
    vi.stubGlobal("navigator", { onLine: false, userAgent: "GEHEIM" });
    logTelemetry("ereignis", { durationMs: 12, versuche: 2, timings: { a: 1 }, meta: { b: 2 }, zusatz: "GEHEIM" });
    expect(gesendet).toHaveLength(1);
    expect(gesendet[0]).toMatchObject({
      adresse: expect.stringMatching(/\/api\/telemetry$|telemetry/),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
    });
    expect(Object.entries(gesendet[0].body)).toEqual([
      ["eventType", "ereignis"],
      ["durationMs", 12],
      ["versuche", 2],
      ["online", false],
      ["hidden", document.hidden],
      ["url", location.pathname],
      ["timings", { a: 1 }],
      ["meta", { b: 2 }],
    ]);
  });

  test.each([
    ["ohne Angaben", undefined],
    ["Text statt Zahl", { durationMs: "5", versuche: "2", timings: "x", meta: 7 }],
    ["keine endliche Zahl", { durationMs: Infinity, versuche: NaN, timings: null, meta: null }],
  ])("%s: die Ersatzwerte", (_name, context) => {
    logTelemetry(42, context);
    expect(gesendet[0].body).toMatchObject({ eventType: "unknown", ...LEER });
  });

  test("ohne navigator, document und location: feste Vorgaben", () => {
    for (const name of ["navigator", "document", "location"]) vi.stubGlobal(name, undefined);
    logTelemetry("e");
    expect(gesendet[0].body).toEqual({ eventType: "e", ...LEER, online: true, hidden: false, url: "" });
  });

  test("ohne Pfad ist die Adresse leer; Kontext null sendet nichts und wirft nicht", () => {
    vi.stubGlobal("location", {});
    logTelemetry("e");
    expect(gesendet[0].body.url).toBe("");
    expect(() => logTelemetry("e", null)).not.toThrow();
    expect(gesendet).toHaveLength(1);
  });
});
