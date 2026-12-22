"use strict";

/* minutenwachen-wege.test.js — was Guthaben-, Wartezeit- und Werbe-Wache an
   jedem Ausgang tun, und in welcher Reihenfolge (22.12.2026, vor dem Zerlegen
   von `pruefeGuthaben`, `pruefeWartezeit` und `durchgang` geschrieben).

   Datenbankschritte, Nachricht und Protokollzeilen stehen in EINEM Ablauf. */

jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));

const speicher = require("./hilfen/speicher-datenbank");
const { mitschreiben } = require("./hilfen/ablauf");
const guthaben = require("../guthaben-wache");
const wartezeit = require("../wartezeit-wache");
const werbung = require("../werbe-wache");

const T = Date.UTC(2027, 0, 11, 8, 0, 0);
const MIN = 60 * 1000;

let ablauf;
let notiere;
let antwort; /* was der Versandweg tut: true, false oder ein Fehler */
const melder = async (text) => {
  notiere("push", text);
  if (antwort instanceof Error) throw antwort;
  return antwort;
};
const wirftSofort = () => {
  notiere("push wirft sofort");
  throw new Error("kaputt");
};
/* Der n-te Zugriff dieser Art scheitert (n = "immer": jeder). */
const stoere = (art, n = 1, code = "unavailable") => {
  let gesehen = 0;
  speicher.vor((z) => {
    if (z.art !== art) return;
    gesehen += 1;
    if (n === "immer" || gesehen === n) throw Object.assign(new Error("Datenbank weg"), { code });
  });
};
const neu = () => {
  jest.restoreAllMocks();
  speicher.leeren();
  ({ ablauf, notiere } = mitschreiben(speicher));
};

beforeEach(() => {
  neu();
  antwort = true;
  guthaben._zuruecksetzen();
  wartezeit._zuruecksetzen();
  werbung._zuruecksetzen();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/* Ein Zugriff, der nie antwortet: nach `ms` ist die Zeitgrenze da. */
async function mitHaengendem(art, lauf, ms) {
  jest.useFakeTimers({ now: T });
  speicher.vor((z) => (z.art === art ? new Promise(() => {}) : undefined));
  const fertig = lauf();
  await jest.advanceTimersByTimeAsync(ms - 1);
  const vorher = ablauf.filter((z) => z.includes("nicht-messbar")).length;
  await jest.advanceTimersByTimeAsync(1);
  return { ergebnis: await fertig, vorher };
}

describe("Guthaben-Wache", () => {
  const DOK = "stats/guthaben-wache";
  const lauf = (m = melder) => guthaben.pruefeGuthaben({ melder: m, jetzt: T });
  const lege = (mehr) => speicher.lege(DOK, { letzteAblehnung: T - 2 * MIN, code: "2308", ...mehr });
  const RESERVIEREN = [
    `get ${DOK}`,
    "transaktion",
    `get ${DOK}`,
    `tx.set ${DOK} {"reserviertBis":${T + 5 * MIN},"lauf":"LAUF"} {"merge":true}`,
    "transaktion-ende",
  ];
  const PUSH = `push ${guthaben.baueMeldung("2308", T - 2 * MIN)}`;
  const zeile = (status, code = "2308") =>
    `warn: ${JSON.stringify({ severity: "WARNING", step: "guthaben-wache", status, code })}`;
  const blind = (n, code = "unavailable") =>
    `${n >= 5 ? "error" : "warn"}: ${JSON.stringify({
      severity: n >= 5 ? "ERROR" : "WARNING",
      step: "guthaben-wache",
      warning: "guthaben-wache-nicht-messbar",
      laeufeInFolge: n,
      code,
    })}`;

  test("nichts zu melden: ein Lesezugriff, sonst nichts", async () => {
    expect(await lauf()).toEqual({ status: "im-rahmen" });
    expect(ablauf).toEqual([`get ${DOK}`]);
  });

  test("faellig: reservieren, senden, Protokollzeile, erst dann die Marke", async () => {
    lege();
    expect(await lauf()).toEqual({ status: "gemeldet" });
    expect(ablauf).toEqual([...RESERVIEREN, PUSH, zeile("gemeldet"), `set ${DOK} {"letzteMeldung":${T}}`]);
  });

  test("ohne vermerkten Code: null in der Zeile", async () => {
    lege({ code: undefined });
    await lauf();
    expect(ablauf[5]).toBe(`push ${guthaben.baueMeldung(null, T - 2 * MIN)}`);
    expect(ablauf[6]).toBe(zeile("gemeldet", null));
  });

  test.each([
    ["Versandweg meldet false", () => (antwort = false), true],
    ["Versandweg meldet etwas anderes als true", () => (antwort = "ok"), true],
    ["Versandweg wirft", () => (antwort = new Error("ntfy weg")), true],
    ["kein Versandweg", () => {}, false],
  ])("nicht zugestellt (%s): keine Marke", async (_name, vorbereiten, mitWeg) => {
    lege();
    vorbereiten();
    expect(await lauf(mitWeg ? melder : null)).toEqual({ status: "nicht-zugestellt" });
    expect(ablauf).toEqual([...RESERVIEREN, ...(mitWeg ? [PUSH] : []), zeile("nicht-zugestellt")]);
  });

  test("reserviert: keine Nachricht, keine Zeile", async () => {
    lege({ reserviertBis: T + 1 });
    expect(await lauf()).toEqual({ status: "reserviert" });
    expect(ablauf).toEqual([`get ${DOK}`, "transaktion", `get ${DOK}`, "transaktion-ende"]);
  });

  test("ein anderer Lauf meldet zwischen Lesen und Reservieren: im Rahmen", async () => {
    lege();
    speicher.vor(({ art }) => {
      if (art === "transaktion") lege({ letzteMeldung: T });
    });
    expect(await lauf()).toEqual({ status: "im-rahmen" });
    expect(ablauf).toEqual([`get ${DOK}`, "transaktion", `get ${DOK}`, "transaktion-ende"]);
  });

  test("nicht messbar: vier Warnungen, ab der fuenften ERROR", async () => {
    stoere("get", "immer");
    for (let i = 0; i < 6; i += 1) expect(await lauf()).toEqual({ status: "nicht-messbar" });
    expect(ablauf.filter((z) => z !== `get ${DOK}`)).toEqual([1, 2, 3, 4, 5, 6].map((n) => blind(n)));
  });

  test("die Marke scheitert nach dem Versand: gemeldet-Zeile UND Ausfallzeile", async () => {
    lege();
    stoere("set");
    expect(await lauf()).toEqual({ status: "nicht-messbar" });
    expect(ablauf.slice(5)).toEqual([PUSH, zeile("gemeldet"), `set ${DOK} {"letzteMeldung":${T}}`, blind(1)]);
  });

  test.each([
    ["im Rahmen", {}, "im-rahmen", 1],
    ["gemeldet", { letzteAblehnung: T }, "gemeldet", 1],
    ["reserviert", { letzteAblehnung: T, reserviertBis: T + 1 }, "reserviert", 3],
  ])("Zaehlung der Ausfaelle nach einem Lauf %s", async (_name, dok, status, danach) => {
    stoere("get", "immer");
    await lauf();
    await lauf();
    neu();
    speicher.lege(DOK, dok);
    expect(await lauf()).toEqual({ status });
    neu();
    stoere("get");
    await lauf();
    expect(ablauf[1]).toBe(blind(danach));
  });

  test("auch ein Lauf ohne Zustellung beendet die Zaehlung", async () => {
    stoere("get", "immer");
    await lauf();
    neu();
    lege();
    antwort = false;
    await lauf();
    neu();
    stoere("get");
    await lauf();
    expect(ablauf[1]).toBe(blind(1));
  });

  test("ein Versandweg, der sofort wirft: nicht zugestellt, keine Marke", async () => {
    lege();
    expect(await lauf(wirftSofort)).toEqual({ status: "nicht-zugestellt" });
    expect(ablauf).toEqual([...RESERVIEREN, "push wirft sofort", zeile("nicht-zugestellt")]);
  });

  test.each(["get", "transaktion"])("haengt die Datenbank (%s), ist nach fuenf Sekunden Schluss", async (art) => {
    lege();
    const { ergebnis, vorher } = await mitHaengendem(art, lauf, 5000);
    expect(vorher).toBe(0);
    expect(ergebnis).toEqual({ status: "nicht-messbar" });
    expect(ablauf.at(-1)).toBe(blind(1, "zeitgrenze"));
  });

  test("haengt die Marke nach dem Versand, ist nach fuenf Sekunden Schluss", async () => {
    lege();
    const { ergebnis, vorher } = await mitHaengendem("set", lauf, 5000);
    expect([vorher, ergebnis]).toEqual([0, { status: "nicht-messbar" }]);
  });
});

describe("Wartezeit-Wache", () => {
  const DOK = "stats/wartezeit-wache";
  const lauf = (m = melder) => wartezeit.pruefeWartezeit({ melder: m, jetzt: T });
  const wartend = (id, seitMs) => speicher.lege(`jobs/${id}`, { status: "queued", createdAt: T - seitMs });
  const gestartet = (id, wartezeitMs, vorMs) =>
    speicher.lege(`jobs/${id}`, { status: "done", createdAt: T - vorMs - wartezeitMs, startedAt: T - vorMs });
  const MESSEN = ["abfrage jobs", "abfrage jobs"];
  const MARKE = [
    "transaktion",
    `get ${DOK}`,
    `tx.set ${DOK} {"letzterAlarm":${T},"lauf":"LAUF"} {"merge":true}`,
    "transaktion-ende",
  ];
  const zurueck = (vorher) => [
    "transaktion",
    `get ${DOK}`,
    `tx.set ${DOK} {"letzterAlarm":${vorher}} {"merge":true}`,
    "transaktion-ende",
  ];
  const push = (ms, n) => `push ${wartezeit.baueMeldung(ms, n)}`;
  const gemeldet = (laengsteMs, wartende) =>
    `warn: ${JSON.stringify({ severity: "WARNING", step: "wartezeit-wache", status: "gemeldet", laengsteMs, wartende })}`;
  const nichtZugestellt = (markeZurueckgenommen, laengsteMs, wartende) =>
    `warn: ${JSON.stringify({
      severity: "WARNING",
      step: "wartezeit-wache",
      status: "nicht-zugestellt",
      warning: "wartezeit-wache-nicht-zugestellt",
      markeZurueckgenommen,
      laengsteMs,
      wartende,
    })}`;
  const blind = (n, code = "unavailable") =>
    `${n >= 5 ? "error" : "warn"}: ${JSON.stringify({
      severity: n >= 5 ? "ERROR" : "WARNING",
      step: "wartezeit-wache",
      warning: "wartezeit-wache-nicht-messbar",
      laeufeInFolge: n,
      code,
      art: "Error",
    })}`;

  test("niemand wartet: zwei Abfragen, laengste Wartezeit 0", async () => {
    expect(await lauf()).toEqual({ status: "im-rahmen", laengsteMs: 0 });
    expect(ablauf).toEqual(MESSEN);
  });

  test("im Rahmen: die laengere der beiden Messungen zaehlt", async () => {
    wartend("a", 2 * MIN);
    gestartet("b", 4 * MIN, MIN);
    expect(await lauf()).toEqual({ status: "im-rahmen", laengsteMs: 4 * MIN });
    wartend("c", 5 * MIN);
    expect(await lauf()).toEqual({ status: "im-rahmen", laengsteMs: 5 * MIN });
    expect(ablauf).toEqual([...MESSEN, ...MESSEN]);
  });

  test("zu lang: Marke, Zaehlen, Nachricht, Protokollzeile", async () => {
    wartend("a", 6 * MIN);
    wartend("b", MIN);
    expect(await lauf()).toEqual({ status: "gemeldet", laengsteMs: 6 * MIN, wartende: 2 });
    expect(ablauf).toEqual([...MESSEN, ...MARKE, "zaehlen jobs", push(6 * MIN, 2), gemeldet(6 * MIN, 2)]);
  });

  test("die Zahl der Wartenden ist nicht lesbar: gemeldet wird trotzdem", async () => {
    gestartet("a", 7 * MIN, MIN);
    stoere("zaehlen");
    expect(await lauf()).toEqual({ status: "gemeldet", laengsteMs: 7 * MIN, wartende: null });
    expect(ablauf).toEqual([...MESSEN, ...MARKE, "zaehlen jobs", push(7 * MIN, null), gemeldet(7 * MIN, null)]);
  });

  test("Ruhezeit: eine Zeile, keine Nachricht", async () => {
    wartend("a", 6 * MIN);
    speicher.lege(DOK, { letzterAlarm: T - 30 * MIN + 1 });
    expect(await lauf()).toEqual({ status: "ruhezeit", laengsteMs: 6 * MIN });
    expect(ablauf).toEqual([
      ...MESSEN,
      "transaktion",
      `get ${DOK}`,
      "transaktion-ende",
      `log: ${JSON.stringify({ step: "wartezeit-wache", status: "ruhezeit", laengsteMs: 6 * MIN })}`,
    ]);
  });

  test.each([
    ["Versandweg meldet false", () => (antwort = false), true],
    ["Versandweg wirft", () => (antwort = new Error("ntfy weg")), true],
    ["kein Versandweg", () => {}, false],
  ])("nicht zugestellt (%s): die alte Marke kommt zurueck", async (_name, vorbereiten, mitWeg) => {
    wartend("a", 6 * MIN);
    speicher.lege(DOK, { letzterAlarm: T - 40 * MIN });
    vorbereiten();
    expect(await lauf(mitWeg ? melder : null)).toEqual({
      status: "nicht-zugestellt",
      laengsteMs: 6 * MIN,
      wartende: 1,
    });
    expect(ablauf).toEqual([
      ...MESSEN,
      ...MARKE,
      "zaehlen jobs",
      ...(mitWeg ? [push(6 * MIN, 1)] : []),
      ...zurueck(T - 40 * MIN),
      nichtZugestellt(true, 6 * MIN, 1),
    ]);
  });

  test("nicht zugestellt, und die Marke laesst sich nicht zuruecknehmen: die Zeile sagt es", async () => {
    wartend("a", 6 * MIN);
    antwort = false;
    stoere("transaktion", 2);
    expect((await lauf()).status).toBe("nicht-zugestellt");
    expect(ablauf.slice(-2)).toEqual(["transaktion", nichtZugestellt(false, 6 * MIN, 1)]);
  });

  test("nicht messbar: vier Warnungen, ab der fuenften ERROR", async () => {
    stoere("abfrage", "immer");
    for (let i = 0; i < 6; i += 1) expect(await lauf()).toEqual({ status: "nicht-messbar" });
    expect(ablauf.filter((z) => z !== "abfrage jobs")).toEqual([1, 2, 3, 4, 5, 6].map((n) => blind(n)));
  });

  test("scheitert die Marke, gilt der Lauf als nicht messbar, und nichts geht hinaus", async () => {
    wartend("a", 6 * MIN);
    stoere("transaktion", "immer");
    expect(await lauf()).toEqual({ status: "nicht-messbar" });
    expect(await lauf()).toEqual({ status: "nicht-messbar" });
    expect(ablauf).toEqual([...MESSEN, "transaktion", blind(1), ...MESSEN, "transaktion", blind(2)]);
  });

  test.each([
    ["im Rahmen", () => {}],
    ["Ruhezeit", () => (wartend("a", 6 * MIN), speicher.lege(DOK, { letzterAlarm: T }))],
    ["gemeldet", () => wartend("a", 6 * MIN)],
  ])("ein Lauf mit Messung (%s) beendet die Zaehlung", async (_name, vorbereiten) => {
    stoere("abfrage", "immer");
    await lauf();
    neu();
    vorbereiten();
    await lauf();
    neu();
    stoere("abfrage");
    await lauf();
    expect(ablauf.at(-1)).toBe(blind(1));
  });

  test("ein Versandweg, der sofort wirft: Die alte Marke kommt zurueck, der Alarm bleibt moeglich", async () => {
    wartend("a", 6 * MIN);
    speicher.lege(DOK, { letzterAlarm: T - 40 * MIN });
    expect(await lauf(wirftSofort)).toEqual({ status: "nicht-zugestellt", laengsteMs: 6 * MIN, wartende: 1 });
    expect(ablauf).toEqual([
      ...MESSEN,
      ...MARKE,
      "zaehlen jobs",
      "push wirft sofort",
      ...zurueck(T - 40 * MIN),
      nichtZugestellt(true, 6 * MIN, 1),
    ]);
  });

  test("haengt die Messung, ist nach fuenf Sekunden Schluss", async () => {
    const { ergebnis, vorher } = await mitHaengendem("abfrage", lauf, 5000);
    expect([vorher, ergebnis]).toEqual([0, { status: "nicht-messbar" }]);
    expect(ablauf.at(-1)).toBe(blind(1, "zeitgrenze"));
  });

  test("haengt das Zaehlen der Wartenden, geht die Nachricht nach fuenf Sekunden ohne Zahl hinaus", async () => {
    wartend("a", 6 * MIN);
    const { ergebnis } = await mitHaengendem("zaehlen", lauf, 5000);
    expect(ergebnis).toEqual({ status: "gemeldet", laengsteMs: 6 * MIN, wartende: null });
  });

  test("kommt die Marke erst nach der Zeitgrenze an, wird sie zurueckgenommen", async () => {
    jest.useFakeTimers({ now: T });
    wartend("a", 6 * MIN);
    let loslassen;
    let erste = true;
    speicher.vor(({ art }) => {
      if (art !== "transaktion" || !erste) return undefined;
      erste = false;
      return new Promise((r) => (loslassen = r));
    });
    const fertig = lauf();
    await jest.advanceTimersByTimeAsync(5000);
    expect(await fertig).toEqual({ status: "nicht-messbar" });
    expect(ablauf).toEqual([...MESSEN, "transaktion", blind(1, "zeitgrenze")]);
    loslassen();
    await jest.advanceTimersByTimeAsync(0);
    expect(ablauf.slice(4)).toEqual([...MARKE.slice(1), ...zurueck(null)]);
  });
});

describe("Werbe-Wache", () => {
  const DOK = "stats/werbe-wache";
  const BIS = T - 30 * 1000;
  const SEIT = T - 40 * MIN;
  const lauf = (m = melder) => werbung.pruefeWerbung({ melder: m, jetzt: T });
  const LEER = {
    geprueftBis: null,
    ausfallSeit: null,
    letzterFehlversuch: null,
    fehlversuche: 0,
    gemeldetFuer: null,
    reserviertFuer: null,
    reserviertBis: null,
  };
  /* Neun Fehlversuche seit 40 Minuten; der zehnte macht es zur Nachricht. */
  const AUSFALL = {
    ...LEER,
    ausfallSeit: SEIT,
    letzterFehlversuch: T - 5 * MIN,
    fehlversuche: 9,
    geprueftBis: BIS - MIN,
  };
  const auftrag = (id, vorMs, werbeAufruf) =>
    speicher.lege(`jobs/${id}`, { finishedAt: T - vorMs, kennzahlen: { werbeAufruf } });
  const LESEN = [`get ${DOK}`, "abfrage jobs"];
  const schreiben = (stand) => [
    "transaktion",
    `get ${DOK}`,
    `tx.set ${DOK} ${JSON.stringify({ ...stand, lauf: "LAUF" })}`,
    "transaktion-ende",
  ];
  const FAELLIG = {
    ...AUSFALL,
    geprueftBis: BIS,
    letzterFehlversuch: T - MIN,
    fehlversuche: 10,
    reserviertFuer: SEIT,
    reserviertBis: T + 5 * MIN,
  };
  const ZAHLEN = { fehlversuche: 10, dauerMs: 39 * MIN };
  const PUSH = `push ${werbung.baueMeldung(FAELLIG)}`;
  const zeile = (status, mehr = {}, nachher = {}) =>
    `warn: ${JSON.stringify({ severity: "WARNING", step: "werbe-wache", status, ...mehr, ...ZAHLEN, ...nachher })}`;
  const blind = (n, mehr = {}, code = "unavailable", art = "Error") =>
    `${n >= 5 ? "error" : "warn"}: ${JSON.stringify({
      severity: n >= 5 ? "ERROR" : "WARNING",
      step: "werbe-wache",
      warning: "werbe-wache-nicht-messbar",
      laeufeInFolge: n,
      ...mehr,
      code,
      art,
    })}`;

  test("nichts Neues: gelesen, nichts geschrieben", async () => {
    expect(await lauf()).toEqual({ status: "im-rahmen", fehlversuche: 0 });
    expect(ablauf).toEqual(LESEN);
  });

  test("nichts Neues im laufenden Ausfall", async () => {
    speicher.lege(DOK, AUSFALL);
    expect(await lauf()).toEqual({ status: "ausfall-laeuft", fehlversuche: 9 });
    expect(ablauf).toEqual(LESEN);
  });

  test("schon bis zum Rand geprueft: keine Abfrage", async () => {
    speicher.lege(DOK, { ...AUSFALL, geprueftBis: BIS });
    expect(await lauf()).toEqual({ status: "ausfall-laeuft", fehlversuche: 9 });
    expect(ablauf).toEqual([`get ${DOK}`]);
  });

  test("ein gelungener Aufruf beendet den Ausfall", async () => {
    speicher.lege(DOK, AUSFALL);
    auftrag("a", MIN, "ok");
    expect(await lauf()).toEqual({ status: "im-rahmen", fehlversuche: 0, dauerMs: 0 });
    expect(ablauf).toEqual([...LESEN, ...schreiben({ ...LEER, geprueftBis: BIS })]);
  });

  test("ein Fehlversuch, noch kein langer Ausfall", async () => {
    auftrag("a", MIN, "leer");
    expect(await lauf()).toEqual({ status: "ausfall-laeuft", fehlversuche: 1, dauerMs: 0 });
    expect(ablauf).toEqual([
      ...LESEN,
      ...schreiben({ ...LEER, geprueftBis: BIS, ausfallSeit: T - MIN, letzterFehlversuch: T - MIN, fehlversuche: 1 }),
    ]);
  });

  test("langer Ausfall: reservieren, senden, Marke, erst dann die Protokollzeile", async () => {
    speicher.lege(DOK, AUSFALL);
    auftrag("a", MIN, "leer");
    expect(await lauf()).toEqual({ status: "gemeldet", ...ZAHLEN });
    expect(ablauf).toEqual([
      ...LESEN,
      ...schreiben(FAELLIG),
      PUSH,
      `set ${DOK} {"gemeldetFuer":${SEIT}}`,
      zeile("gemeldet"),
    ]);
  });

  test("nichts Neues, aber eine abgelaufene Reservierung: der Stand wandert nicht weiter", async () => {
    const stand = { ...FAELLIG, geprueftBis: BIS - MIN, reserviertBis: T };
    speicher.lege(DOK, stand);
    expect(await lauf()).toEqual({ status: "gemeldet", ...ZAHLEN });
    expect(ablauf.slice(0, 6)).toEqual([...LESEN, ...schreiben({ ...stand, reserviertBis: T + 5 * MIN })]);
  });

  test("scheitert die Marke, steht es in der Zeile, und es gilt als gemeldet", async () => {
    speicher.lege(DOK, AUSFALL);
    auftrag("a", MIN, "leer");
    stoere("set");
    expect(await lauf()).toEqual({ status: "gemeldet", ...ZAHLEN });
    expect(ablauf.at(-1)).toBe(zeile("gemeldet", {}, { warning: "werbe-wache-marke-nicht-gesetzt" }));
  });

  test.each([
    ["Versandweg meldet false", () => (antwort = false), melder, true],
    ["Versandweg wirft", () => (antwort = new Error("ntfy weg")), melder, true],
    ["Versandweg wirft sofort", () => {}, wirftSofort, "push wirft sofort"],
    ["kein Versandweg", () => {}, null, false],
  ])("nicht zugestellt (%s): keine Marke", async (_name, vorbereiten, weg, mitPush) => {
    speicher.lege(DOK, AUSFALL);
    auftrag("a", MIN, "leer");
    vorbereiten();
    expect(await lauf(weg)).toEqual({ status: "nicht-zugestellt", ...ZAHLEN });
    expect(ablauf).toEqual([
      ...LESEN,
      ...schreiben(FAELLIG),
      ...(mitPush ? [mitPush === true ? PUSH : mitPush] : []),
      zeile("nicht-zugestellt", { warning: "werbe-wache-nicht-zugestellt" }),
    ]);
  });

  test("ein anderer Lauf war schneller: nichts geschrieben, nichts gemeldet", async () => {
    speicher.lege(DOK, AUSFALL);
    auftrag("a", MIN, "leer");
    speicher.vor(({ art }) => {
      if (art === "transaktion") speicher.lege(DOK, { ...AUSFALL, geprueftBis: BIS });
    });
    expect(await lauf()).toEqual({ status: "anderer-lauf" });
    expect(ablauf).toEqual([...LESEN, "transaktion", `get ${DOK}`, "transaktion-ende"]);
  });

  test("Bestaetigung der Datenbank verloren: der zweite Durchlauf erkennt den eigenen Stand", async () => {
    speicher.lege(DOK, AUSFALL);
    auftrag("a", MIN, "leer");
    const { runTransaction } = speicher.datenbank;
    jest.spyOn(speicher.datenbank, "runTransaction").mockImplementationOnce(async (fn) => {
      await runTransaction(fn);
      return runTransaction(fn);
    });
    expect(await lauf()).toEqual({ status: "gemeldet", ...ZAHLEN });
    expect(ablauf.filter((z) => z.startsWith("tx.set"))).toHaveLength(1);
  });

  test("nicht messbar: vier Warnungen, ab der fuenften ERROR; ein guter Lauf beendet die Zaehlung", async () => {
    stoere("get", "immer");
    for (let i = 0; i < 5; i += 1) expect(await lauf()).toEqual({ status: "nicht-messbar" });
    expect(ablauf.filter((z) => z !== `get ${DOK}`)).toEqual([1, 2, 3, 4, 5].map((n) => blind(n)));
    neu();
    await lauf();
    stoere("get");
    await lauf();
    expect(ablauf.at(-1)).toBe(blind(1));
  });

  test("scheitert die Transaktion, geht nichts hinaus", async () => {
    speicher.lege(DOK, AUSFALL);
    auftrag("a", MIN, "leer");
    stoere("transaktion");
    expect(await lauf()).toEqual({ status: "nicht-messbar" });
    expect(ablauf).toEqual([...LESEN, "transaktion", blind(1)]);
  });

  test("haengt die Datenbank, ist nach 30 Sekunden Schluss", async () => {
    const { ergebnis, vorher } = await mitHaengendem("get", lauf, 30000);
    expect([vorher, ergebnis]).toEqual([0, { status: "nicht-messbar" }]);
    expect(ablauf.at(-1)).toBe(blind(1, { grund: "zeitgrenze" }, null, null));
  });
});

test("ohne Angaben: jetzige Uhrzeit, kein Versandweg, nichts zu melden", async () => {
  expect(await guthaben.pruefeGuthaben()).toEqual({ status: "im-rahmen" });
  expect(await wartezeit.pruefeWartezeit()).toEqual({ status: "im-rahmen", laengsteMs: 0 });
  expect(await werbung.pruefeWerbung()).toEqual({ status: "im-rahmen", fehlversuche: 0 });
});
