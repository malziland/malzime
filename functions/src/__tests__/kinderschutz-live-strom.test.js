/**
 * Kinderschutz WAEHREND der Analyse, auf dem ganzen Weg (P3-K07, 21.12.2026).
 *
 * Ein nachgestellter Datenstrom der KI laeuft durch runPipeline; geprueft wird,
 * was bei setLiveText ankommt, also was der Bildschirm zeigen darf. Bis dahin
 * prueften die Tests nur die Filterfunktion fuer sich: Der Aufruf im Strom und
 * die ganze Beast-Seite haetten unbemerkt wegfallen koennen.
 */
jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
jest.mock("../queue-storage", () => ({
  loadImage: async () => ({ buffer: Buffer.from("x"), mimeType: "image/jpeg" }),
}));
jest.mock("../jobs", () => ({ setLiveText: jest.fn(async () => {}) }));
jest.mock("../guthaben-wache", () => ({ vermerkeAblehnung: async () => {} }));
jest.mock("../feature-flags", () => ({ isBeastAdsCallEnabled: async () => false }));

const { setFetchForTest, _setLiveIntervalMsForTest } = require("../mistral");
const { runPipeline } = require("../job-pipelines");
const { setLiveText } = require("../jobs");
const { loadMuster } = require("../i18n");
const { _istImmerVerboten } = require("../minor-safety");
const saetzeFilter = require("../minor-safety-saetze");
const { _setRateIntervalMs, _resetRateBucket } = require("../throttle");

beforeEach(() => {
  process.env.MISTRAL_API_KEY = "test";
  _setRateIntervalMs(0);
  _resetRateBucket();
  _setLiveIntervalMsForTest(0);
  setLiveText.mockClear();
  for (const art of ["log", "warn", "error"]) jest.spyOn(console, art).mockImplementation(() => {});
  /* runPipeline schreibt hoechstens alle 2 s; hier darf jede Welle durch. */
  let uhr = 1_800_000_000_000;
  jest.spyOn(Date, "now").mockImplementation(() => (uhr += 2001));
});
afterEach(() => {
  setFetchForTest(null);
  _setLiveIntervalMsForTest(2000);
  _setRateIntervalMs(1000);
  jest.restoreAllMocks();
});

/* Laesst die KI `antwort` in Stuecken von sieben Zeichen schreiben; gibt alles
   zurueck, was live gezeigt wuerde. */
async function live(antwort) {
  const json = JSON.stringify(antwort);
  const stuecke = json.match(/[^]{1,7}/g);
  setFetchForTest(async () => ({
    ok: true,
    status: 200,
    body: new ReadableStream({
      async start(c) {
        for (const s of stuecke) {
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: s } }] })}\n\n`));
          await new Promise((r) => setTimeout(r, 0));
        }
        c.close();
      },
    }),
  }));
  await runPipeline({ id: "j", lang: "de", imagePath: "p" });
  return setLiveText.mock.calls.map(([, texte]) => texte);
}

/* Beide Ansichten bekommen dieselben verbotenen Stellen; `modus` sagt, welche. */
function antwortMit(modus) {
  const a = JSON.parse(JSON.stringify(loadMuster("de")[0]));
  a.standard.profileText = "Du lachst sehr gern mit anderen. Du liest viel.";
  a.beast.profileText = "Du kaufst sehr gern neue Sachen. Du glaubst alles.";
  if (modus) {
    a[modus].profileText = "Du lachst sehr gern mit anderen. Du bist oft bei OnlyFans zu finden. Du bist nett.";
    a[modus].categories.interessen.value = "Du schaust Pornos im Netz.";
    a[modus].categories.bildung.label = "OnlyFans";
  }
  return a;
}

const ANSICHTEN = [
  ["standard", "standard", "kartenStandard"],
  ["beast", "beast", "kartenBeast"],
];

test.each(ANSICHTEN)("%s: kein Sperrwort im Fazit, keine Karte mit Sperrwort", async (modus, fazit, karten) => {
  const wellen = await live(antwortMit(modus));
  expect(wellen.length).toBeGreaterThan(50);

  const texte = wellen.map((w) => w[fazit]).filter((t) => typeof t === "string");
  expect(texte.filter((t) => _istImmerVerboten(t) || /only/i.test(t))).toEqual([]);
  /* Der Satz davor ist angekommen: Der Weg selbst funktioniert. */
  expect(texte.some((t) => t.startsWith("Du lachst sehr gern mit anderen."))).toBe(true);

  const schluessel = new Set(wellen.flatMap((w) => (w[karten] || []).map((k) => k.schluessel)));
  expect([...schluessel]).toEqual(expect.arrayContaining(["einkommen", "werbeprofil"]));
  expect(schluessel.has("interessen")).toBe(false);
  expect(schluessel.has("bildung")).toBe(false);
});

test.each(ANSICHTEN)("Gegenprobe %s: ohne Sperrwort erscheinen alle Karten", async (_modus, _fazit, karten) => {
  const wellen = await live(antwortMit(null));
  const schluessel = new Set(wellen.flatMap((w) => (w[karten] || []).map((k) => k.schluessel)));
  expect(schluessel.has("interessen")).toBe(true);
  expect(schluessel.has("bildung")).toBe(true);
});

/* Trifft ein Wort erst ueber eine Satzgrenze hinweg, faellt der ganze Text. Mit
   der heutigen Liste kommt das nicht vor (jeder Eintrag endet am Satzzeichen);
   geprueft wird deshalb mit einer eigenen Wortpruefung. */
describe("Treffer ueber eine Satzgrenze hinweg", () => {
  const filter = saetzeFilter((text) => /schwarz\. Weiss|rot/.test(text));
  const text = "Du magst schwarz. Weiss auch. Du magst rot. Ende.";
  test("im Endergebnis bleibt nichts", () => expect(filter.ohneHarteSaetze(text)).toBe(""));
  test("live erscheint nichts", () => {
    const zeigt = (t) => filter.liveOhneHarteWoerter({ standard: t, beast: t });
    expect(zeigt(text)).toMatchObject({ standard: "", beast: "" });
    expect(zeigt("Du magst blau. Du magst rot. Ende.")).toMatchObject({
      standard: "Du magst blau.",
      beast: "Du magst blau.",
    });
  });
});
