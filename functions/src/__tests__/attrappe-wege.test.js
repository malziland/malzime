"use strict";

/* attrappe-wege.test.js — was die KI-Attrappe an jedem Ausgang liefert, und in
   welchem Takt sie den Live-Text schickt (22.12.2026, vor dem Zerlegen von
   `runSingleLargeCall` in mistral-mock.js geschrieben). */

const mock = require("../mistral-mock");

const lauf = (lang, opts) => mock.runSingleLargeCall(Buffer.from(""), "image/jpeg", undefined, lang, opts);
const MESSUNG = { tokenEingabe: 1000, tokenZwischenspeicher: 600, tokenAusgabe: 400, zusatzversuche: 0 };

beforeEach(() => {
  jest.useFakeTimers();
  process.env.MISTRAL_MOCK_DELAY_MS = "0";
  delete process.env.MISTRAL_MOCK_FAIL;
});
afterEach(() => {
  jest.useRealTimers();
  delete process.env.MISTRAL_MOCK_DELAY_MS;
  delete process.env.MISTRAL_MOCK_FAIL;
});

/* Zeitpunkt (ms nach dem Aufruf), zu dem ein Lauf fertig ist, samt Ausgang. */
async function gestoppt(versprechen) {
  const start = Date.now();
  const fertig = versprechen.then(
    (ergebnis) => ({ ergebnis, nach: Date.now() - start }),
    (fehler) => ({ fehler, nach: Date.now() - start })
  );
  await jest.runAllTimersAsync();
  return fertig;
}

describe("erzwungene Ausgaenge", () => {
  test.each([
    ["rate_limit", { code: "rate_limit", message: "Mistral rate limit exceeded (mock)" }],
    ["api_error", { code: "api_error", message: "Mistral call failed: mock api error" }],
  ])("%s: wirft nach der Verzoegerung, ohne die Messung zu fuellen", async (art, felder) => {
    process.env.MISTRAL_MOCK_FAIL = art;
    process.env.MISTRAL_MOCK_DELAY_MS = "700";
    const messung = {};
    const onLiveText = jest.fn();
    const r = await gestoppt(lauf("de", { messung, onLiveText }));
    expect(r.fehler).toMatchObject(felder);
    expect(r.nach).toBe(700);
    expect(messung).toEqual({});
    expect(onLiveText).not.toHaveBeenCalled();
  });

  test("leer: Absage nach der Verzoegerung", async () => {
    process.env.MISTRAL_MOCK_FAIL = "leer";
    process.env.MISTRAL_MOCK_DELAY_MS = "700";
    expect(await gestoppt(lauf("de"))).toEqual({
      ergebnis: { normal: null, boost: null, absage: true, subject: "", visibleText: "" },
      nach: 700,
    });
  });

  test("unbekannter Wert: sofort, ohne Verzoegerung", async () => {
    process.env.MISTRAL_MOCK_FAIL = "Tippfehler";
    process.env.MISTRAL_MOCK_DELAY_MS = "700";
    const r = await gestoppt(lauf("de"));
    expect(r.fehler.message).toBe(
      'MISTRAL_MOCK_FAIL="Tippfehler" ist unbekannt — erlaubt: api_error, leer, rate_limit'
    );
    expect(r.nach).toBe(0);
  });
});

describe("ohne Live-Text", () => {
  test.each([
    ["en", "[MOCK-PROFILE]"],
    ["de", "[MOCK-PROFIL]"],
    ["fr", "[MOCK-PROFIL]"],
  ])("Sprache %s, ganze Rueckgabe nach der Verzoegerung", async (lang, marke) => {
    process.env.MISTRAL_MOCK_DELAY_MS = "700";
    const messung = {};
    const { ergebnis, nach } = await gestoppt(lauf(lang, { messung, onLiveText: "keine Funktion" }));
    expect(nach).toBe(700);
    expect(Object.keys(ergebnis)).toEqual(["normal", "boost", "subject", "visibleText", "alterAnker", "alterUnlesbar"]);
    expect(ergebnis).toMatchObject({
      subject: "HUMAN",
      visibleText: "",
      alterAnker: ergebnis.normal.categories.alter_geschlecht.value,
      alterUnlesbar: false,
    });
    expect(ergebnis.normal.profileText).toContain(marke);
    expect(ergebnis.boost.profileText).toContain(marke);
    expect(messung).toEqual(MESSUNG);
  });
});

describe("mit Live-Text", () => {
  async function strom(verzoegerung) {
    process.env.MISTRAL_MOCK_DELAY_MS = String(verzoegerung);
    const start = Date.now();
    const staende = [];
    const messung = {};
    const r = await gestoppt(
      lauf("de", { messung, onLiveText: (s) => staende.push({ nach: Date.now() - start, ...s }) })
    );
    expect(messung).toEqual(MESSUNG);
    return { ...r, staende };
  }

  test("Reihenfolge: Text in Dritteln, dann die Karten einzeln, erst Standard, dann Beast", async () => {
    const { ergebnis, staende } = await strom(0);
    const { normal, boost } = ergebnis;
    const n = Object.keys(normal.categories).length;
    const karten = (p) =>
      Object.entries(p.categories).map(([schluessel, k]) => ({ schluessel, bezeichnung: k.label, wert: k.value }));
    const drittel = (text) => [1, 2, 3].map((i) => text.slice(0, Math.ceil((text.length * i) / 3)));
    const erwartet = [];
    const stand = { nach: 0, standard: "", beast: "", kartenStandard: [], kartenBeast: [] };
    for (const [text, ziel, profil] of [
      ["standard", "kartenStandard", normal],
      ["beast", "kartenBeast", boost],
    ]) {
      for (const t of drittel(profil.profileText)) erwartet.push({ ...Object.assign(stand, { [text]: t }) });
      for (let i = 1; i <= n; i += 1)
        erwartet.push({ ...Object.assign(stand, { [ziel]: karten(profil).slice(0, i) }) });
    }
    expect(staende).toEqual(erwartet);
    expect(staende.at(-1).beast).toBe(boost.profileText);
    expect(Object.keys(ergebnis)).toEqual(["normal", "boost", "subject", "visibleText", "alterAnker", "alterUnlesbar"]);
  });

  test.each([
    ["im Betriebstempo", 30000, 1000, (n) => Math.round(27000 / n)],
    ["sehr kurz: Mindestschritte", 100, 80, () => 150],
  ])("Takt %s", async (_name, verzoegerung, textSchritt, kartenSchritt) => {
    const { ergebnis, nach, staende } = await strom(verzoegerung);
    const n = Object.keys(ergebnis.normal.categories).length;
    const k = kartenSchritt(n);
    const abstaende = staende.map((s, i) => s.nach - (i ? staende[i - 1].nach : 0));
    const profil = [...Array(3).fill(textSchritt), ...Array(n).fill(k)];
    expect(abstaende).toEqual([...profil, ...profil]);
    expect(nach).toBe(staende.at(-1).nach);
  });
});
