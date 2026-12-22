"use strict";

/* P5-K02 bis K04: Die Laufzeit-Wache zaehlt Messtage, nicht Kalendertage, sagt
   es, wenn sie ihre Daten nicht lesen kann, und vermerkt nur, was hinausging. */

jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));
jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());

const speicher = require("./hilfen/speicher-datenbank");
const { pruefeLaufzeit } = require("../laufzeit-wache");

const TAG = 86400000;
const START = Date.UTC(2027, 0, 11, 6, 20);
const datum = (n) => new Date(START + n * TAG).toISOString().slice(0, 10);
const messtag = (n, sekunden, anzahl = 12) => ({ d: datum(n), w: Array(anzahl).fill(sekunden) });
const ruhig = [-20, -18, -16, -14, -12, -10].map((n) => messtag(n, 60));

let melder;
let fehler;
const historie = (...tage) => speicher.lege("stats/laufzeit-tage", { tage: [...ruhig, ...tage] });
const morgen = (n) => pruefeLaufzeit({ melder, jetzt: START + n * TAG });
beforeEach(() => {
  speicher.leeren();
  melder = jest.fn(async () => true);
  fehler = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test("ein einziger langsamer Workshop, danach Ferien: keine Nachricht", async () => {
  historie(messtag(0, 130, 30));
  for (let n = 1; n <= 10; n += 1) await morgen(n);
  expect(melder).not.toHaveBeenCalled();
});

test("zwei langsame Messtage: eine Nachricht, in den Ferien danach keine weitere", async () => {
  historie(messtag(0, 130), messtag(1, 130));
  for (let n = 2; n <= 14; n += 1) await morgen(n);
  expect(melder).toHaveBeenCalledTimes(1);
});

test("haelt es an, kommt nach sieben Tagen die naechste, nicht nach sechs", async () => {
  /* Nur die letzten drei Messtage sind langsam, der Vergleich bleibt ruhig. */
  const lage = (n) => historie(messtag(n - 3, 130), messtag(n - 2, 130), messtag(n - 1, 130));
  for (const n of [3, 4, 9]) {
    lage(n);
    await morgen(n);
  }
  expect(melder).toHaveBeenCalledTimes(1);
  lage(10);
  await morgen(10);
  expect(melder).toHaveBeenCalledTimes(2);
});

test("ein Workshop je Woche: der zweite langsame in Folge meldet", async () => {
  historie(messtag(-7, 130));
  await morgen(-6);
  expect(melder).not.toHaveBeenCalled();
  historie(messtag(-7, 130), messtag(0, 130));
  await morgen(1);
  expect(melder).toHaveBeenCalledTimes(1);
});

test("Tage mit weniger als drei Analysen zaehlen nicht als langsamer Messtag", async () => {
  historie(messtag(0, 130, 2), messtag(1, 130, 30));
  expect((await morgen(2)).grund).toBe("noch-nicht-anhaltend");
});

test("Push geht nicht hinaus: nicht vermerkt, der naechste Morgen versucht es wieder (P5-K04)", async () => {
  historie(messtag(0, 130), messtag(1, 130));
  melder.mockResolvedValueOnce(false);
  expect(await morgen(2)).toMatchObject({ gemeldet: false, grund: "nicht-zugestellt" });
  expect(speicher.lies("stats/laufzeit-wache").gemeldetAm).toBeUndefined();
  expect((await morgen(3)).gemeldet).toBe(true);
  expect(melder).toHaveBeenCalledTimes(2);
});

test("Tageshistorie nicht lesbar: Fehlerzeile statt 'zu wenige Analysen' (P5-K03)", async () => {
  speicher.vor(({ pfad }) => {
    if (pfad === "stats/laufzeit-tage") throw new Error("PERMISSION_DENIED");
  });
  expect(await morgen(0)).toEqual({ gemeldet: false, grund: "historie-unlesbar" });
  expect(JSON.parse(fehler.mock.calls[0][0])).toMatchObject({ severity: "ERROR", grund: "historie-unlesbar" });
});
