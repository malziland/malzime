"use strict";

/* stundenzaehler-wege.test.js — was der Einlass am Stundenzaehler und die
   Zahlen der Statistikseite an jedem Ausgang tun, und in welcher Reihenfolge
   (22.12.2026, vor dem Zerlegen von `checkAndIncrement` und `getStats`
   geschrieben).

   Hier haengt die Kostenbremse: Was INNERHALB der Transaktion gelesen und
   geschrieben wird, steht als "get" und "tx.…" zwischen "transaktion" und
   "transaktion-ende" im Ablauf. Die Regeln selbst pruefen
   zaehler-genau-einmal, stundenlimit-am-zustand und kostenbremse-netz. */

let mockSatz;
const mockNotiz = { notiere: () => {} };
jest.mock("../betriebsprofil", () => ({
  geltendeWerte: async () => {
    mockNotiz.notiere("satz");
    if (mockSatz instanceof Error) throw mockSatz;
    return mockSatz;
  },
}));
jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));

const speicher = require("./hilfen/speicher-datenbank");
const { mitschreiben } = require("./hilfen/ablauf");
const { SATZ } = require("../test-satz");
const counter = require("../counter");

const DOK = "stats/current";
const T = Date.parse("2026-08-28T08:00:00Z");
const LIMIT = 5;
const MIN = 60 * 1000;
let ablauf;

beforeEach(() => {
  jest.useFakeTimers({ now: T });
  jest.spyOn(Math, "random").mockReturnValue(0); /* die Marke ist dann die Uhrzeit des Einlasses */
  speicher.leeren();
  const mitschnitt = mitschreiben(speicher);
  ablauf = mitschnitt.ablauf;
  mockNotiz.notiere = mitschnitt.notiere;
  mockSatz = { werte: { ...SATZ, stundenlimit: LIMIT } };
  counter._netzMeldungZuruecksetzen();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const eintraege = (n) => Array.from({ length: n }, (_, i) => T - 30 * MIN + i * 1000);
const lege = (n, mehr = {}) => speicher.lege(DOK, { recentAnalyses: eintraege(n), ...mehr });
const abgebrochen = () => Object.assign(new Error("10 ABORTED: Sperre"), { code: 10 });
/* Die Transaktionen scheitern der Reihe nach mit diesen Fehlern (null: laeuft durch). */
const transaktionen = (...ausgaenge) =>
  speicher.vor(({ art }) => {
    const f = art === "transaktion" ? ausgaenge.shift() : null;
    if (f) throw f;
  });
const MELDUNG = { limit: LIMIT, reserviertAm: T, gemeldetAm: null, marke: T };
const VOLL_SEIT = (30 * MIN) / 1000;
const transaktion = (...schreiben) => ["transaktion", `get ${DOK}`, ...schreiben, "transaktion-ende"];
const update = (daten) => `tx.update ${DOK} ${JSON.stringify(daten)}`;

describe("checkAndIncrement: der Zaehler entscheidet", () => {
  const erlaubt = (count, mehr = {}) => ({
    allowed: true,
    retryAfterSeconds: 0,
    count,
    limit: LIMIT,
    hourlyTotal: count,
    justReached: false,
    stempel: T,
    ...mehr,
  });

  test("unter dem Limit: eintragen", async () => {
    lege(2);
    expect(await counter.checkAndIncrement()).toEqual(erlaubt(3));
    expect(ablauf).toEqual(["satz", ...transaktion(update({ recentAnalyses: [...eintraege(2), T] }))]);
  });

  test("abgelaufene Eintraege fallen beim Schreiben heraus", async () => {
    speicher.lege(DOK, { recentAnalyses: [T - 60 * MIN, T - 60 * MIN + 1] });
    expect(await counter.checkAndIncrement()).toEqual(erlaubt(2));
    expect(speicher.lies(DOK).recentAnalyses).toEqual([T - 60 * MIN + 1, T]);
  });

  test("das Dokument fehlt: anlegen", async () => {
    expect(await counter.checkAndIncrement()).toEqual(erlaubt(1));
    expect(ablauf).toEqual(["satz", ...transaktion(`tx.set ${DOK} {"recentAnalyses":[${T}]}`)]);
  });

  test("das Dokument fehlt, und schon der erste fuellt das Limit", async () => {
    mockSatz.werte.stundenlimit = 1;
    expect(await counter.checkAndIncrement()).toEqual(erlaubt(1, { limit: 1, justReached: true }));
    expect(speicher.lies(DOK)).toEqual({ recentAnalyses: [T], limitMeldung: { ...MELDUNG, limit: 1 } });
  });

  test("dieser Auftrag fuellt das Limit: Eintrag und Meldung in EINEM Schreibvorgang", async () => {
    lege(LIMIT - 1);
    expect(await counter.checkAndIncrement()).toEqual(erlaubt(LIMIT, { justReached: true }));
    expect(ablauf.slice(1)).toEqual(
      transaktion(update({ recentAnalyses: [...eintraege(LIMIT - 1), T], limitMeldung: MELDUNG }))
    );
  });

  const abgewiesen = (justReached) => erlaubt(LIMIT, { allowed: false, retryAfterSeconds: VOLL_SEIT, justReached });

  test("voll und noch nicht gemeldet: abweisen, nur die Meldung reservieren", async () => {
    lege(LIMIT);
    expect(await counter.checkAndIncrement()).toEqual(abgewiesen(true));
    expect(ablauf.slice(1)).toEqual(transaktion(update({ limitMeldung: MELDUNG })));
  });

  test("voll und schon gemeldet: abweisen, nichts schreiben", async () => {
    lege(LIMIT, { limitMeldung: { limit: LIMIT, gemeldetAm: T - MIN } });
    expect(await counter.checkAndIncrement()).toEqual(abgewiesen(false));
    expect(ablauf.slice(1)).toEqual(transaktion());
  });

  const verfallen = (imFenster) =>
    `log: ${JSON.stringify({
      step: "boost-verfallen",
      zurueckAuf: LIMIT,
      imFenster,
      hinweis: "Der zeitlich befristete Boost ist abgelaufen und wurde gerade nicht gebraucht.",
    })}`;

  test("abgelaufener Boost: Protokollzeile, dann zurueckschreiben", async () => {
    lege(1, { limit: 8, limitBis: T - 1 });
    expect(await counter.checkAndIncrement()).toEqual(erlaubt(2));
    expect(ablauf.slice(1)).toEqual(
      transaktion(verfallen(2), update({ recentAnalyses: [...eintraege(1), T], limit: null, limitBis: null }))
    );
  });

  test("abgelaufener Boost, und dieser Auftrag fuellt das Grundlimit", async () => {
    lege(LIMIT - 1, { limit: 8, limitBis: T - 1 });
    expect((await counter.checkAndIncrement()).justReached).toBe(true);
    expect(speicher.lies(DOK)).toEqual({
      recentAnalyses: [...eintraege(LIMIT - 1), T],
      limit: null,
      limitBis: null,
      limitMeldung: MELDUNG,
    });
  });

  test("laufender Boost: sein Limit gilt und bleibt stehen", async () => {
    lege(LIMIT, { limit: 8, limitBis: T + 1 });
    expect(await counter.checkAndIncrement()).toEqual(erlaubt(LIMIT + 1, { limit: 8 }));
    expect(speicher.lies(DOK).limit).toBe(8);
  });

  test.each([
    ["mitten im Fenster", 1, false],
    ["der eigene Eintrag fuellte das Limit", LIMIT - 1, true],
  ])("Bestaetigung verloren (%s): der zweite Durchlauf schreibt nichts mehr", async (_name, n, justReached) => {
    lege(n);
    const { runTransaction } = speicher.datenbank;
    jest.spyOn(speicher.datenbank, "runTransaction").mockImplementationOnce(async (fn) => {
      await runTransaction(fn);
      return runTransaction(fn);
    });
    expect(await counter.checkAndIncrement()).toEqual(erlaubt(n + 1, { justReached }));
    expect(ablauf.filter((z) => z.startsWith("tx."))).toHaveLength(1);
  });

  test("ein fremder Eintrag mit derselben Marke verschluckt den ersten Durchlauf nicht", async () => {
    speicher.lege(DOK, { recentAnalyses: [T] });
    expect(await counter.checkAndIncrement()).toEqual(erlaubt(2));
    expect(speicher.lies(DOK).recentAnalyses).toEqual([T, T]);
  });
});

describe("checkAndIncrement: ohne Einstellungssatz", () => {
  test.each([
    ["kein Satz", () => (mockSatz = { werte: null })],
    ["Lesen wirft", () => (mockSatz = new Error("weg"))],
  ])("%s: Fehlerzeile, eingelassen, Datenbank nicht angefasst", async (_name, vorbereiten) => {
    vorbereiten();
    expect(await counter.checkAndIncrement()).toEqual({
      allowed: true,
      count: 0,
      limit: null,
      grund: "kein-einstellungssatz",
    });
    expect(ablauf).toHaveLength(2);
    expect(JSON.parse(ablauf[1].replace("error: ", ""))).toMatchObject({
      severity: "ERROR",
      step: "counter",
      grund: "kein-einstellungssatz",
    });
  });
});

describe("checkAndIncrement: der Zaehler faellt aus", () => {
  const uebernommen = (grund, imFenster, entscheidung) =>
    `log: ${JSON.stringify({
      step: "kostenbremse",
      status: "netz-hat-uebernommen",
      grund,
      imFenster,
      limit: LIMIT,
      entscheidung,
    })}`;
  const vomNetz = (count, mehr) => ({
    allowed: true,
    count,
    limit: LIMIT,
    retryAfterSeconds: 0,
    notbremse: true,
    justReached: false,
    stempel: T,
    nachtragNoetig: true,
    ...mehr,
  });
  const GEGRIFFEN = `error: ${JSON.stringify({
    severity: "ERROR",
    alert: "notbremse-gegriffen",
    message: "Der Stundenzaehler ist ausgefallen — die Notbremse hat uebernommen und blockiert.",
    imFenster: LIMIT,
    limit: LIMIT,
  })}`;

  test("dreimal ABORTED: Pausen von 80 und 160 ms, dann das Netz", async () => {
    lege(2);
    transaktionen(abgebrochen(), abgebrochen(), abgebrochen());
    const fertig = counter.checkAndIncrement();
    const wieOft = () => ablauf.filter((z) => z === "transaktion").length;
    await jest.advanceTimersByTimeAsync(79);
    expect(wieOft()).toBe(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(wieOft()).toBe(2);
    await jest.advanceTimersByTimeAsync(159);
    expect(wieOft()).toBe(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(await fertig).toEqual(vomNetz(2, { error: "10 ABORTED: Sperre" }));
    expect(ablauf).toEqual([
      "satz",
      "transaktion",
      "transaktion",
      "transaktion",
      `get ${DOK}`,
      uebernommen("aborted-retries-exhausted", 2, "eingelassen"),
    ]);
  });

  test("ABORTED nur im Text, danach geht es: derselbe Einlass behaelt seine Marke", async () => {
    lege(2);
    transaktionen(new Error("aborted wegen Andrang"), null);
    const fertig = counter.checkAndIncrement();
    await jest.advanceTimersByTimeAsync(80);
    expect(await fertig).toMatchObject({ allowed: true, count: 3, stempel: T });
    expect(speicher.lies(DOK).recentAnalyses.at(-1)).toBe(T);
  });

  test.each([
    ["anderer Fehler", () => new Error("weg"), "weg"],
    ["Fehler ohne Meldung", () => ({}), undefined],
  ])("%s: kein zweiter Versuch, sofort das Netz", async (_name, f, error) => {
    lege(2);
    transaktionen(f());
    expect(await counter.checkAndIncrement()).toEqual(vomNetz(2, { error }));
    expect(ablauf).toEqual(["satz", "transaktion", `get ${DOK}`, uebernommen("firestore-error", 2, "eingelassen")]);
  });

  test("das Netz weist ab: erst die Alarmzeile, dann der Hinweis; kein Nachtrag", async () => {
    lege(LIMIT);
    transaktionen(new Error("weg"));
    expect(await counter.checkAndIncrement()).toEqual(
      vomNetz(LIMIT, {
        allowed: false,
        retryAfterSeconds: VOLL_SEIT,
        justReached: true,
        error: "weg",
        nachtragNoetig: false,
      })
    );
    expect(ablauf.slice(2)).toEqual([`get ${DOK}`, GEGRIFFEN, uebernommen("firestore-error", LIMIT, "blockiert")]);
  });

  test("auch das Netz reisst: laut, und eingelassen", async () => {
    transaktionen(new Error("weg"));
    speicher.vor(({ art }) => {
      if (art === "get") throw new Error("ganz weg");
    });
    expect(await counter.checkAndIncrement()).toEqual({
      allowed: true,
      retryAfterSeconds: 0,
      count: -1,
      limit: null,
      error: "weg",
      stempel: T,
      nachtragNoetig: true,
    });
    expect(ablauf.slice(2)).toEqual([
      `get ${DOK}`,
      `error: ${JSON.stringify({
        severity: "ERROR",
        alert: "notbremse-fehlgeschlagen",
        message: "Weder Zaehler noch Notbremse verfuegbar — KEINE Kostenbremse aktiv.",
        error: "ganz weg",
      })}`,
    ]);
  });

  describe("Zeitlimit", () => {
    const TEXT = "Zeitlimit 2000 ms fuer den Stundenzaehler";
    let loslassen;
    beforeEach(() =>
      speicher.vor(({ art }) => (art === "transaktion" ? new Promise((r) => (loslassen = r)) : undefined))
    );
    const bisZumNetz = async () => {
      const fertig = counter.checkAndIncrement();
      await jest.advanceTimersByTimeAsync(1999);
      expect(ablauf).toEqual(["satz", "transaktion"]);
      await jest.advanceTimersByTimeAsync(1);
      return fertig;
    };
    const spaeter = async (ms = 0) => {
      await jest.advanceTimersByTimeAsync(ms);
      ablauf.length = 0;
      loslassen();
      await jest.advanceTimersByTimeAsync(0);
    };

    test("nach genau zwei Sekunden das Netz, kein zweiter Versuch; der Nachlauf traegt ein", async () => {
      lege(2);
      expect(await bisZumNetz()).toEqual(vomNetz(2, { error: TEXT }));
      expect(ablauf.slice(2)).toEqual([`get ${DOK}`, uebernommen("zeitlimit-kein-retry", 2, "eingelassen")]);
      await spaeter();
      expect(ablauf).toEqual([`get ${DOK}`, update({ recentAnalyses: [...eintraege(2), T] }), "transaktion-ende"]);
    });

    test("der Nachlauf findet den Nachtrag des Arbeiters: nichts schreiben", async () => {
      lege(2);
      await bisZumNetz();
      lege(0, { recentAnalyses: [...eintraege(2), T] });
      await spaeter();
      expect(ablauf).toEqual([`get ${DOK}`, "transaktion-ende"]);
    });

    test("vom Netz abgewiesen: der Nachlauf traegt nichts ein, auch wenn wieder Platz ist", async () => {
      lege(LIMIT);
      expect((await bisZumNetz()).allowed).toBe(false);
      lege(0);
      await spaeter();
      expect(ablauf).toEqual([`get ${DOK}`]);
      expect(speicher.lies(DOK).recentAnalyses).toEqual([]);
    });

    test("inzwischen freigegeben: der Nachlauf traegt nichts ein", async () => {
      lege(2);
      const { stempel } = await bisZumNetz();
      const nachlaufWartet = loslassen;
      const frei = counter.releaseHourlySlot(stempel);
      await jest.advanceTimersByTimeAsync(0);
      loslassen();
      await frei;
      loslassen = nachlaufWartet;
      await spaeter();
      expect(speicher.lies(DOK).recentAnalyses).toEqual(eintraege(2));
    });

    test.each([
      [58000, 3],
      [58001, 2],
    ])("Nachlauf %i ms nach dem Zeitlimit: danach stehen %i im Fenster", async (ms, anzahl) => {
      lege(2);
      await bisZumNetz();
      await spaeter(ms);
      expect(speicher.lies(DOK).recentAnalyses).toHaveLength(anzahl);
    });

    test("ist der Zaehler rechtzeitig fertig, bleibt keine Uhr zurueck", async () => {
      lege(2);
      const fertig = counter.checkAndIncrement();
      await jest.advanceTimersByTimeAsync(1999);
      loslassen();
      expect((await fertig).count).toBe(3);
      await jest.advanceTimersByTimeAsync(0);
      expect(jest.getTimerCount()).toBe(0);
    });
  });
});

describe("getStats", () => {
  const SUMMEN = "stats/totals";
  const HEUTE = { todayDate: "2026-08-28", weekStart: "2026-08-24", monthKey: "2026-08", yearKey: "2026" };
  const ZAHLEN = { today: 1, week: 2, month: 3, year: 4, allTime: 5 };
  const NULL = { today: 0, week: 0, month: 0, year: 0, allTime: 0 };
  const LESEN = ["satz", `get ${DOK}`, `get ${SUMMEN}`];
  const stand = (count, mehr = {}) => ({
    count,
    limit: LIMIT,
    limitActive: false,
    retryAfterSeconds: 0,
    hourlyTotal: count,
    ...mehr,
  });

  test("leere Datenbank: ueberall 0", async () => {
    expect(await counter.getStats()).toEqual({ current: stand(0), totals: NULL });
    expect(ablauf).toEqual(LESEN);
  });

  test("alle Zahlen von heute", async () => {
    lege(LIMIT - 1);
    speicher.lege(SUMMEN, { ...HEUTE, ...ZAHLEN });
    expect(await counter.getStats()).toEqual({ current: stand(LIMIT - 1), totals: ZAHLEN });
  });

  test("Limit erreicht: mit Wartezeit", async () => {
    lege(LIMIT);
    expect((await counter.getStats()).current).toEqual(
      stand(LIMIT, { limitActive: true, retryAfterSeconds: VOLL_SEIT })
    );
  });

  test("ein laufender Boost zeigt sein Limit", async () => {
    lege(LIMIT, { limit: 8, limitBis: T + 1 });
    expect((await counter.getStats()).current).toEqual(stand(LIMIT, { limit: 8 }));
  });

  test.each([
    ["todayDate", "today"],
    ["weekStart", "week"],
    ["monthKey", "month"],
    ["yearKey", "year"],
  ])("ist %s veraltet, wird nur %s zu 0", async (schluessel, feld) => {
    speicher.lege(SUMMEN, { ...HEUTE, ...ZAHLEN, [schluessel]: "alt" });
    expect((await counter.getStats()).totals).toEqual({ ...ZAHLEN, [feld]: 0 });
  });

  test("fehlen die Zahlen bei passenden Schluesseln, steht 0", async () => {
    speicher.lege(SUMMEN, HEUTE);
    expect((await counter.getStats()).totals).toEqual(NULL);
  });

  test.each([
    ["ohne Satz", () => (mockSatz = { werte: null }), /Grundlimit fehlt/],
    ["Satz wirft", () => (mockSatz = new Error("weg")), /Grundlimit fehlt/],
    [
      "Datenbank weg",
      () =>
        speicher.vor(({ pfad }) => {
          if (pfad === SUMMEN) throw new Error("Summen weg");
        }),
      /Summen weg/,
    ],
  ])("%s: null und eine Warnzeile", async (_name, vorbereiten, muster) => {
    lege(1, { windowMinutes: 60 });
    vorbereiten();
    expect(await counter.getStats()).toBeNull();
    expect(ablauf.slice(0, 3)).toEqual(LESEN);
    expect(ablauf).toHaveLength(4);
    expect(ablauf[3]).toMatch(/^log: \{"warning":"stats-read-error"/);
    expect(ablauf[3]).toMatch(muster);
  });
});
