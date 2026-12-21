/**
 * Die Nachfrage nach fehlenden Karten spricht die Sprache der Analyse
 * (P3-K06, 21.12.2026) und nennt genau die fehlenden Karten.
 */
jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());

const { runSingleLargeCall, setFetchForTest, _BRAND_BLOCKLIST_SETS } = require("../mistral");
const { loadMuster, loadPrompts } = require("../i18n");
const { _setRateIntervalMs, _resetRateBucket } = require("../throttle");

beforeEach(() => {
  process.env.MISTRAL_API_KEY = "test-key-not-real";
  _setRateIntervalMs(0);
  _resetRateBucket();
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  setFetchForTest(null);
  jest.restoreAllMocks();
});

const kopie = (x) => JSON.parse(JSON.stringify(x));

/* Fragt eine Analyse, deren erste Antwort die genannten Karten auslaesst;
   gibt beide Anfragen zurueck. */
async function anfragen(lang, ohneStandard, ohneBeast) {
  const voll = loadMuster(lang)[0];
  const erste = kopie(voll);
  ohneStandard.forEach((k) => delete erste.standard.categories[k]);
  ohneBeast.forEach((k) => delete erste.beast.categories[k]);
  const gesendet = [];
  setFetchForTest(async (_url, init) => {
    gesendet.push(JSON.parse(init.body));
    const content = JSON.stringify(gesendet.length === 1 ? erste : voll);
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }], usage: {} }) };
  });
  await runSingleLargeCall(Buffer.from("x"), "image/jpeg", () => 60000, lang, { blocklistIndex: 0 });
  expect(gesendet).toHaveLength(2);
  return gesendet.map((g) => ({ auftrag: g.messages[0].content, text: g.messages[1].content[1].text }));
}

test("de: Wort fuer Wort der bisherige Satz, mit den fehlenden Karten je Ansicht", async () => {
  const [erste, zweite] = await anfragen("de", ["bildung", "herkunft"], ["werbeprofil"]);
  expect(zweite.text).toBe(
    erste.text +
      "\n\nHINWEIS: Im letzten Versuch hast du folgende Karten ausgelassen — bitte liefere ALLE 13 Karten in BEIDEN modes (standard + beast)." +
      "\nStandard fehlt: herkunft, bildung.\nBeast fehlt: werbeprofil."
  );
});

test("en: derselbe Hinweis auf Englisch, kein deutsches Wort", async () => {
  const [erste, zweite] = await anfragen("en", ["bildung"], ["werbeprofil"]);
  const hinweis = zweite.text.slice(erste.text.length);
  expect(hinweis).toContain("Missing in standard: bildung.");
  expect(hinweis).toContain("Missing in beast: werbeprofil.");
  expect(hinweis).not.toMatch(/HINWEIS|Karten|bitte|fehlt|Versuch/);
});

test("nur eine Ansicht unvollstaendig: Die andere wird nicht genannt", async () => {
  const [, nurBeast] = await anfragen("de", [], ["werbeprofil"]);
  expect(nurBeast.text).not.toContain("Standard fehlt");
  const [, nurStandard] = await anfragen("de", ["bildung"], []);
  expect(nurStandard.text).not.toContain("Beast fehlt");
});

test("Marken-Sperre und Auftrag sind in der Nachfrage dieselben wie im ersten Aufruf", async () => {
  const [erste, zweite] = await anfragen("de", ["bildung"], []);
  expect(_BRAND_BLOCKLIST_SETS.length).toBeGreaterThan(1);
  expect(erste.text).toContain("MARKEN-SPERRE");
  expect(zweite.text.startsWith(erste.text)).toBe(true);
  expect(zweite.auftrag).toBe(erste.auftrag);
  expect(loadPrompts("de").singleLargePromptVarianten).toContain(zweite.auftrag);
});
