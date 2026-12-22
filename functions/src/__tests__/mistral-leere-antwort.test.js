/**
 * Leere oder unlesbare Antwort der KI (P3-K05, 21.12.2026).
 *
 * Bei jedem Modell folgt genau EIN zweiter Versuch, wenn mindestens 60 s Budget
 * bleiben. "Zu sensibel" (absage) gilt nur, wenn die KI wirklich ablehnt.
 */
jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());

const satz = require("../betriebsprofil");
const { runSingleLargeCall, setFetchForTest, _setLiveIntervalMsForTest } = require("../mistral");
const { istAbsage } = require("../mistral-nachfrage");
const { loadMuster } = require("../i18n");
const { _setRateIntervalMs, _resetRateBucket } = require("../throttle");

const GUT = JSON.stringify(loadMuster("de")[0]);

let zeilen;
beforeEach(() => {
  process.env.MISTRAL_API_KEY = "test-key-not-real";
  _setRateIntervalMs(0);
  _resetRateBucket();
  _setLiveIntervalMsForTest(0);
  zeilen = [];
  for (const art of ["log", "warn", "error"]) jest.spyOn(console, art).mockImplementation((z) => zeilen.push(z));
});
afterEach(() => {
  satz._setzeModell(null);
  _setLiveIntervalMsForTest(2000);
  setFetchForTest(null);
  jest.restoreAllMocks();
});

const stueck = (text, finish = null) => ({ choices: [{ delta: { content: text }, finish_reason: finish }] });
const strom = (...chunks) => ({
  ok: true,
  status: 200,
  body: new ReadableStream({
    start(c) {
      for (const x of chunks) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(x)}\n\n`));
      c.close();
    },
  }),
});
const fehlerzeile = { object: "error", message: "GEHEIMTEXT", type: "internal_error", code: "1234" };

/* Die Folge der Antworten; die letzte wiederholt sich. */
async function lauf(folge, { live = true, budget = 300_000 } = {}) {
  let anfragen = 0;
  setFetchForTest(async () => folge[Math.min(anfragen++, folge.length - 1)]());
  const wellen = [];
  const opts = live ? { onLiveText: (w) => wellen.push(w) } : {};
  const ergebnis = await runSingleLargeCall(Buffer.from("x"), "image/jpeg", () => budget, "de", opts).catch((e) => e);
  return { ergebnis, anfragen, wellen };
}

const MODELLE = ["mistral-large-2512", "mistral-large-4"];
const KAPUTT = [
  ["leerer Strom", () => strom()],
  ["Fehlermeldung im Strom", () => strom(fehlerzeile)],
  ["Fehlermeldung nach etwas Text", () => strom(stueck('{"subj'), { error: { message: "GEHEIMTEXT", code: 500 } })],
  ["Text statt Profil", () => strom(stueck("Hier ist nichts."))],
  ["unlesbar an der Token-Grenze", () => strom(stueck('{"subject":"HU', "length"))],
];

describe.each(MODELLE)("%s", (modell) => {
  beforeEach(() => satz._setzeModell(modell));

  test.each(KAPUTT)("%s: ein zweiter Versuch bringt das Ergebnis", async (_name, antwort) => {
    const { ergebnis, anfragen, wellen } = await lauf([antwort, () => strom(stueck(GUT, "stop"))]);
    expect(anfragen).toBe(2);
    expect(Object.keys(ergebnis.normal.categories)).toHaveLength(13);
    expect(wellen.filter((w) => w.versuch === 2)[0]).toEqual({ standard: "", beast: null, versuch: 2 });
  });

  test.each(KAPUTT)("%s, zweimal: hoechstens zwei Anfragen, keine Absage", async (_name, antwort) => {
    const { ergebnis, anfragen } = await lauf([antwort]);
    expect(anfragen).toBe(2);
    expect(ergebnis instanceof Error || ergebnis.absage === false).toBe(true);
  });
});

/* Der Abriss hat den zweiten Versuch schon verbraucht: kein dritter, bezahlter. */
test("Abriss, dann leere Antwort: es bleibt bei zwei Anfragen", async () => {
  const abriss = () => {
    throw new TypeError("fetch failed");
  };
  const { ergebnis, anfragen } = await lauf([abriss, () => strom()]);
  expect(anfragen).toBe(2);
  expect(ergebnis).toMatchObject({ normal: null, boost: null, absage: false });
});

test("weniger als 60 s Budget: kein zweiter Versuch", async () => {
  const { ergebnis, anfragen } = await lauf([() => strom()], { budget: 59_999 });
  expect(anfragen).toBe(1);
  expect(ergebnis).toMatchObject({ normal: null, boost: null, absage: false });
});

test("die Fehlermeldung wird als Fehler geworfen: Code im Protokoll, ihr Text nie", async () => {
  const { ergebnis } = await lauf([() => strom(fehlerzeile)]);
  expect(ergebnis.message).toBe("Mistral meldet einen Fehler in der Antwort (Code 1234)");
  expect(zeilen.join("\n")).toContain("Code 1234");
  expect(zeilen.join("\n")).not.toContain("GEHEIMTEXT");
});

test("ohne Strom: eine Fehlermeldung als Rumpf gilt ebenso", async () => {
  const rumpf = () => ({ ok: true, status: 200, json: async () => fehlerzeile });
  const { ergebnis, anfragen } = await lauf([rumpf], { live: false });
  expect(anfragen).toBe(2);
  expect(ergebnis).toBeInstanceOf(Error);
});

test("fast fertiger Text vor der Fehlermeldung wird gerettet, ohne zweite Anfrage", async () => {
  const { ergebnis, anfragen } = await lauf([() => strom(stueck(GUT.slice(0, -2)), fehlerzeile)]);
  expect(anfragen).toBe(1);
  expect(ergebnis.normal.profileText.length).toBeGreaterThan(0);
});

describe("Absage oder Fehler", () => {
  test.each([
    ["Es tut mir leid, aber dabei kann ich nicht helfen."],
    ["Ich kann diese Anfrage nicht erfüllen."],
    ["Dieses Bild möchte ich nicht auswerten."],
    ["I'm sorry, but I can't help with that."],
    ["I’m unable to analyse this image."],
  ])("Absage: %s", async (satzText) => {
    const { ergebnis, anfragen } = await lauf([() => strom(stueck(satzText, "stop"))]);
    expect(anfragen).toBe(2);
    expect(ergebnis).toMatchObject({ normal: null, boost: null, absage: true });
  });

  test.each([
    ["leer", null, { text: "", finishReason: "stop" }, false],
    ["Zeichensalat", null, { text: "%%%", finishReason: "stop" }, false],
    ["kaputtes Profil mit Absage-Wort darin", null, { text: '{"a": "leider nicht', finishReason: "stop" }, false],
    ["abgeschnitten vor dem Profil", { subject: "HUMAN" }, { finishReason: "length" }, false],
    ["lesbar, aber ohne Profil (13.11.2026)", { subject: "HUMAN" }, { finishReason: "stop" }, true],
    ["Text ohne Karten", { standard: { profileText: "Du" } }, { finishReason: "stop" }, false],
    ["vom Dienst gesperrt", null, { text: "", finishReason: "content_filter" }, true],
  ])("%s", (_name, parsed, antwort, erwartet) => expect(istAbsage(parsed, antwort)).toBe(erwartet));
});
