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
    /* Nur ein Lesezugriff, keine Transaktion: Das laeuft jede Minute. */
    expect(speicher.protokoll.map((z) => z.art)).toEqual(["get"]);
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

  test("nicht zugestellt: neuer Versuch nach der Reservierung, nicht jede Minute", async () => {
    const taub = jest.fn(async () => false);
    await wache.vermerkeAblehnung(LEER, T);
    const lauf = async (minute) => (await wache.pruefeGuthaben({ melder: taub, jetzt: T + minute * MIN })).status;
    expect(await lauf(0)).toBe("nicht-zugestellt");
    expect(await lauf(1)).toBe("reserviert");
    expect(await lauf(4)).toBe("reserviert");
    expect(await lauf(5)).toBe("nicht-zugestellt");
    expect(taub).toHaveBeenCalledTimes(2);
  });

  test("Reservierung scheitert: keine Flut von Nachrichten, sondern eine Fehlerzeile nach fuenf Laeufen", async () => {
    await wache.vermerkeAblehnung(LEER, T);
    speicher.vor(({ art }) => {
      if (art === "transaktion") throw new Error("schreiben gestoert");
    });
    for (let i = 0; i < 5; i++) await wache.pruefeGuthaben({ melder, jetzt: T + i * MIN });
    expect(melder).not.toHaveBeenCalled();
    expect(fehler).toHaveBeenCalledTimes(1);
  });

  test("nur die Marke nach dem Versand scheitert: naechste Nachricht erst nach der Reservierung", async () => {
    await wache.vermerkeAblehnung(LEER, T);
    speicher.vor(({ art, daten }) => {
      if (art === "set" && daten && "letzteMeldung" in daten) throw new Error("schreiben gestoert");
    });
    for (let i = 0; i < 5; i++) await wache.pruefeGuthaben({ melder, jetzt: T + i * MIN });
    expect(melder).toHaveBeenCalledTimes(1);
    /* Haelt die Stoerung an: alle fuenf Minuten, ab der fuenften mit Fehlerzeile. */
    for (let i = 5; i < 21; i++) await wache.pruefeGuthaben({ melder, jetzt: T + i * MIN });
    expect(melder).toHaveBeenCalledTimes(5);
    expect(fehler).toHaveBeenCalledTimes(1);
  });

  test("haengende Datenbank: beide Haelften geben nach fuenf Sekunden auf", async () => {
    jest.useFakeTimers();
    try {
      speicher.vor(() => new Promise(() => {}));
      const vermerk = wache.vermerkeAblehnung(LEER, T);
      const durchgang = wache.pruefeGuthaben({ melder, jetzt: T });
      await jest.advanceTimersByTimeAsync(5000);
      expect(await vermerk).toBe(false);
      expect((await durchgang).status).toBe("nicht-messbar");
    } finally {
      jest.useRealTimers();
    }
  });

  test.each([
    ["2300", "Ausgabengrenze"],
    ["2302", "Zahlung"],
    ["2303", "enthaltene Nutzung"],
    ["2308", "Guthaben"],
    ["2305", "inaktiv"],
    ["2307", "angehalten"],
    ["2314", "Tarif"],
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

/* P5-K12: Kam der Push lange nicht hinaus, war das Guthaben oft schon wieder da. */
describe("veraltete Ablehnung", () => {
  const TAG = 24 * 60 * MIN;
  test.each([
    [TAG - MIN, 1],
    [TAG, 1],
    [TAG + MIN, 0],
  ])("letzte Ablehnung vor %i ms: %i Nachrichten", async (alter, anzahl) => {
    await wache.vermerkeAblehnung(LEER, T - alter);
    await wache.pruefeGuthaben({ melder, jetzt: T });
    expect(melder).toHaveBeenCalledTimes(anzahl);
  });

  test("die Nachricht nennt den Zeitpunkt in Wiener Zeit", async () => {
    await wache.vermerkeAblehnung(LEER, T);
    await wache.pruefeGuthaben({ melder, jetzt: T });
    expect(melder.mock.calls[0][0]).toContain("Letzte Ablehnung: 11.01. 09:00 (Wiener Zeit).");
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

  /* Mit dem echten mistral.js: Nur hier zeigt sich, dass der Fehler aus der
     Netzschicht unveraendert bis zur Wache kommt. `antworten` sind die
     Antworten der KI der Reihe nach; die letzte gilt weiter. */
  async function laufEcht(...antworten) {
    jest.resetModules();
    jest.doMock("../queue-storage", () => ({
      loadImage: async () => ({ buffer: Buffer.from("x"), mimeType: "image/jpeg" }),
    }));
    const mistral = require("../mistral");
    const drossel = require("../throttle");
    drossel._setRateIntervalMs(0);
    drossel._resetRateBucket();
    const vorher = process.env.MISTRAL_API_KEY;
    process.env.MISTRAL_API_KEY = "test";
    let n = 0;
    mistral.setFetchForTest(async () => {
      const inhalt = antworten[Math.min(n++, antworten.length - 1)];
      if (inhalt === "leer") return { ok: false, status: 402, text: async () => '{"code":"2308"}' };
      const text = JSON.stringify(inhalt);
      const zeile = { choices: [{ delta: { content: text }, finish_reason: "stop" }], usage: {} };
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: text }, finish_reason: "stop" }], usage: {} }),
        body: new globalThis.Response(`data: ${JSON.stringify(zeile)}\n\ndata: [DONE]\n\n`).body,
      };
    });
    try {
      const { runPipeline } = require("../job-pipelines");
      const frisch = require("../guthaben-wache");
      const ergebnis = await runPipeline({ id: "j", imagePath: "queue-uploads/x.jpg", lang: "de", exif: {} });
      return { ergebnis, aufrufe: n, wacheStatus: (await frisch.pruefeGuthaben({ melder })).status };
    } finally {
      if (vorher === undefined) delete process.env.MISTRAL_API_KEY;
      else process.env.MISTRAL_API_KEY = vorher;
      mistral.setFetchForTest(null);
    }
  }
  const { REQUIRED_CARDS } = require("../mistral-antwort");
  const modus = () => ({
    profileText: "Du wirkst ruhig.",
    categories: Object.fromEntries(REQUIRED_CARDS.map((k) => [k, { label: k, value: `Karte ${k}`, confidence: 0.8 }])),
  });
  const volleAntwort = () => ({
    hard_facts: { alter_geschlecht: "weiblich, ~40 Jahre alt (Spanne 38-45)" },
    ad_targeting: ["Lego"],
    manipulation_triggers: ["x"],
    standard: modus(),
    beast: modus(),
  });
  const ohneBeast = () => ({ ...volleAntwort(), beast: undefined });

  test("echter Weg: der Analyse-Aufruf scheitert mit 402", async () => {
    const r = await laufEcht("leer");
    expect(r.ergebnis.success).toBe(false);
    expect(r.wacheStatus).toBe("gemeldet");
  });

  test("echter Weg: nur die Werbung scheitert mit 402", async () => {
    const r = await laufEcht(volleAntwort(), "leer");
    expect(r).toMatchObject({ aufrufe: 2, wacheStatus: "gemeldet" });
    expect(r.ergebnis.success).toBe(true);
  });

  test("echter Weg: die Nachfrage nach fehlenden Karten scheitert mit 402, die Werbung nicht", async () => {
    const r = await laufEcht(ohneBeast(), "leer", { ad_targeting: ["A", "B"] });
    expect(r.ergebnis.success).toBe(true);
    expect(r.aufrufe).toBeGreaterThanOrEqual(2);
    expect(r.wacheStatus).toBe("gemeldet");
  });

  test("echter Weg: gelingt alles, meldet niemand", async () => {
    const r = await laufEcht(volleAntwort(), { ad_targeting: ["A", "B"] });
    expect(r).toMatchObject({ aufrufe: 2, wacheStatus: "im-rahmen" });
  });
});
