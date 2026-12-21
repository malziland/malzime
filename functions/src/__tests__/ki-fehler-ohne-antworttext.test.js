/**
 * Fehlerantworten der KI: Status und Code ins Protokoll, nie Antworttext
 * (P4-K02, 21.12.2026). Eine Marke in der Antwort darf in keiner Zeile stehen,
 * fuer jede der fuenf Stellen, die eine Fehlermeldung der KI schreiben.
 */
jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
jest.mock("../queue-storage", () => ({
  loadImage: async () => ({ buffer: Buffer.from("x"), mimeType: "image/jpeg" }),
}));
jest.mock("../jobs", () => ({ setLiveText: jest.fn(async () => {}) }));
jest.mock("../guthaben-wache", () => ({ vermerkeAblehnung: jest.fn(async () => {}) }));
jest.mock("../feature-flags", () => ({ isBeastAdsCallEnabled: async () => true }));

const mistral = require("../mistral");
const { runPipeline } = require("../job-pipelines");
const { vermerkeAblehnung } = require("../guthaben-wache");
const { loadMuster } = require("../i18n");
const { _setRateIntervalMs, _resetRateBucket } = require("../throttle");

const MARKE = "PROFILGEHEIM Du wirkst einsam und etwa zwoelf.";

let zeilen;
beforeEach(() => {
  process.env.MISTRAL_API_KEY = "test";
  _setRateIntervalMs(0);
  _resetRateBucket();
  vermerkeAblehnung.mockClear();
  zeilen = [];
  for (const art of ["log", "warn", "error"])
    jest.spyOn(console, art).mockImplementation((z) => zeilen.push(String(z)));
});
afterEach(() => {
  mistral.setFetchForTest(null);
  _setRateIntervalMs(1000);
  jest.restoreAllMocks();
});

const ablehnung = (status, code) => () => ({
  ok: false,
  status,
  text: async () => JSON.stringify({ detail: [{ msg: "invalid", input: MARKE }], ...(code ? { code } : {}) }),
});
/* 200, aber kein JSON: Node.js zitiert den Anfang in seiner Fehlermeldung. */
const keinJson = () => ({ ok: true, status: 200, json: async () => JSON.parse(MARKE) });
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
const alsAntwort = (init, inhalt) =>
  JSON.parse(init.body).stream
    ? strom({ choices: [{ delta: { content: inhalt }, finish_reason: "stop" }] })
    : { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: inhalt } }], usage: {} }) };

function ki(analyse, werbung = keinJson) {
  let n = 0;
  mistral.setFetchForTest(async (_url, init) => {
    if (!init.body.includes("image_url")) return werbung();
    const a = analyse(++n);
    return typeof a === "string" ? alsAntwort(init, a) : a;
  });
}
const ganz = () => JSON.stringify(loadMuster("de")[0]);
const luecke = () => {
  const a = JSON.parse(ganz());
  delete a.beast.categories.bildung;
  return JSON.stringify(a);
};
const lauf = () => runPipeline({ id: "j", lang: "de", imagePath: "p" });

test.each([
  ["Analyse-Aufruf abgelehnt", () => ki(ablehnung(422, "2210")), "Mistral HTTP 422 (Code 2210)"],
  ["Nachfrage abgelehnt", () => ki((n) => (n === 1 ? luecke() : ablehnung(400)())), "Mistral HTTP 400"],
  ["Nachfrage ohne gueltiges JSON", () => ki((n) => (n === 1 ? luecke() : keinJson())), "kein lesbares JSON"],
  ["Werbe-Aufruf ohne gueltiges JSON", () => ki(ganz), "kein lesbares JSON"],
  ["Werbe-Aufruf abgelehnt", () => ki(ganz, ablehnung(422, "2210")), "Mistral HTTP 422 (Code 2210)"],
  [
    "Fehlermeldung im Strom, vor dem Neuversuch",
    () => ki(() => strom({ object: "error", message: MARKE, code: "3000" })),
    "(Code 3000)",
  ],
])("%s: im Protokoll steht der Grund, nie der Text", async (_fall, stelleAuf, grund) => {
  stelleAuf();
  await lauf();
  const alles = zeilen.join("\n");
  expect(alles).toContain(grund);
  expect(alles).not.toMatch(/PROFILGEH|einsam|zwoelf/);
});

test("Werbe-Aufruf wirft unerwartet (beast-ads-skip): derselbe Fehler, ohne Text", async () => {
  ki(ganz);
  const { httpFehler } = require("../mistral-fehler");
  jest.spyOn(mistral, "generateBeastAds").mockRejectedValue(httpFehler(422, `{"input":"${MARKE}"}`));
  await lauf();
  expect(zeilen.join("\n")).toContain('"step":"beast-ads-skip","error":"Mistral HTTP 422"');
});

test("die Guthaben-Wache bekommt Status und Code wie bisher", async () => {
  ki(ablehnung(402, 2308));
  await lauf();
  expect(vermerkeAblehnung.mock.calls[0][0]).toMatchObject({ status: 402, abrechnungsCode: "2308" });
});

test("ein Code aus Text oder mit zu vielen Ziffern kommt nicht in die Meldung", () => {
  const { httpFehler } = require("../mistral-fehler");
  expect(httpFehler(400, `{"code":"${MARKE}"}`).message).toBe("Mistral HTTP 400");
  expect(httpFehler(400, '{"code":"06641234567"}').message).toBe("Mistral HTTP 400");
  expect(httpFehler(403, '{"code":2305}')).toMatchObject({
    message: "Mistral HTTP 403 (Code 2305)",
    abrechnungsCode: "2305",
  });
});
