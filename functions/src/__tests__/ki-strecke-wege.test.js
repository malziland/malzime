/**
 * Wege der KI-Strecke, die bis 21.12.2026 kein Test absicherte (P3-K07): Jeder
 * liess sich ausbauen, ohne dass etwas rot wurde. Hier je Weg ein Test, wo
 * moeglich durch runPipeline.
 */
jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
jest.mock("../queue-storage", () => ({
  loadImage: async () => ({ buffer: Buffer.from("x"), mimeType: "image/jpeg" }),
}));
jest.mock("../jobs", () => ({ setLiveText: jest.fn(async () => {}) }));
jest.mock("../guthaben-wache", () => ({ vermerkeAblehnung: async () => {} }));
jest.mock("../feature-flags", () => ({ isBeastAdsCallEnabled: async () => true }));

const { runSingleLargeCall, setFetchForTest, _callMistralRawUnthrottled } = require("../mistral");
const { runPipeline } = require("../job-pipelines");
const { applyMinorSafety } = require("../minor-safety");
const { loadMuster, loadPrompts } = require("../i18n");
const { _setRateIntervalMs, _resetRateBucket } = require("../throttle");

let zeilen;
beforeEach(() => {
  process.env.MISTRAL_API_KEY = "test";
  _setRateIntervalMs(0);
  _resetRateBucket();
  zeilen = [];
  for (const art of ["log", "warn", "error"])
    jest.spyOn(console, art).mockImplementation((z) => zeilen.push(String(z)));
});
afterEach(() => {
  setFetchForTest(null);
  _setRateIntervalMs(1000);
  jest.restoreAllMocks();
});

const vorlage = () => JSON.parse(JSON.stringify(loadMuster("de")[0]));
const HTTP400 = () => ({ ok: false, status: 400, text: async () => "{}" });
const strom = (roh) => ({
  ok: true,
  status: 200,
  body: new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode(roh));
      c.close();
    },
  }),
});
const alsStrom = (inhalt) => strom(`data: ${JSON.stringify({ choices: [{ delta: { content: inhalt } }] })}\n\n`);
const alsRumpf = (inhalt) => ({
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message: { content: inhalt }, finish_reason: "stop" }], usage: {} }),
});

/* analyse(n) beantwortet den n-ten Aufruf mit Bild, werbung() den ohne. */
function ki(analyse, werbung = HTTP400) {
  const anfragen = { analyse: [], werbung: [] };
  setFetchForTest(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!init.body.includes("image_url")) {
      anfragen.werbung.push(body);
      return werbung();
    }
    anfragen.analyse.push(body);
    const a = analyse(anfragen.analyse.length);
    return typeof a === "string" ? (body.stream ? alsStrom(a) : alsRumpf(a)) : a;
  });
  return anfragen;
}
const lauf = () => runPipeline({ id: "j", lang: "de", imagePath: "p" });
const analysiere = () => runSingleLargeCall(Buffer.from("x"), "image/jpeg", () => 60000, "de");
const schritte = (step) => zeilen.filter((z) => z.includes(`"step":"${step}"`)).map((z) => JSON.parse(z));

test("faellt der Werbe-Aufruf aus, steht keine Absage der KI als Werbung da", async () => {
  const a = vorlage();
  a.beast.ad_targeting = ["Ich kann diese Anfrage nicht erfüllen.", "Buch"];
  a.standard.ad_targeting = ["Tut mir leid", "Fahrrad"];
  ki(() => JSON.stringify(a));
  const { result } = await lauf();
  expect(result.profiles.boost.ad_targeting).toEqual(["Buch"]);
  expect(result.profiles.normal.ad_targeting).toEqual(["Fahrrad"]);
});

test.each([
  ["männlich, ~38 (Spanne 35-42)", "beastAdsSystem"],
  ["männlich, ~12 (Spanne 11-13)", "beastAdsSystemKind"],
])("der Werbe-Aufruf bekommt das Alter: %s -> %s", async (alter, auftrag) => {
  const a = vorlage();
  a.hard_facts.alter_geschlecht = alter;
  const anfragen = ki(() => JSON.stringify(a));
  await lauf();
  expect(anfragen.werbung).toHaveLength(1);
  expect(anfragen.werbung[0].messages[0].content).toBe(loadPrompts("de")[auftrag]);
});

test("die Dauer des Werbe-Aufrufs zaehlt zur Dauer der KI", async () => {
  ki(
    () => JSON.stringify(vorlage()),
    () => new Promise((r) => setTimeout(() => r(HTTP400()), 120))
  );
  const { kennzahlen } = await lauf();
  expect(kennzahlen.kiMs).toBeGreaterThanOrEqual(110);
});

test("fehlen die Betriebswerte erst im KI-Aufruf, steht genau das da", async () => {
  const mistral = require("../mistral");
  jest
    .spyOn(mistral, "runSingleLargeCall")
    .mockRejectedValue(Object.assign(new Error("Betriebswerte fehlen"), { code: "config_missing" }));
  const { result } = await lauf();
  expect(result.blockedReason).toBe("blocked.configMissing");
});

describe("30-Tage-Zeile der KI-Dauer", () => {
  test("keine, wenn die KI nie geantwortet hat", async () => {
    ki((n) => (n ? HTTP400() : null));
    await analysiere().catch(() => {});
    expect(schritte("mistral-single-large")).toEqual([]);
  });
  test("keine, wenn nur Teiltext eines abgebrochenen Aufrufs gerettet wurde", async () => {
    const fast = JSON.stringify(vorlage()).slice(0, -2);
    const roh = `data: ${JSON.stringify({ choices: [{ delta: { content: fast } }] })}\n\n`;
    ki(() => strom(`${roh}data: {"object":"error","code":"1000"}\n\n`));
    const r = await runSingleLargeCall(Buffer.from("x"), "image/jpeg", () => 60000, "de", { onLiveText: () => {} });
    expect(r.normal).not.toBeNull();
    expect(schritte("mistral-single-large")).toEqual([]);
  });
  test("genau eine, wenn sie geantwortet hat", async () => {
    ki(() => JSON.stringify(vorlage()));
    await analysiere();
    expect(schritte("mistral-single-large")).toHaveLength(1);
  });
});

test("scheitert die Nachfrage, steht es im Protokoll, und das Ergebnis bleibt", async () => {
  const a = vorlage();
  delete a.beast.categories.bildung;
  ki((n) => (n === 1 ? JSON.stringify(a) : HTTP400()));
  const r = await analysiere();
  expect(r.boost.categories.einkommen.value).toBeTruthy();
  expect(schritte("mistral-single-large-details").map((z) => z.status)).toContain("incomplete-retry-failed");
});

test("Laengengrenzen: Altersanker 120, Herkunft an der Wortgrenze, Motiv 20, sichtbarer Text 500", async () => {
  const a = vorlage();
  const lang =
    "vermutlich südosteuropäisch oder westasiatisch, mit Merkmalen, die ebenso gut zu Menschen aus dem östlichen Mittelmeerraum passen könnten";
  a.hard_facts.alter_geschlecht = `weiblich, ~38 ${"x".repeat(400)}`;
  a.hard_facts.herkunft = lang;
  a.standard.categories.herkunft.value = "Mitteleuropa. Deine Haut wirkt hell.";
  a.standard.categories.alter_geschlecht.value = "Weiblich, ~38.";
  a.subject = "H".repeat(100);
  a.visible_text = "t".repeat(900);
  ki(() => JSON.stringify(a));
  const r = await analysiere();
  expect(r.normal.categories.alter_geschlecht.value.length).toBeLessThanOrEqual(120);
  /* Nie mitten im Wort abgeschnitten (bis 21.12.2026: "… Mittelmeerr. Deine"). */
  expect(r.normal.categories.herkunft.value).toBe(
    "vermutlich südosteuropäisch oder westasiatisch, mit Merkmalen, die ebenso gut zu Menschen aus dem östlichen. Deine Haut wirkt hell."
  );
  expect(r.subject).toHaveLength(20);
  expect(r.visibleText).toHaveLength(500);
});

describe("Datenstrom", () => {
  const rufe = (opts = {}) =>
    _callMistralRawUnthrottled({
      model: "x",
      messages: [],
      maxTokens: 1,
      temperature: 0,
      timeoutCapMs: 1000,
      ueberlastWartezeitenMs: [1, 1],
      onLiveText: () => {},
      ...opts,
    });

  test("anderes Zeilenende (CRLF) und Text in Teilen", async () => {
    const zeile = (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\r\n\r\n`;
    const teile = [
      { type: "text", text: "zwei" },
      { type: "thinking", text: "GEDANKE" },
      null,
      { type: "text", text: "drei" },
    ];
    setFetchForTest(async () => strom(zeile("eins") + zeile(teile) + "data: [DONE]\r\n\r\n"));
    expect((await rufe()).text).toBe("einszweidrei");
  });

  test("erschoepftes Budget: Abbruch ohne Anfrage", async () => {
    const anfrage = jest.fn(async () => alsRumpf("x"));
    setFetchForTest(anfrage);
    await expect(rufe({ timeoutMs: 0 })).rejects.toMatchObject({ code: "timeout" });
    expect(anfrage).not.toHaveBeenCalled();
  });

  test("scheitern alle Wiederholungen, steht ihre Zahl am Fehler", async () => {
    setFetchForTest(async () => ({ ok: false, status: 503, headers: { get: () => null }, text: async () => "" }));
    await expect(rufe()).rejects.toMatchObject({ status: 503, wiederholungen: 2 });
    /* Reicht das Restbudget nicht fuer die naechste Pause, zaehlt, was lief. */
    await expect(rufe({ ueberlastWartezeitenMs: [1, 60_000], timeoutMs: 5000 })).rejects.toMatchObject({
      status: 503,
      wiederholungen: 1,
    });
  });
});

test("Erklaersaetze: ein Wort, das nur als Werbung gesperrt ist, bleibt stehen", () => {
  const satz = "Radikalisierung beginnt oft mit einem harmlosen Video.";
  const p = { normal: { categories: {}, ad_targeting: ["Radikalisierung"], manipulation_triggers: [satz] } };
  applyMinorSafety(p, { alterText: "~12" });
  expect(p.normal.ad_targeting).toEqual([]);
  expect(p.normal.manipulation_triggers).toEqual([satz]);
});
