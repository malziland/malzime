"use strict";

/* Guthaben-Wache (19.12.2026, guthaben-wache.js): Push, wenn Mistral wegen der
   Abrechnung ablehnt (HTTP 402). Geprueft an der echten Netzschicht, am
   Vermerk des Arbeiters und am Durchgang des Aufraeumdienstes. */

jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));

const speicher = require("./hilfen/speicher-datenbank");
const wache = require("../guthaben-wache");
const http = require("../mistral-http");

const T = Date.UTC(2027, 0, 11, 8, 0, 0);
const MIN = 60 * 1000;
const LEER = { status: 402, abrechnungsCode: "2308" };
const stand = async () => (await speicher.datenbank.doc(wache.DOKUMENT).get()).data();

let melder;
let fehler;
beforeEach(() => {
  speicher.leeren();
  wache._zuruecksetzen();
  melder = jest.fn(async () => true);
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  fehler = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  http.setFetchForTest(null);
  jest.restoreAllMocks();
});

describe("Ablehnung erkennen und vermerken", () => {
  test("402 der Netzschicht traegt Status und Code, auch hinter einer langen Meldung, ohne Wiederholung", async () => {
    const rumpf = JSON.stringify({ object: "error", message: "x".repeat(400), type: "billing", code: "2308" });
    const abruf = jest.fn(async () => ({ ok: false, status: 402, text: async () => rumpf }));
    http.setFetchForTest(abruf);
    const vorher = process.env.MISTRAL_API_KEY;
    process.env.MISTRAL_API_KEY = "test";
    const err = await http
      .callMistralRaw({ model: "m", messages: [], maxTokens: 10, timeoutMs: 5000 })
      .then(() => null)
      .catch((e) => e);
    if (vorher === undefined) delete process.env.MISTRAL_API_KEY;
    else process.env.MISTRAL_API_KEY = vorher;
    expect(err).toMatchObject({ status: 402, abrechnungsCode: "2308" });
    expect(abruf).toHaveBeenCalledTimes(1);
    expect(await wache.vermerkeAblehnung(err, T)).toBe(true);
    expect(await stand()).toEqual({ letzteAblehnung: T, code: "2308" });
  });

  test.each([
    [undefined],
    [null],
    [{ status: 429 }],
    [{ status: 503 }],
    [{ status: 401 }],
    [{ status: 403 }],
    [{ status: 403, abrechnungsCode: "1900" }],
    [{ code: "timeout" }],
  ])("kein Abrechnungsfehler: %p schreibt nichts", async (err) => {
    expect(await wache.vermerkeAblehnung(err, T)).toBe(false);
    expect(await stand()).toBeUndefined();
  });

  test("403 wegen eines angehaltenen Kontos zaehlt", async () => {
    expect(await wache.vermerkeAblehnung({ status: 403, abrechnungsCode: "2307" }, T)).toBe(true);
    expect(await stand()).toEqual({ letzteAblehnung: T, code: "2307" });
  });

  test("eine gestoerte Datenbank wirft nicht, schreibt aber eine Fehlerzeile", async () => {
    speicher.vor(() => {
      throw Object.assign(new Error("weg"), { code: "unavailable" });
    });
    expect(await wache.vermerkeAblehnung(LEER, T)).toBe(false);
    expect(fehler.mock.calls[0][0]).toContain("guthaben-wache-nicht-vermerkt");
  });
});

describe("Nachricht", () => {
  test("ohne Ablehnung keine Nachricht", async () => {
    expect(await wache.pruefeGuthaben({ melder, jetzt: T })).toEqual({ status: "im-rahmen" });
    expect(melder).not.toHaveBeenCalled();
  });

  test("die erste Ablehnung meldet sofort, der naechste Lauf nicht noch einmal", async () => {
    await wache.vermerkeAblehnung(LEER, T);
    expect((await wache.pruefeGuthaben({ melder, jetzt: T + MIN })).status).toBe("gemeldet");
    expect(melder.mock.calls[0][0]).toContain("Das Guthaben bei Mistral ist leer. Es geht keine Analyse mehr durch.");
    expect((await wache.pruefeGuthaben({ melder, jetzt: T + 2 * MIN })).status).toBe("im-rahmen");
    expect(melder).toHaveBeenCalledTimes(1);
  });

  test.each([
    [59, "im-rahmen"],
    [60, "gemeldet"],
    [61, "gemeldet"],
  ])("neue Ablehnung %i Minuten nach der Nachricht: %s", async (minuten, status) => {
    await wache.vermerkeAblehnung(LEER, T);
    await wache.pruefeGuthaben({ melder, jetzt: T });
    await wache.vermerkeAblehnung(LEER, T + minuten * MIN);
    expect((await wache.pruefeGuthaben({ melder, jetzt: T + minuten * MIN })).status).toBe(status);
  });

  test("nach dem Aufladen kommt auch Stunden spaeter nichts mehr", async () => {
    await wache.vermerkeAblehnung(LEER, T);
    await wache.pruefeGuthaben({ melder, jetzt: T });
    await wache.vermerkeAblehnung(LEER, T + 10 * MIN);
    expect((await wache.pruefeGuthaben({ melder, jetzt: T + 600 * MIN })).status).toBe("im-rahmen");
    expect(melder).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["meldet false", async () => false],
    [
      "wirft",
      async () => {
        throw new Error("ntfy weg");
      },
    ],
  ])("Versand %s: der naechste Lauf versucht es wieder", async (_name, kaputt) => {
    await wache.vermerkeAblehnung(LEER, T);
    expect((await wache.pruefeGuthaben({ melder: kaputt, jetzt: T })).status).toBe("nicht-zugestellt");
    expect((await wache.pruefeGuthaben({ melder, jetzt: T + 90 * MIN })).status).toBe("gemeldet");
  });

  test.each([
    ["2300", "Ausgabengrenze"],
    ["2302", "Zahlung"],
    ["2303", "enthaltene Nutzung"],
    ["2308", "Guthaben"],
    ["2307", "angehalten"],
    ["2311", "Ausgabengrenze"],
    ["2399", "Code 2399"],
    [null, "Code unbekannt"],
  ])("Code %s nennt die Ursache (%s)", (code, wort) => {
    expect(wache.baueMeldung(code)).toContain(wort);
  });

  test("fuenf Laeufe ohne Messung: erst Warnungen, dann eine Fehlerzeile", async () => {
    speicher.vor(() => {
      throw new Error("weg");
    });
    for (let i = 0; i < 4; i++) expect((await wache.pruefeGuthaben({ melder })).status).toBe("nicht-messbar");
    expect(fehler).not.toHaveBeenCalled();
    await wache.pruefeGuthaben({ melder });
    expect(fehler).toHaveBeenCalledTimes(1);
  });
});

/* Der ganze Weg: echte Pipeline, gestellt sind nur Bild und Antworten der KI. */
describe("von der Analyse bis zur Nachricht", () => {
  const karten = { interessen: { value: "Du magst Fussball." } };
  const profil = () => ({ categories: karten, ad_targeting: ["Lego"], manipulation_triggers: [], profileText: "x" });

  async function lauf(mistral) {
    jest.resetModules();
    jest.doMock("../queue-storage", () => ({
      loadImage: async () => ({ buffer: Buffer.from("x"), mimeType: "image/jpeg" }),
    }));
    jest.doMock("../mistral", () => mistral);
    const { runPipeline } = require("../job-pipelines");
    const frisch = require("../guthaben-wache");
    const ergebnis = await runPipeline({ id: "j", imagePath: "queue-uploads/x.jpg", lang: "de", exif: {} });
    const wacheStatus = (await frisch.pruefeGuthaben({ melder })).status;
    return { ergebnis, wacheStatus };
  }
  afterEach(() => {
    jest.dontMock("../queue-storage");
    jest.dontMock("../mistral");
    jest.resetModules();
  });

  test("Analyse mit 402: Fehlermeldung wie bisher, dazu die Nachricht", async () => {
    const { ergebnis, wacheStatus } = await lauf({
      runSingleLargeCall: async () => {
        throw Object.assign(new Error("Mistral HTTP 402"), LEER);
      },
    });
    expect(ergebnis.result.blockedReason).toBe("blocked.apiError");
    expect(wacheStatus).toBe("gemeldet");
    expect(melder.mock.calls[0][0]).toContain("Guthaben");
  });

  test.each([
    [402, "gemeldet"],
    [503, "im-rahmen"],
  ])("nur die Werbung scheitert mit %i: Ergebnis bleibt, Wache %s", async (status, erwartet) => {
    const { ergebnis, wacheStatus } = await lauf({
      runSingleLargeCall: async () => ({ normal: profil(), boost: profil() }),
      generateBeastAds: async (_b, _a, _l, messung) => {
        Object.assign(messung, { werbeAufruf: "fehler", werbeFehler: { status } });
        return null;
      },
    });
    expect(ergebnis.success).toBe(true);
    expect(ergebnis.kennzahlen).not.toHaveProperty("werbeFehler");
    expect(wacheStatus).toBe(erwartet);
  });
});
