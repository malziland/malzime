/* Was eine Fehlermeldung des Browsers enthält: jedes Feld, jede Vorgabe, jede
   Kürzung (22.12.2026, vor dem Zerlegen von `logClientError` geschrieben).
   Verglichen wird der gesendete Text, also auch die Reihenfolge der Felder. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const geraet = vi.hoisted(() => ({ kontext: () => ({ screen: "small" }), kennung: () => "Safari 26 / iOS" }));
vi.mock("../js/client-context.js", () => ({
  collectClientContext: () => geraet.kontext(),
  coarseUserAgent: () => geraet.kennung(),
}));

let logClientError, offeneMeldungen, holen;

beforeEach(async () => {
  vi.resetModules();
  geraet.kontext = () => ({ screen: "small" });
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true, writable: true });
  holen = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, status: 204 });
  ({ logClientError, offeneMeldungen } = await import("../js/error-logger.js"));
});
afterEach(() => vi.restoreAllMocks());

const LEER = {
  errorName: "Error",
  errorMessage: "",
  phase: "unknown",
  durationMs: 0,
  online: true,
  hidden: false,
  userAgent: "Safari 26 / iOS",
  url: "/",
  requestId: null,
  traceId: null,
  httpStatus: null,
  versuche: null,
  wakeLock: null,
  fileFormat: null,
  errorDetail: null,
  fileSizeKb: null,
  msSeitAuswahl: null,
  zweiterLeseweg: null,
  kopfLesetest: null,
  ausweichweg: null,
  dateizeit: null,
  zeitsprung: null,
  timings: null,
  client: { screen: "small" },
};
const VOLL = {
  phase: "queue-poll",
  durationMs: 12.5,
  requestId: "r1",
  traceId: "t1",
  httpStatus: 503,
  versuche: 2,
  wakeLock: "aktiv",
  fileFormat: "jpeg",
  errorDetail: "Einzelheit",
  fileSizeKb: 900,
  msSeitAuswahl: 40,
  zweiterLeseweg: "ok",
  kopfLesetest: "leer",
  ausweichweg: "kein-helfer",
  dateizeit: "sekunden",
  zeitsprung: "neu",
  timings: { a: 1 },
};
const gesendet = () => holen.mock.lastCall[1].body;

describe("Felder der Fehlermeldung", () => {
  it("ohne Angaben: alle Felder mit ihrer Vorgabe, in fester Reihenfolge", () => {
    logClientError();
    expect(gesendet()).toBe(JSON.stringify(LEER));
    logClientError(null, {});
    expect(gesendet()).toBe(JSON.stringify(LEER));
    logClientError({ name: "", message: "" }, {});
    expect(gesendet()).toBe(JSON.stringify(LEER));
  });

  it("mit allen Angaben: jede steht in ihrem Feld", () => {
    logClientError(new TypeError("kaputt"), VOLL);
    expect(gesendet()).toBe(JSON.stringify({ ...LEER, errorName: "TypeError", errorMessage: "kaputt", ...VOLL }));
  });

  it("Adresse und Art des Aufrufs", () => {
    logClientError(new Error("x"));
    expect(holen.mock.lastCall).toEqual([
      expect.stringMatching(/\/api\/errors$/),
      { method: "POST", headers: { "Content-Type": "application/json" }, body: gesendet(), keepalive: true },
    ]);
  });

  it("ein Feld, das es nicht gibt, kommt nicht mit", () => {
    logClientError(new Error("x"), { dateiname: "geheim.jpg" });
    expect(gesendet()).not.toContain("geheim");
  });

  /* Falscher Typ in jedem Feld zugleich: überall gilt die Vorgabe. */
  it.each([
    ["Zahl statt Text, Text statt Zahl", (wert) => (typeof wert === "number" ? "7" : 7)],
    ["Objekt", (wert, feld) => (feld === "timings" ? "kein Objekt" : { a: 1 })],
    ["null", () => null],
    ["undefined", () => undefined],
  ])("falscher Typ (%s): die Vorgabe gilt", (_n, verdreht) => {
    logClientError(null, Object.fromEntries(Object.entries(VOLL).map(([f, w]) => [f, verdreht(w, f)])));
    expect(gesendet()).toBe(JSON.stringify(LEER));
  });

  it.each([[NaN], [Infinity], [-Infinity]])("Messwert %s: die Vorgabe gilt, auch in der Warteschlange", (wert) => {
    navigator.onLine = false;
    logClientError(null, { durationMs: wert, versuche: wert, fileSizeKb: wert, msSeitAuswahl: wert });
    expect(offeneMeldungen()).toEqual([{ ...LEER, online: false }]);
  });

  it("null als Messwert bleibt null, leerer Text bleibt leerer Text", () => {
    logClientError(null, { httpStatus: 0, versuche: 0, fileSizeKb: 0, msSeitAuswahl: 0, phase: "", wakeLock: "" });
    expect(gesendet()).toBe(
      JSON.stringify({ ...LEER, phase: "", httpStatus: 0, versuche: 0, wakeLock: "", fileSizeKb: 0, msSeitAuswahl: 0 })
    );
  });

  it.each([
    ["errorMessage", 500],
    ["kopfLesetest", 40],
    ["ausweichweg", 40],
    ["dateizeit", 15],
    ["zeitsprung", 10],
  ])("%s wird auf %i Zeichen gekürzt", (feld, laenge) => {
    const lang = "z".repeat(laenge + 1);
    logClientError({ name: "E", message: lang }, { [feld]: lang });
    expect(JSON.parse(gesendet())[feld]).toBe("z".repeat(laenge));
  });

  it("die übrigen Texte gehen ungekürzt hinaus", () => {
    const lang = "z".repeat(600);
    const felder = ["phase", "requestId", "traceId", "wakeLock", "fileFormat", "errorDetail", "zweiterLeseweg"];
    logClientError(null, Object.fromEntries(felder.map((f) => [f, lang])));
    for (const f of felder) expect(JSON.parse(gesendet())[f]).toHaveLength(600);
  });

  it("Seite im Hintergrund und ihr Pfad stehen in der Meldung, Suchteil und Anker nicht", () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    history.replaceState(null, "", "/stats?geheim=1#a");
    logClientError();
    history.replaceState(null, "", "/");
    expect(JSON.parse(gesendet())).toMatchObject({ hidden: true, url: "/stats" });
  });
});

describe("ohne Browser-Umgebung (kein navigator, document, location)", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("gelten Vorgaben, und gesendet wird trotzdem", () => {
    for (const name of ["navigator", "document", "location"]) vi.stubGlobal(name, undefined);
    logClientError();
    expect(gesendet()).toBe(JSON.stringify({ ...LEER, url: "" }));
  });
});

describe("offline und Störungen", () => {
  it("nachweislich offline: zurückgelegt statt gesendet; ein unbekannter Zustand sendet", () => {
    navigator.onLine = false;
    logClientError(new Error("x"));
    expect(holen).not.toHaveBeenCalled();
    expect(offeneMeldungen()).toHaveLength(1);
    navigator.onLine = undefined;
    logClientError(new Error("y"));
    expect(holen).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "die Geräteangaben scheitern",
      () =>
        (geraet.kontext = () => {
          throw new Error("x");
        }),
      [new Error("a")],
    ],
    ["der Zusammenhang ist null", () => {}, [new Error("a"), null]],
    ["die Meldung ist kein Text", () => {}, [{ message: 7 }]],
    [
      "fetch wirft sofort",
      () =>
        holen.mockImplementation(() => {
          throw new Error("x");
        }),
      [new Error("a")],
    ],
  ])("%s: es wirft nie und legt nichts zurück", (_n, stoere, argumente) => {
    stoere();
    expect(() => logClientError(...argumente)).not.toThrow();
    expect(offeneMeldungen()).toEqual([]);
  });

  it("gibt nichts zurück", () => {
    expect(logClientError(new Error("x"))).toBeUndefined();
  });
});
