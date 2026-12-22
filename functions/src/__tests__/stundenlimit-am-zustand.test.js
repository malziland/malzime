"use strict";

/* Das Stundenlimit an seinem ZUSTAND geprueft, nicht am einzelnen Aufruf:
   Welches Limit gilt, wenn der Einstellungssatz geaendert wird und ein altes
   Dokument noch einen Wert traegt (P2-K03), womit ein Boost rechnet (P2-K06),
   und ob die Nachricht "Stundenlimit erreicht" genau einmal kommt (P5-K05).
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
  counter._netzMeldungZuruecksetzen();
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

describe("„Stundenlimit erreicht“ wird genau einmal gemeldet (P5-K05)", () => {
  async function uploads(n) {
    const alle = [];
    for (let i = 0; i < n; i++) {
      /* Jeder Upload kommt eine Millisekunde spaeter. Bei stehender Uhr zogen
         in rund 0,5 % der Laeufe zwei dieselbe Marke (je Millisekunde gibt es
         nur 4096), und der zweite galt als der erste: rot ohne Fehler im
         Programm (22.12.2026). */
      jest.advanceTimersByTime(1);
      alle.push(await counter.checkAndIncrement());
    }
    return { alle, meldungen: alle.filter((e) => e.justReached).length };
  }

  test("Kontrolle, exakter Treffer: der Auftrag, der das Limit fuellt, meldet", async () => {
    lege(498);
    expect((await uploads(1)).meldungen).toBe(0);
    expect((await uploads(1)).alle[0]).toMatchObject({ allowed: true, justReached: true, count: 500, limit: 500 });
    await counter.limitGemeldet(500);
    expect((await uploads(20)).meldungen).toBe(0);
  });

  test("Nachtraege des Arbeiters springen ueber den Treffer: die erste Abweisung meldet", async () => {
    lege(500); /* 498 gezaehlt, zwei nachgetragen: Kein Einlass sah genau das Limit. */
    const { alle, meldungen } = await uploads(20);
    expect(alle.every((e) => !e.allowed)).toBe(true);
    expect(alle[0].justReached).toBe(true);
    expect(meldungen).toBe(1);
  });

  test("Limit unter den Stand gesenkt: die erste Abweisung meldet", async () => {
    lege(300);
    mockSatz.stundenlimit = 200;
    expect((await uploads(5)).meldungen).toBe(1);
  });

  test("Versand nie bestaetigt: nach einer Minute meldet die naechste Abweisung, vorher nicht", async () => {
    lege(500);
    expect((await uploads(1)).meldungen).toBe(1);
    /* Jeder Upload rueckt die Uhr um 1 ms vor: Der dritte trifft genau MINUTE - 1,
       der naechste genau MINUTE. */
    jest.advanceTimersByTime(MINUTE - 1 - 3);
    expect((await uploads(3)).meldungen).toBe(0);
    expect((await uploads(3)).alle.map((e) => Boolean(e.justReached))).toEqual([true, false, false]);
  });

  test("bestaetigt: im selben Zeitfenster keine zweite, auch wenn zwischendurch Platz frei wird", async () => {
    lege(500);
    expect((await uploads(1)).meldungen).toBe(1);
    await counter.limitGemeldet(500);
    jest.advanceTimersByTime(30 * MINUTE);
    speicher.lege("stats/current", { ...stand(), recentAnalyses: imFenster(499) });
    expect((await uploads(5)).meldungen).toBe(0);
    jest.advanceTimersByTime(30 * MINUTE);
    speicher.lege("stats/current", { ...stand(), recentAnalyses: imFenster(500) });
    expect((await uploads(5)).meldungen).toBe(1); /* neues Fenster, wieder voll */
  });

  test("nach Boost oder Reset wird ein erneut volles Limit wieder gemeldet", async () => {
    lege(500);
    await uploads(1);
    await counter.limitGemeldet(500);
    await counter.boostLimit(100);
    speicher.lege("stats/current", { ...stand(), recentAnalyses: imFenster(600) });
    expect((await uploads(5)).meldungen).toBe(1);
    await counter.limitGemeldet(600);

    /* Zweimal zuruecksetzen: Beim zweiten Mal war genau dieses Limit schon gemeldet. */
    for (let i = 0; i < 2; i++) {
      await counter.resetCounter();
      speicher.lege("stats/current", { ...stand(), recentAnalyses: imFenster(500) });
      expect((await uploads(5)).meldungen).toBe(1);
      await counter.limitGemeldet(500);
    }
  });

  test("Bestaetigung der Datenbank verloren: der zweite Durchlauf meldet trotzdem", async () => {
    const { runTransaction } = speicher.datenbank;
    jest.spyOn(speicher.datenbank, "runTransaction").mockImplementationOnce(async (fn) => {
      await runTransaction(fn);
      return runTransaction(fn);
    });
    lege(500);
    expect((await uploads(1)).meldungen).toBe(1);
  });

  describe("der Zaehler ist ausgefallen, das Netz entscheidet", () => {
    beforeEach(() =>
      speicher.vor(({ art }) => {
        if (art === "transaktion") throw new Error("Datenbank klemmt");
      })
    );

    test("ueber dem Limit: die Abweisung meldet, je Instanz einmal in fuenf Minuten", async () => {
      lege(501);
      expect((await uploads(5)).meldungen).toBe(1);
      jest.advanceTimersByTime(5 * MINUTE);
      expect((await uploads(5)).meldungen).toBe(1);
    });

    test("schon gemeldet: keine zweite", async () => {
      lege(501, { limitMeldung: { limit: 500, gemeldetAm: Date.now() - MINUTE } });
      expect((await uploads(5)).meldungen).toBe(0);
    });
  });
});
