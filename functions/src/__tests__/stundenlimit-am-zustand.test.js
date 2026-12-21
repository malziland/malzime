"use strict";

/* Das Stundenlimit an seinem ZUSTAND geprueft, nicht am einzelnen Aufruf:
   Welches Limit gilt, wenn der Einstellungssatz geaendert wird und ein altes
   Dokument noch einen Wert traegt (P2-K03), womit ein Boost rechnet (P2-K06).
   Tief-Audit 21.12.2026. Echter Zaehler, Datenbank im Arbeitsspeicher. */

const mockSatz = { ...require("../test-satz").SATZ };
jest.mock("../betriebsprofil", () => ({
  ...require("../test-satz").betriebsprofilMock(),
  geltendeWerte: async () => ({ werte: mockSatz }),
}));
jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));

const speicher = require("./hilfen/speicher-datenbank");
const { SATZ } = require("../test-satz");
const counter = require("../counter");

const MINUTE = 60 * 1000;
const stand = () => speicher.lies("stats/current");
/* n Analysen in der letzten Minute. */
const imFenster = (n) => Array.from({ length: n }, (_, i) => Date.now() - 1000 - i * 0.1);
const lege = (n, rest = {}) => speicher.lege("stats/current", { recentAnalyses: imFenster(n), ...rest });

let fehler;
beforeEach(() => {
  Object.assign(mockSatz, SATZ);
  speicher.leeren();
  jest.useFakeTimers({ now: new Date("2026-12-21T10:00:00Z") });
  jest.spyOn(console, "log").mockImplementation(() => {});
  fehler = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("ohne laufenden Boost gilt immer der Einstellungssatz (P2-K03)", () => {
  /* Die drei Formen, die im Betrieb vorkommen. */
  const ALT = [
    ["vom Anlegen", { limit: 500, windowMinutes: 60 }],
    ["nach einem Reset", { limit: 500, limitBis: null }],
    ["ohne Limit", {}],
  ];

  test.each(ALT)("Satz auf 200 gesenkt, Dokument %s: bei 200 ist Schluss, 199 geht durch", async (_name, dok) => {
    mockSatz.stundenlimit = 200;
    lege(200, dok);
    expect(await counter.checkAndIncrement()).toMatchObject({ allowed: false, limit: 200 });
    expect((await counter.getStats()).current).toMatchObject({ limit: 200, limitActive: true });
    lege(199, dok);
    expect(await counter.checkAndIncrement()).toMatchObject({ allowed: true, limit: 200 });
  });

  test.each(ALT)("Satz auf 800 angehoben, Dokument %s: 799 geht durch, bei 800 ist Schluss", async (_name, dok) => {
    mockSatz.stundenlimit = 800;
    lege(799, dok);
    expect(await counter.checkAndIncrement()).toMatchObject({ allowed: true, limit: 800 });
    expect(await counter.checkAndIncrement()).toMatchObject({ allowed: false, limit: 800 });
  });

  test("Anlegen, Reset und Verfall schreiben kein Grundlimit ins Dokument", async () => {
    await counter.checkAndIncrement();
    expect(stand().limit).toBeUndefined();

    lege(5, { limit: 700, limitBis: Date.now() - 1 });
    expect(await counter.checkAndIncrement()).toMatchObject({ allowed: true, limit: 500 });
    expect(stand()).toMatchObject({ limit: null, limitBis: null });

    lege(5, { limit: 700, limitBis: Date.now() + MINUTE });
    await counter.resetCounter();
    expect(stand()).toMatchObject({ recentAnalyses: [], limit: null, limitBis: null });
  });

  test("Kontrolle: ein laufender Boost gilt weiter", async () => {
    lege(550, { limit: 600, limitBis: Date.now() + MINUTE });
    expect(await counter.checkAndIncrement()).toMatchObject({ allowed: true, limit: 600 });
  });
});

describe("der Boost rechnet mit dem wirksamen Limit (P2-K06)", () => {
  test("abgelaufener Boost auf der Obergrenze: +100 ergibt 600, nicht abgelehnt", async () => {
    lege(5, { limit: 1000, limitBis: Date.now() - MINUTE });
    await expect(counter.boostLimit(100)).resolves.toEqual({ limit: 600, abgelehnt: false });
    expect((await counter.getStats()).current.limit).toBe(600);
  });

  test("altes Limit 500, Satz auf 200 gesenkt: +100 ergibt 300", async () => {
    mockSatz.stundenlimit = 200;
    lege(5, { limit: 500, limitBis: null });
    await expect(counter.boostLimit(100)).resolves.toEqual({ limit: 300, abgelehnt: false });
  });

  test("laufender Boost: er wird erhoeht", async () => {
    lege(5, { limit: 600, limitBis: Date.now() + MINUTE });
    await expect(counter.boostLimit(100)).resolves.toEqual({ limit: 700, abgelehnt: false });
  });

  test("abgelaufen, aber noch gebraucht: gerechnet wird mit dem erhoehten Limit", async () => {
    lege(650, { limit: 700, limitBis: Date.now() - MINUTE });
    await expect(counter.boostLimit(100)).resolves.toEqual({ limit: 800, abgelehnt: false });
  });

  /* Ein Umbau von ">" auf ">=" blieb frueher gruen. */
  test("genau auf die Obergrenze: erlaubt; eins darueber: abgelehnt, das Limit bleibt", async () => {
    lege(5);
    await expect(counter.boostLimit(501)).resolves.toEqual({ limit: 500, abgelehnt: true });
    expect(stand().limit).toBeUndefined();
    await expect(counter.boostLimit(500)).resolves.toEqual({ limit: 1000, abgelehnt: false });
    await expect(counter.boostLimit(1)).resolves.toEqual({ limit: 1000, abgelehnt: true });
    expect(fehler.mock.calls.filter(([z]) => z.includes("boost-obergrenze-erreicht"))).toHaveLength(2);
  });
});
