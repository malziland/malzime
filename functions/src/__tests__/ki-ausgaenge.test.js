/**
 * ki-ausgaenge.test.js — jeder Ausgang der KI-Strecke mit allem, was dabei
 * geschieht: Anfragen, Wartezeiten, Live-Wellen und Protokollzeilen, in ihrer
 * Reihenfolge.
 *
 * Geschrieben am 22.12.2026 gegen den Code VOR dem Zerlegen von
 * runSingleLargeCall, callSingleLarge, generateBeastAds und
 * callMistralRawUnthrottled. Die Einzelregeln pruefen die Dateien mistral-*;
 * hier steht der Ablauf als Ganzes. Uhr und Netz sind nachgestellt.
 */
jest.mock("../betriebsprofil", () =>
  require("../test-satz").betriebsprofilMock({ ueberlastWarteMs: 1000, ueberlastVersuche: 2 })
);

const { setImmediate: naechsteRunde } = require("node:timers");
const betriebsprofil = require("../betriebsprofil");
const {
  runSingleLargeCall,
  generateBeastAds,
  setFetchForTest,
  _callMistralRaw,
  _callMistralRawUnthrottled,
  _setLiveIntervalMsForTest,
} = require("../mistral");
const { loadMuster, loadPrompts } = require("../i18n");
const { SATZ } = require("../test-satz");
const { _resetRateBucket } = require("../throttle");

const LARGE3 = "mistral-large-2512";
let ablauf;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "performance"] });
  process.env.MISTRAL_API_KEY = "schluessel";
  _resetRateBucket();
  ablauf = [];
  for (const art of ["log", "warn", "error"])
    jest.spyOn(console, art).mockImplementation((z) => ablauf.push([art, JSON.parse(z)]));
});
afterEach(() => {
  setFetchForTest(null);
  _setLiveIntervalMsForTest(null);
  betriebsprofil._setzeModell(null);
  delete process.env.MISTRAL_API_KEY;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/* ── Attrappen ─────────────────────────────────────────────────────────── */

const vorlage = () => JSON.parse(JSON.stringify(loadMuster("de")[0]));
const voll = () => JSON.stringify(vorlage());
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const abbruch = () => Object.assign(new Error("aborted"), { name: "AbortError" });
const abriss = (text = "terminated") =>
  Object.assign(new TypeError(text), { cause: { code: "UND_ERR_SOCKET", message: "other side closed" } });
const bisAbbruch = (signal) =>
  new Promise((_r, nein) => {
    if (signal.aborted) nein(abbruch());
    signal.addEventListener("abort", () => nein(abbruch()));
  });
const VERBRAUCH = { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 60 } };

const rumpf =
  (inhalt, { grund = "stop", ms = 0, usage = VERBRAUCH } = {}) =>
  async () => {
    await warte(ms);
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: inhalt }, finish_reason: grund }], usage }),
    };
  };
const status = (nr, { text = "{}", retryAfter = null } = {}) => {
  return async () => ({
    ok: false,
    status: nr,
    headers: { get: () => retryAfter },
    body: { cancel: async () => ablauf.push(["verworfen"]) },
    text: async () => text,
  });
};
/* Ein Strom: je Teil ein Stueck Text; zuletzt Ende, Fehler oder Stille. */
const strom =
  (teile, ende = "fertig") =>
  async (signal) => ({
    ok: true,
    status: 200,
    body: {
      getReader() {
        const rest = teile.map((t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
        if (ende === "fertig")
          rest.push(
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: VERBRAUCH })}\n\ndata: [DONE]\n\n`
          );
        return {
          async read() {
            if (rest.length) return { done: false, value: new TextEncoder().encode(rest.shift()) };
            if (ende === "fertig") return { done: true };
            if (ende === "stille") return bisAbbruch(signal);
            throw ende;
          },
        };
      },
    },
  });
const stille = () => async (signal) => bisAbbruch(signal);
const wirft = (err) => async () => {
  throw err;
};

/* Beantwortet die Anfragen der Reihe nach und haelt fest, was hinausging. */
let anfragen;
function ki(...antworten) {
  anfragen = [];
  setFetchForTest(async (url, init) => {
    anfragen.push({ url, init, body: JSON.parse(init.body) });
    ablauf.push(["anfrage", anfragen.length]);
    const start = Date.now();
    init.signal.addEventListener("abort", () => ablauf.push(["uhr", Date.now() - start]));
    const antwort = antworten.shift();
    if (!antwort) throw new Error("mehr Anfragen als erwartet");
    return antwort(init.signal);
  });
}
/* Laesst die nachgestellte Uhr laufen, bis das Versprechen erledigt ist. */
async function erledige(versprechen) {
  let offen = true;
  const ergebnis = versprechen
    .then(
      (wert) => ({ wert }),
      (fehler) => ({ fehler })
    )
    .finally(() => (offen = false));
  for (let i = 0; offen && i < 5000; i++) {
    await jest.advanceTimersByTimeAsync(1);
    if (offen) await new Promise((r) => naechsteRunde(r));
    if (offen && jest.getTimerCount() > 0) await jest.advanceTimersToNextTimerAsync();
  }
  if (offen) throw new Error("der Aufruf wurde nie fertig");
  const r = await ergebnis;
  expect(jest.getTimerCount()).toBe(0); /* keine Uhr bleibt stehen */
  return r;
}
const kurz = () => ablauf.map(([art, x]) => (x && x.step ? `${art}:${x.step}:${x.status ?? ""}` : [art, x].join(":")));
const zeile = (step, nr = 0) => ablauf.filter(([, x]) => x && x.step === step)[nr][1];

/* ── Netzschicht ───────────────────────────────────────────────────────── */

describe("Netzschicht: ein Aufruf", () => {
  const GRUND = { model: LARGE3, messages: [{ role: "user", content: "x" }], maxTokens: 7, temperature: 0.5 };
  const rufe = (mehr = {}) =>
    erledige(
      _callMistralRawUnthrottled({ ...GRUND, timeoutCapMs: 5000, ueberlastWartezeitenMs: [1000, 2000], ...mehr })
    );

  test("die Anfrage, Zeichen fuer Zeichen: ohne Zusaetze", async () => {
    ki(rumpf("ja"));
    await rufe();
    expect(anfragen[0].url).toBe("https://api.eu.mistral.ai/v1/chat/completions");
    expect(anfragen[0].init.method).toBe("POST");
    expect(anfragen[0].init.headers).toEqual({
      Authorization: "Bearer schluessel",
      "Content-Type": "application/json",
    });
    expect(anfragen[0].init.body).toBe(
      `{"model":"${LARGE3}","messages":[{"role":"user","content":"x"}],"max_tokens":7,"temperature":0.5}`
    );
  });

  test("die Anfrage, Zeichen fuer Zeichen: Strom, JSON-Form und Cache-Schluessel", async () => {
    ki(strom(["ja"]));
    await rufe({ onLiveText: () => {}, forceJSON: true, cacheKey: "k" });
    expect(anfragen[0].init.body).toBe(
      `{"model":"${LARGE3}","messages":[{"role":"user","content":"x"}],"max_tokens":7,"temperature":0.5,` +
        `"stream":true,"response_format":{"type":"json_object"},"prompt_cache_key":"k"}`
    );
  });

  test("die Anfrage fuer Nano: keine Temperatur, Nachdenken klein, festes Schema statt JSON-Form", async () => {
    ki(rumpf("ja"));
    await rufe({ model: "mistral-5-nano", forceJSON: true, antwortSchema: { name: "s" } });
    expect(anfragen[0].init.body).toBe(
      `{"model":"mistral-5-nano","messages":[{"role":"user","content":"x"}],"max_tokens":7,"reasoning_effort":"low",` +
        `"response_format":{"type":"json_schema","json_schema":{"name":"s"}}}`
    );
  });

  test("ohne Zugangsschluessel: das meldet er zuerst, ohne Anfrage", async () => {
    delete process.env.MISTRAL_API_KEY;
    ki();
    const { fehler } = await rufe({ timeoutCapMs: undefined });
    expect(fehler).toMatchObject({ code: "no_api_key", message: "MISTRAL_API_KEY_EU environment variable not set" });
    expect(anfragen).toEqual([]);
  });

  test("der EU-Schluessel geht dem anderen vor", async () => {
    process.env.MISTRAL_API_KEY_EU = "eu";
    ki(rumpf("ja"));
    await rufe();
    delete process.env.MISTRAL_API_KEY_EU;
    expect(anfragen[0].init.headers.Authorization).toBe("Bearer eu");
  });

  test.each([
    [{ timeoutCapMs: undefined }, /timeoutCapMs fehlt/],
    [{ timeoutCapMs: 0 }, /timeoutCapMs fehlt/],
    [{ timeoutCapMs: "5000" }, /timeoutCapMs fehlt/],
    [{ ueberlastWartezeitenMs: undefined }, /ueberlastWartezeitenMs fehlt/],
  ])("fehlt ein Pflichtwert (%j), geht keine Anfrage hinaus", async (mehr, meldung) => {
    ki();
    const { fehler } = await rufe(mehr);
    expect(fehler.message).toMatch(meldung);
    expect(anfragen).toEqual([]);
  });

  test("Antwort als Rumpf: alle Felder", async () => {
    ki(rumpf(" ja \n", { ms: 40 }));
    const { wert } = await rufe();
    expect(wert).toEqual({
      text: "ja",
      finishReason: "stop",
      promptTokens: 100,
      outputTokens: 20,
      cachedTokens: 60,
      httpMs: 40,
      wiederholungen: 0,
    });
  });

  test("Antwort als Strom: dieselben Felder", async () => {
    ki(strom([" j", "a \n"]));
    const { wert } = await rufe({ onLiveText: () => {} });
    expect(wert).toEqual({
      text: "ja",
      finishReason: "stop",
      promptTokens: 100,
      outputTokens: 20,
      cachedTokens: 60,
      httpMs: expect.any(Number),
      wiederholungen: 0,
    });
  });

  test.each([
    [{}, { text: "", finishReason: "unknown" }],
    [{ choices: [] }, { text: "", finishReason: "unknown" }],
    [{ choices: [{ message: { content: 5 } }] }, { text: "", finishReason: "unknown" }],
    [
      {
        choices: [
          {
            message: {
              content: [
                { type: "text", text: "a" },
                { type: "thinking", text: "GEDANKE" },
                { type: "text", text: "b" },
              ],
            },
          },
        ],
      },
      { text: "ab", finishReason: "unknown" },
    ],
  ])("ein Rumpf ohne die ueblichen Felder: %j", async (json, erwartet) => {
    ki(async () => ({ ok: true, status: 200, json: async () => json }));
    const { wert } = await rufe();
    expect(wert).toEqual({
      ...erwartet,
      promptTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      httpMs: 0,
      wiederholungen: 0,
    });
  });

  test("ein leeres Teil in der Inhaltsliste wird uebersprungen, der Rest zaehlt", async () => {
    ki(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: [null, { type: "text", text: "ja" }, 7] } }] }),
    }));
    const { wert, fehler } = await rufe();
    expect(fehler).toBeUndefined();
    expect(wert.text).toBe("ja");
  });

  test("ein Rumpf, der nur `null` ist, gilt als leere Antwort", async () => {
    ki(async () => ({ ok: true, status: 200, json: async () => null }));
    const { wert, fehler } = await rufe();
    expect(fehler).toBeUndefined();
    expect(wert).toMatchObject({ text: "", finishReason: "unknown", promptTokens: 0 });
  });

  test("im Strom zaehlen nur ganze, lesbare Datenzeilen; ein halber Umlaut wartet auf seinen Rest", async () => {
    const bytes = new TextEncoder().encode(
      ': Kommentar\n\nevent: x\ndata: {kaputt\ndata: null\ndata: 7\ndata:{"choices":[{"delta":{"content":"o"}}]}\ndata: {"choices":[{"delta":{"content":"ü"}}]}\ndata: {"usage":{"prompt_tokens":3}}\ndata: {"choices":[{"delta":{"content":"OHNE ZEILENENDE"}}]}'
    );
    const schnitt = bytes.indexOf(0xc3) + 1;
    const stuecke = [bytes.slice(0, schnitt), bytes.slice(schnitt)];
    ki(async () => ({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => (stuecke.length ? { done: false, value: stuecke.shift() } : { done: true }),
        }),
      },
    }));
    const { wert } = await rufe({ onLiveText: () => {} });
    expect(wert).toMatchObject({ text: "oü", finishReason: "unknown", promptTokens: 3, outputTokens: 0 });
  });

  test("jede Wiederholung: Rumpf verwerfen, Zeile schreiben, verdoppelt warten — das Restbudget schrumpft", async () => {
    ki(status(429), status(503, { retryAfter: "3" }), stille());
    const { fehler } = await rufe({ timeoutMs: 8000 });
    expect(fehler).toMatchObject({ code: "timeout", message: "Mistral request timeout after 4000ms" });
    expect(fehler.wiederholungen).toBeUndefined();
    expect(ablauf).toEqual([
      ["anfrage", 1],
      ["verworfen"],
      ["log", { step: "mistral-wiederholung", status: 429, versuch: 1, wartezeitMs: 1000, retryAfter: null }],
      ["anfrage", 2],
      ["verworfen"],
      ["log", { step: "mistral-wiederholung", status: 503, versuch: 2, wartezeitMs: 3000, retryAfter: 3 }],
      ["anfrage", 3],
      ["uhr", 4000],
    ]);
  });

  test("die Obergrenze gilt je Versuch, wenn mehr Budget da ist oder keines genannt wird", async () => {
    ki(stille());
    expect((await rufe({ timeoutMs: 60_000 })).fehler.message).toBe("Mistral request timeout after 5000ms");
    ki(stille());
    expect((await rufe()).fehler.message).toBe("Mistral request timeout after 5000ms");
  });

  test.each([
    [429, "Mistral 429 rate limited"],
    [502, "Mistral HTTP 502: voruebergehend nicht erreichbar"],
  ])("reicht das Restbudget nicht fuer die Pause (%i): aufgeben, ohne zu warten", async (nr, meldung) => {
    ki(status(nr));
    const { fehler } = await rufe({ timeoutMs: 1000 });
    expect(fehler).toMatchObject({ status: nr, message: meldung, wiederholungen: 0 });
    expect(kurz()).toEqual(["anfrage:1", "verworfen:", `log:mistral-wiederholung:${nr}`]);
    expect(ablauf[2][1].aufgegeben).toBe("restbudget reicht nicht");
  });

  test("bleibt es dabei: die letzte Ablehnung gilt, ihr Rumpf wird gelesen", async () => {
    ki(status(429), status(429), status(429, { text: '{"code":"1300"}' }));
    const { fehler } = await rufe();
    expect(fehler).toMatchObject({ status: 429, message: "Mistral HTTP 429 (Code 1300)", wiederholungen: 2 });
    expect(anfragen).toHaveLength(3);
  });

  test("ohne Wartezeiten im Satz gibt es keine Wiederholung", async () => {
    ki(status(429));
    const { fehler } = await rufe({ ueberlastWartezeitenMs: [] });
    expect(fehler).toMatchObject({ message: "Mistral HTTP 429", wiederholungen: 0 });
  });

  test("eine Fehlerantwort, deren Rumpf nicht lesbar ist, behaelt ihren Status", async () => {
    ki(async () => ({ ok: false, status: 400, text: async () => Promise.reject(new Error("weg")) }));
    const { fehler } = await rufe();
    expect(fehler).toMatchObject({ message: "Mistral HTTP 400", status: 400, wiederholungen: 0 });
  });

  describe("Fehler vor, im und nach dem Strom", () => {
    const anders = () => new Error("etwas anderes");
    const faelle = [
      ["fetch: Abriss", wirft(abriss("fetch failed")), {}, { verbindungsabbruch: true, teiltext: "" }],
      ["fetch: anderer Fehler", wirft(anders()), {}, { message: "etwas anderes" }],
      [
        "Strom: Abriss mit Teiltext",
        strom(["hal", "lo"], abriss()),
        { strom: 1 },
        { teiltext: "hallo", verbindungsabbruch: true },
      ],
      [
        "Strom: Abriss vor dem ersten Stueck",
        strom([], abriss()),
        { strom: 1 },
        { teiltext: "", verbindungsabbruch: true },
      ],
      ["Strom: Zeitgrenze mit Teiltext", strom(["hal"], "stille"), { strom: 1 }, { teiltext: "hal", code: "timeout" }],
      ["Strom: Zeitgrenze ohne Text", strom([], "stille"), { strom: 1 }, { teiltext: "", code: "timeout" }],
      ["Strom: anderer Fehler", strom(["hal"], anders()), { strom: 1 }, { message: "etwas anderes" }],
      [
        "Rumpf: Abriss",
        async () => ({ ok: true, status: 200, json: async () => Promise.reject(abriss()) }),
        {},
        { teiltext: "", verbindungsabbruch: true },
      ],
      [
        "Rumpf: kein JSON",
        async () => ({ ok: true, status: 200, json: async () => JSON.parse("GEHEIM") }),
        {},
        { message: "Mistral-Antwort ist kein lesbares JSON" },
      ],
      [
        "Rumpf: Zeitgrenze",
        async (signal) => ({ ok: true, status: 200, json: () => bisAbbruch(signal) }),
        {},
        { message: "Mistral request timeout after 5000ms", code: "timeout" },
      ],
    ];
    test.each(faelle)("%s", async (_name, antwort, { strom: mitStrom }, erwartet) => {
      ki(antwort);
      const { fehler } = await rufe(mitStrom ? { onLiveText: () => {} } : {});
      expect(fehler).toMatchObject(erwartet);
      if (!("teiltext" in erwartet)) expect(fehler).not.toHaveProperty("teiltext");
      if (!erwartet.verbindungsabbruch) expect(fehler).not.toHaveProperty("verbindungsabbruch");
      expect(anfragen).toHaveLength(1);
    });
  });

  test("die Live-Anzeige: hoechstens eine Welle je Takt, keine vor dem ersten Text, Fehler darin stoeren nie", async () => {
    const teile = ['{"stand', 'ard":{"profileText":"Du bist nett und', " freundlich und klug und", ' fleissig."}}'];
    const mitUhr = (abstand) => async () => {
      const s = await strom(teile)();
      const leser = s.body.getReader();
      return { ...s, body: { getReader: () => ({ read: async () => (await warte(abstand), leser.read()) }) } };
    };
    const wellen = [];
    const merke = (w) => wellen.push(w.standard);
    ki(mitUhr(10));
    await rufe({ onLiveText: merke });
    expect(wellen).toEqual([]); /* erste Welle: noch kein Text; danach ist der Takt von 2 s nie um */
    ki(mitUhr(1999));
    await rufe({ timeoutCapMs: 60_000, onLiveText: merke });
    /* 1999 ms Abstand: nur jedes zweite Stueck loest eine Welle aus */
    expect(wellen).toEqual(["Du bist nett und freundlich", "Du bist nett und freundlich und klug und fleissig."]);
    wellen.length = 0;
    ki(mitUhr(2000));
    await rufe({ timeoutCapMs: 60_000, onLiveText: merke });
    expect(wellen).toHaveLength(4);
    expect(wellen[2]).toBe("Du bist nett und freundlich und klug und fleissig.");

    const text = async (onLiveText) => {
      ki(mitUhr(2000));
      return (await rufe({ timeoutCapMs: 60_000, onLiveText })).wert.text;
    };
    const ganz = teile.join("");
    expect(
      await text(() => {
        throw new Error("Anzeige kaputt");
      })
    ).toBe(ganz);
    expect(await text(() => Promise.reject(new Error("Anzeige kaputt")))).toBe(ganz);
  });
});

describe("Netzschicht: mit Drossel und Einstellungssatz", () => {
  const AUFRUF = { model: LARGE3, messages: [], maxTokens: 1, temperature: 0 };

  test("ohne eigene Angaben gelten Zeitgrenze und Wartezeiten aus dem Satz", async () => {
    ki(status(429), status(429), stille());
    const { fehler } = await erledige(_callMistralRaw(AUFRUF));
    expect(fehler.message).toBe(`Mistral request timeout after ${SATZ.mistralTimeoutMs}ms`);
    expect(ablauf.filter(([a]) => a === "log").map(([, z]) => z.wartezeitMs)).toEqual([1000, 2000]);
  });

  test("eigene Angaben gehen vor; waitMs steht neben httpMs", async () => {
    ki(status(429), rumpf("ja", { ms: 30 }));
    const { wert } = await erledige(_callMistralRaw({ ...AUFRUF, timeoutCapMs: 77, ueberlastWartezeitenMs: [5] }));
    expect(ablauf[2][1].wartezeitMs).toBe(5);
    expect(wert).toMatchObject({ httpMs: 30, waitMs: 0, wiederholungen: 1 });
    ki(stille());
    const { fehler } = await erledige(_callMistralRaw({ ...AUFRUF, timeoutCapMs: 77 }));
    expect(fehler.message).toBe("Mistral request timeout after 77ms");
  });
});

/* ── Analyse ───────────────────────────────────────────────────────────── */

describe("Analyse-Aufruf", () => {
  const analysiere = (opts = {}, budget = () => 200_000, lang = "de") =>
    erledige(
      runSingleLargeCall(Buffer.from("bild"), "image/png", budget, lang, {
        musterIndex: 0,
        blocklistIndex: 0,
        ...opts,
      })
    );
  const DETAILS = "mistral-single-large-details";
  const OK = {
    step: DETAILS,
    profil: "test",
    model: LARGE3,
    attempt: "first",
    status: "ok",
    finishReason: "stop",
    promptTokens: 100,
    outputTokens: 20,
    cachedTokens: 60,
    repairStages: ["direct"],
  };
  const FEHLER = {
    severity: "WARNING",
    step: DETAILS,
    profil: "test",
    attempt: "first",
    status: "error",
    error: "Mistral HTTP 400",
    errorCode: null,
    ursache: null,
    wiederholungen: 0,
  };

  test("Erfolg: eine Anfrage, eine Zeile mit Einzelheiten, eine mit der Dauer", async () => {
    ki(rumpf(voll(), { ms: 25 }));
    const messung = {};
    const { wert } = await analysiere({ messung });
    expect(ablauf).toEqual([
      ["anfrage", 1],
      ["log", OK],
      ["log", { step: "mistral-single-large", httpMs: 25, waitMs: 0, wiederholungen: 0 }],
    ]);
    expect(wert.absage).toBe(false);
    expect(wert.normal.profileText).toBe(vorlage().standard.profileText);
    expect(wert.boost.profileText).toBe(vorlage().beast.profileText);
    expect(messung).toEqual({
      httpMs: 25,
      waitMs: 0,
      wiederholungen: 0,
      gemessen: true,
      modell: LARGE3,
      tokenEingabe: 100,
      tokenZwischenspeicher: 60,
      tokenAusgabe: 20,
      zusatzversuche: 0,
    });
  });

  test("der Auftrag: Anweisung vorn, dahinter Bild und Marken-Sperre", async () => {
    ki(rumpf(voll()));
    await analysiere();
    const { messages, ...rest } = anfragen[0].body;
    expect(rest).toEqual({
      model: LARGE3,
      max_tokens: SATZ.singleLargeMaxTokens,
      temperature: 0.5,
      response_format: { type: "json_object" },
      prompt_cache_key: "malzime-single-large-de",
    });
    expect(messages).toEqual([
      { role: "system", content: loadPrompts("de").singleLargePromptVarianten[0] },
      {
        role: "user",
        content: [
          { type: "image_url", image_url: `data:image/png;base64,${Buffer.from("bild").toString("base64")}` },
          { type: "text", text: require("../auftrag-wechsel").buildBrandBlocklistBlock("de", 0) },
        ],
      },
    ]);
  });

  test("ohne Bildart und Sprache: JPEG und Deutsch", async () => {
    ki(rumpf(voll()));
    await erledige(runSingleLargeCall(Buffer.from("b"), undefined, () => 1000, undefined));
    expect(anfragen[0].body.messages[1].content[0].image_url).toMatch(/^data:image\/jpeg;base64,/);
    expect(anfragen[0].body.prompt_cache_key).toBe("malzime-single-large-de");
  });

  test("Nano: eigener Auftrag, eigener Cache-Schluessel, festes Schema, eigene Antwortgrenze", async () => {
    betriebsprofil._setzeModell("mistral-5-nano");
    ki(rumpf(voll()));
    const messung = {};
    await analysiere({ messung }, undefined, "en");
    const { kurzauftragFuer } = require("../kurzauftrag");
    expect(anfragen[0].body).toMatchObject({
      model: "mistral-5-nano",
      max_tokens: 24_000,
      prompt_cache_key: "malzime-single-large-kurz-en",
      response_format: { type: "json_schema", json_schema: JSON.parse(JSON.stringify(kurzauftragFuer("en").schema)) },
    });
    expect(anfragen[0].body.messages[0].content).toBe(kurzauftragFuer("en").varianten[0]);
    expect(messung.modell).toBe("mistral-5-nano");
  });

  test("die Zeitgrenze ist die kleinere aus Budget, Satz und Modell", async () => {
    const grenze = Math.min(SATZ.singleLargeTimeoutMs, 300_000);
    ki(stille());
    expect((await analysiere({}, () => 10_000_000)).fehler.message).toBe(`Mistral request timeout after ${grenze}ms`);
    ki(stille());
    expect((await analysiere({}, () => 1234)).fehler.message).toBe("Mistral request timeout after 1234ms");
    ki(stille());
    expect((await analysiere({}, null)).fehler.message).toBe(`Mistral request timeout after ${grenze}ms`);
  });

  test("die vorangestellte Angabe sprengt die Laengengrenze einer Karte nicht: 800 Zeichen", async () => {
    const a = vorlage();
    a.hard_facts.herkunft = "Mitteleuropa";
    a.beast.categories.herkunft.value = `Nord. ${"x".repeat(794)}`;
    ki(rumpf(JSON.stringify(a)));
    const { herkunft } = (await analysiere()).wert.boost.categories;
    expect(herkunft.value).toBe(`Mitteleuropa. ${"x".repeat(786)}`);
  });

  test("HTTP-Fehler: eine Warnung, kein zweiter Versuch, der Fehler geht weiter", async () => {
    ki(status(400));
    const messung = {};
    const { fehler } = await analysiere({ messung });
    expect(fehler).toMatchObject({ message: "Mistral HTTP 400", status: 400 });
    expect(ablauf).toEqual([
      ["anfrage", 1],
      ["warn", FEHLER],
    ]);
    expect(messung).toMatchObject({ gemessen: false, zusatzversuche: 0, kiFehler: fehler });
  });

  test("Ueberlast bis zuletzt: der Fehler heisst rate_limit, die Wiederholungen zaehlen als zusaetzliche Versuche", async () => {
    ki(status(429), status(429), status(429));
    const messung = {};
    const { fehler } = await analysiere({ messung });
    expect(fehler).toMatchObject({ message: "Mistral rate limit exceeded", code: "rate_limit" });
    expect(zeile(DETAILS)).toEqual({ ...FEHLER, error: "Mistral HTTP 429", wiederholungen: 2 });
    expect(messung.zusatzversuche).toBe(2);
    expect(messung.kiFehler).toMatchObject({ status: 429 });
  });

  test("Wiederholungen vor dem Erfolg stehen in der Dauer-Zeile und in der Messung", async () => {
    ki(status(503), rumpf(voll(), { ms: 5 }));
    const messung = {};
    await analysiere({ messung });
    expect(zeile("mistral-single-large")).toEqual({
      step: "mistral-single-large",
      httpMs: 5,
      waitMs: 0,
      wiederholungen: 1,
    });
    expect(messung.zusatzversuche).toBe(1);
  });

  describe("Abriss", () => {
    test("vor der Antwort: Warnung, zweiter Versuch mit demselben Auftrag, eine Dauer-Zeile", async () => {
      ki(wirft(abriss("fetch failed")), rumpf(voll()));
      const messung = {};
      const { wert } = await analysiere({ messung });
      expect(wert.normal).not.toBeNull();
      expect(ablauf).toEqual([
        ["anfrage", 1],
        [
          "warn",
          {
            severity: "WARNING",
            step: DETAILS,
            profil: "test",
            attempt: "first",
            status: "abbruch-neuversuch",
            error: "fetch failed",
            ursache: { code: "UND_ERR_SOCKET", text: "other side closed" },
          },
        ],
        ["anfrage", 2],
        ["log", { ...OK, attempt: "neuversuch" }],
        ["log", expect.objectContaining({ step: "mistral-single-large" })],
      ]);
      expect(anfragen[1].init.body).toBe(anfragen[0].init.body);
      expect(messung.zusatzversuche).toBe(1);
    });

    test("zweimal: der zweite ist endgueltig, der Zeilenname wechselt", async () => {
      ki(wirft(abriss("fetch failed")), wirft(abriss("fetch failed")));
      const { fehler } = await analysiere();
      expect(fehler.message).toBe("fetch failed");
      expect(kurz()).toEqual(["anfrage:1", `warn:${DETAILS}:abbruch-neuversuch`, "anfrage:2", `warn:${DETAILS}:error`]);
      expect(zeile(DETAILS, 1)).toEqual({
        ...FEHLER,
        attempt: "neuversuch",
        error: "fetch failed",
        ursache: { code: "UND_ERR_SOCKET", text: "other side closed" },
        wiederholungen: null,
      });
    });

    test("im Strom: die Anzeige faengt sofort leer und mit Versuch 2 neu an", async () => {
      _setLiveIntervalMsForTest(0);
      const text = '{"standard":{"profileText":"Du bist nett."';
      ki(strom([text], abriss()), strom([voll()]));
      const { wert } = await analysiere({ onLiveText: (w) => ablauf.push(["welle", w.versuch, w.standard, w.beast]) });
      expect(wert.normal).not.toBeNull();
      const s = vorlage();
      expect(ablauf.filter(([a]) => a === "welle")).toEqual([
        ["welle", undefined, "Du bist nett.", null],
        ["welle", 2, "", null],
        ["welle", 2, s.standard.profileText, s.beast.profileText],
        ["welle", 2, s.standard.profileText, s.beast.profileText],
      ]);
      expect(kurz().slice(0, 6)).toEqual([
        "anfrage:1",
        "welle:",
        `log:single-large-rettung:nicht-rettbar`,
        `warn:${DETAILS}:abbruch-neuversuch`,
        "welle:2",
        "anfrage:2",
      ]);
      expect(anfragen.map((a) => a.body.stream)).toEqual([true, true]);
    });

    test("wirft die Anzeige beim Neubeginn, laeuft der zweite Versuch trotzdem", async () => {
      ki(strom([], abriss()), strom([voll()]));
      const { wert } = await analysiere({
        onLiveText: () => {
          throw new Error("Anzeige kaputt");
        },
      });
      expect(wert.normal).not.toBeNull();
    });
  });

  describe("Rettung aus Teiltext", () => {
    const nurKarten = () => {
      const { standard, ...oben } = vorlage();
      return JSON.stringify({ ...oben, beast: undefined, standard: { categories: standard.categories } }).slice(0, -2);
    };
    const mitStrom = { onLiveText: () => {} };

    test("fast fertig: gerettet, ohne Warnung, ohne zweite Anfrage und ohne Dauer-Zeile", async () => {
      const teil = voll().slice(0, -2);
      ki(strom([teil], "stille"));
      const messung = {};
      const { wert } = await analysiere({ ...mitStrom, messung }, () => 50_000);
      expect(wert.boost.profileText).toBe(vorlage().beast.profileText);
      expect(ablauf).toEqual([
        ["anfrage", 1],
        ["uhr", 50_000],
        [
          "log",
          {
            step: "single-large-rettung",
            attempt: "first",
            status: "gerettet",
            teiltextZeichen: teil.length,
            repairStages: ["direct-failed:SyntaxError", "truncation-recovery"],
          },
        ],
      ]);
      expect(messung).not.toHaveProperty("kiFehler");
      expect(messung.gemessen).toBe(false);
    });

    test("nur Karten, und es folgt ein zweiter Versuch: der ist der bessere Weg", async () => {
      ki(strom([nurKarten()], abriss()), strom([voll()]));
      await analysiere(mitStrom);
      expect(zeile("single-large-rettung").status).toBe("nicht-rettbar");
      expect(anfragen).toHaveLength(2);
    });

    test("nur Karten im zweiten Versuch: gerettet, die Nachfrage holt den Rest", async () => {
      ki(strom([], abriss()), strom([nurKarten()], abriss()), rumpf(voll()));
      const { wert } = await analysiere(mitStrom);
      expect(zeile("single-large-rettung")).toMatchObject({ status: "gerettet", attempt: "neuversuch" });
      expect(anfragen).toHaveLength(3);
      expect(anfragen[2].body.stream).toBeUndefined();
      expect(wert.boost.profileText).toBe(vorlage().beast.profileText);
    });

    test("nur Karten, Zeitgrenze, Large 3: kein zweiter Versuch vorgesehen, also gerettet", async () => {
      ki(strom([nurKarten()], "stille"), rumpf(voll()));
      await analysiere(mitStrom);
      expect(zeile("single-large-rettung")).toMatchObject({ status: "gerettet", attempt: "first" });
    });

    test.each([
      [59_999, 1],
      [60_000, 2],
    ])("Large 4, Zeitgrenze, danach noch %i ms Budget: %i Anfragen", async (rest, zahl) => {
      betriebsprofil._setzeModell("mistral-large-4");
      const budgets = [100_000];
      ki(strom([nurKarten()], "stille"), strom([voll()]), rumpf(voll()));
      const { wert } = await analysiere(mitStrom, () => budgets.shift() ?? rest);
      expect(zeile("single-large-rettung").status).toBe(zahl === 1 ? "gerettet" : "nicht-rettbar");
      expect(kurz().includes(`warn:${DETAILS}:abbruch-neuversuch`)).toBe(zahl === 2);
      expect(zeile(DETAILS, 1).attempt).toBe(zahl === 2 ? "neuversuch" : "retry");
      expect(wert.normal).not.toBeNull();
    });
  });

  describe("nichts Lesbares", () => {
    test("leer, dann gut: ein zweiter Versuch, Dauer und Textmenge zusammengezaehlt", async () => {
      ki(rumpf("", { ms: 3 }), rumpf(voll(), { ms: 4 }));
      const messung = {};
      const { wert } = await analysiere({ messung });
      expect(wert.normal).not.toBeNull();
      expect(ablauf).toEqual([
        ["anfrage", 1],
        ["log", { ...OK, status: "parse-failed", repairStages: ["none:Error"] }],
        ["anfrage", 2],
        ["log", { ...OK, attempt: "neuversuch" }],
        ["log", { step: "mistral-single-large", httpMs: 7, waitMs: 0, wiederholungen: 0 }],
      ]);
      expect(messung).toMatchObject({ tokenEingabe: 200, tokenAusgabe: 40, zusatzversuche: 1 });
    });

    test("die Wartezeit in der eigenen Drossel zaehlt getrennt von der Dauer der KI", async () => {
      const { werte } = await betriebsprofil.geltendeWerte();
      jest.spyOn(Math, "random").mockReturnValue(0);
      werte.tokenAbstandGrossMs = 500;
      ki(rumpf("", { ms: 100 }), rumpf(voll(), { ms: 100 }));
      await analysiere();
      werte.tokenAbstandGrossMs = 0;
      expect(zeile("mistral-single-large")).toMatchObject({ httpMs: 200, waitMs: 400 });
    });

    test("zweimal leer: kein Profil, keine Nachfrage, keine Absage", async () => {
      ki(rumpf(""), rumpf(""));
      const { wert } = await analysiere();
      expect(wert).toEqual({ normal: null, boost: null, subject: "", visibleText: "", absage: false });
      expect(anfragen).toHaveLength(2);
    });

    test("eine Absage im ersten Versuch gilt weiter, wenn der zweite nichts bringt", async () => {
      ki(rumpf("Das kann ich leider nicht tun."), rumpf(""));
      expect((await analysiere()).wert.absage).toBe(true);
    });

    /* Am Motiv haengt der Tier-Weg (job-pipelines.js): Er braucht kein Profil. */
    test("Absage ohne Profile: Motiv und lesbarer Text bleiben erhalten", async () => {
      const nurMotiv = JSON.stringify({ subject: "animal", visible_text: "REX" });
      ki(rumpf(nurMotiv), rumpf(nurMotiv));
      const { wert } = await analysiere();
      expect(wert).toMatchObject({ absage: true, subject: "ANIMAL", visibleText: "REX" });
    });
  });

  describe("Nachfrage nach fehlenden Karten", () => {
    const lueckenhaft = () => {
      const a = vorlage();
      delete a.standard.categories.bildung;
      delete a.beast.categories.kaufkraft;
      return JSON.stringify(a);
    };

    test("eine Nachfrage ohne Strom, der Hinweis steht hinter der Marken-Sperre", async () => {
      ki(strom([lueckenhaft()]), rumpf(voll()));
      const messung = {};
      const { wert } = await analysiere({ messung, onLiveText: () => {} });
      expect(kurz()).toEqual([
        "anfrage:1",
        `log:${DETAILS}:ok`,
        `log:${DETAILS}:incomplete-retry`,
        "anfrage:2",
        `log:${DETAILS}:ok`,
        "log:mistral-single-large:",
      ]);
      expect(zeile(DETAILS, 1)).toEqual({
        step: DETAILS,
        status: "incomplete-retry",
        missingStandard: ["bildung"],
        missingBeast: ["kaufkraft"],
      });
      expect(zeile(DETAILS, 2).attempt).toBe("retry");
      const [erste, zweite] = anfragen.map((a) => a.body);
      const erwartet = JSON.parse(JSON.stringify(erste));
      delete erwartet.stream;
      erwartet.messages[1].content[1].text += loadPrompts("de").nachfrageHinweis({
        standard: ["bildung"],
        beast: ["kaufkraft"],
      });
      expect(zweite).toEqual(erwartet);
      expect(wert.normal.categories.bildung.value).toBe(vorlage().standard.categories.bildung.value);
      expect(messung.zusatzversuche).toBe(1);
    });

    test("scheitert sie, bleibt das Ergebnis; zwei Zeilen sagen es, die Dauer zaehlt nur die Antwort", async () => {
      ki(rumpf(lueckenhaft(), { ms: 9 }), status(400));
      const messung = {};
      const { wert } = await analysiere({ messung });
      expect(ablauf.slice(4)).toEqual([
        ["warn", { ...FEHLER, attempt: "retry", status: "nachfrage-gescheitert" }],
        ["log", { step: DETAILS, status: "incomplete-retry-failed", error: "Mistral HTTP 400" }],
        ["log", { step: "mistral-single-large", httpMs: 9, waitMs: 0, wiederholungen: 0 }],
      ]);
      expect(wert.normal.categories.bildung).toBeUndefined();
      expect(messung.kiFehler).toMatchObject({ status: 400 });
    });

    test("reisst sie ab, wird nicht noch einmal gefragt", async () => {
      ki(rumpf(lueckenhaft()), wirft(abriss()));
      const { wert } = await analysiere();
      expect(wert.normal).not.toBeNull();
      expect(anfragen).toHaveLength(2);
      expect(zeile(DETAILS, 2).status).toBe("nachfrage-gescheitert");
    });
  });

  test("bricht der Satz mitten in der Analyse weg, steht kein Profil in der Warnung", async () => {
    const echt = betriebsprofil.geltendeWerte;
    let mal = 0;
    betriebsprofil.geltendeWerte = async () => (++mal === 1 ? echt() : { werte: null, grund: "weg" });
    /* mistral-http.js hat die Funktion beim Laden gebunden: frisch laden. */
    let frisch;
    jest.isolateModules(() => {
      jest.doMock("../betriebsprofil", () => betriebsprofil);
      frisch = require("../mistral");
    });
    const { fehler } = await erledige(frisch.runSingleLargeCall(Buffer.from("b"), "image/png", () => 1000, "de"));
    betriebsprofil.geltendeWerte = echt;
    expect(fehler).toMatchObject({ code: "config_missing", message: "Betriebswerte fehlen: weg" });
    expect(ablauf).toEqual([
      [
        "warn",
        {
          ...FEHLER,
          profil: null,
          error: "Betriebswerte fehlen: weg",
          errorCode: "config_missing",
          wiederholungen: null,
        },
      ],
    ]);
  });
});

/* ── Beast-Werbung ─────────────────────────────────────────────────────── */

describe("Werbe-Aufruf", () => {
  const profil = () => vorlage().beast;
  const wirb = (
    messung = { modell: LARGE3 },
    alter = { alterText: "~38" },
    p = profil(),
    standardAds = ["Buch", "<b>"]
  ) => erledige(generateBeastAds(p, standardAds, "de", messung, alter));

  test("die Anfrage: Auftrag, Profil als Daten, Grenzen und Cache-Schluessel", async () => {
    ki(rumpf('{"ad_targeting":["A"]}'));
    const p = profil();
    p.profileText = `<x>${"y".repeat(900)}`;
    await wirb(undefined, undefined, p);
    const esc = require("../mistral-antwort").escapeXml;
    const c = p.categories;
    expect(anfragen[0].body).toEqual({
      model: LARGE3,
      messages: [
        { role: "system", content: loadPrompts("de").beastAdsSystem },
        {
          role: "user",
          content: loadPrompts("de").beastAdsUser({
            alter: esc(c.alter_geschlecht.value),
            verletzlichkeit: esc(c.verletzlichkeit.value),
            gesundheit: esc(c.gesundheit.value),
            kaufkraft: esc(c.kaufkraft.value),
            profileText: `&lt;x&gt;${"y".repeat(697)}`,
            standardAds: "Buch, &lt;b&gt;",
          }),
        },
      ],
      max_tokens: 600,
      temperature: 0.5,
      response_format: { type: "json_object" },
      prompt_cache_key: "malzime-beast-ads-de",
    });
  });

  test("fehlende Karten, Texte und Listen werden zu leeren Angaben", async () => {
    ki(rumpf('{"ad_targeting":["A"]}'));
    await wirb(undefined, undefined, { categories: {} }, null);
    expect(anfragen[0].body.messages[1].content).toBe(
      loadPrompts("de").beastAdsUser({
        alter: "",
        verletzlichkeit: "",
        gesundheit: "",
        kaufkraft: "",
        profileText: "",
        standardAds: "",
      })
    );
  });

  test.each([
    [{ alterText: "~38" }, "beastAdsSystem"],
    [{ alterText: "~14" }, "beastAdsSystem"],
    [{ alterText: "~13" }, "beastAdsSystemKind"],
    [{ alterText: "~38", alterUnlesbar: true }, "beastAdsSystemKind"],
    [{ alterText: "weiblich" }, "beastAdsSystemKind"],
    [undefined, "beastAdsSystemKind"],
  ])("Alter %j: Auftrag %s", async (alter, auftrag) => {
    ki(rumpf('{"ad_targeting":["A"]}'));
    await erledige(generateBeastAds(profil(), [], "de", null, alter));
    expect(anfragen[0].body.messages[0].content).toBe(loadPrompts("de")[auftrag]);
  });

  test("Nano aus der Messung: festes Schema und eigene Textgrenze; ohne Messung gilt der Satz", async () => {
    ki(rumpf('{"ad_targeting":["A"]}'), rumpf('{"ad_targeting":["A"]}'));
    await wirb({ modell: "mistral-5-nano" });
    const { WERBE_SCHEMA } = require("../kurzauftrag");
    expect(anfragen[0].body).toMatchObject({
      model: "mistral-5-nano",
      max_tokens: 8000,
      response_format: { type: "json_schema", json_schema: JSON.parse(JSON.stringify(WERBE_SCHEMA)) },
    });
    betriebsprofil._setzeModell("mistral-large-4");
    await wirb(null);
    expect(anfragen[1].body.model).toBe("mistral-large-4");
  });

  test("Erfolg: Liste ohne Absagen, eine Zeile, Ergebnis in der Messung", async () => {
    ki(status(503), rumpf('{"ad_targeting":["A","Tut mir leid","B"]}', { ms: 12 }));
    const messung = { modell: LARGE3 };
    expect((await wirb(messung)).wert).toEqual(["A", "B"]);
    expect(ablauf.slice(4)).toEqual([
      [
        "log",
        {
          step: "mistral-beast-ads",
          model: LARGE3,
          status: "ok",
          count: 2,
          promptTokens: 100,
          outputTokens: 20,
          cachedTokens: 60,
          httpMs: 12,
          wiederholungen: 1,
        },
      ],
    ]);
    expect(messung).toEqual({
      modell: LARGE3,
      werbeAufruf: "ok",
      tokenEingabe: 100,
      tokenZwischenspeicher: 60,
      tokenAusgabe: 20,
      zusatzversuche: 1,
    });
  });

  test.each([["{}"], [""], ['{"ad_targeting":["Tut mir leid"]}']])(
    "nichts Brauchbares (%s): leer, kein Alarm",
    async (text) => {
      ki(rumpf(text));
      const messung = { modell: LARGE3 };
      expect((await wirb(messung)).wert).toBeNull();
      expect(messung.werbeAufruf).toBe("leer");
      expect(zeile("mistral-beast-ads")).toMatchObject({ status: "empty", count: 0 });
      expect(anfragen).toHaveLength(1);
    }
  );

  test.each([
    ["Zeitgrenze", stille(), "warn", "WARNING", "aussetzer", "Mistral request timeout after 30000ms", null],
    [
      "Abriss",
      wirft(abriss()),
      "warn",
      "WARNING",
      "aussetzer",
      "terminated",
      { code: "UND_ERR_SOCKET", text: "other side closed" },
    ],
    ["HTTP 400", status(400), "error", "ERROR", "fehler", "Mistral HTTP 400", null],
  ])(
    "%s: keine Liste, eine Zeile, der Grund in der Messung",
    async (_n, antwort, art, severity, ergebnis, error, ursache) => {
      ki(antwort);
      const messung = { modell: LARGE3 };
      expect((await wirb(messung)).wert).toBeNull();
      expect(ablauf.at(-1)).toEqual([
        art,
        { severity, alert: "beast-ads-failed", step: "mistral-beast-ads", status: "failed", error, ursache },
      ]);
      expect(messung).toMatchObject({ werbeAufruf: ergebnis, werbeFehler: { message: error } });
      ki(antwort);
      expect((await wirb(null)).wert).toBeNull();
    }
  );

  test("ohne Beast-Profil: keine Anfrage", async () => {
    ki();
    expect((await wirb(undefined, undefined, null)).wert).toBeNull();
    expect((await wirb(undefined, undefined, { profileText: "x" })).wert).toBeNull();
    expect(ablauf).toEqual([]);
  });
});
