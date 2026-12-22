/* Was die Statusabfrage je Antwort des Servers tut, und in welcher Reihenfolge
   (22.12.2026, vor dem Zerlegen von `pollJob` geschrieben).

   Warten, Anfragen, Anzeige und das gemerkte Ticket stehen in EINEM Ablauf. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const welt = vi.hoisted(() => ({ ablauf: [], antworten: [], beimWarten: null }));
const { ablauf } = welt;
vi.mock("../js/ui.js", () => ({
  showQueueWaiting: (...a) => welt.ablauf.push(`anzeige ${JSON.stringify(a)}`),
}));
vi.mock("../js/live-anzeige.js", () => ({
  welle: (w) => welt.ablauf.push(`welle ${JSON.stringify(w)}`),
  versuchAbgleichen: (v) => welt.ablauf.push(`abgleichen ${v}`),
}));
vi.mock("../js/rc-ticket.js", () => ({ speichereRcTicket: (t) => welt.ablauf.push(`ticket ${t}`) }));
vi.mock("../js/netz-hilfen.js", () => ({
  waitForNextPoll: async (ms) => {
    welt.ablauf.push(`warten ${ms}`);
    if (welt.beimWarten) welt.beimWarten();
  },
  fetchWithTimeout: async (url, optionen, ms) => {
    welt.ablauf.push(`frage ${url.slice(url.indexOf("?"))} ${JSON.stringify(optionen)} ${ms}`);
    const antwort = welt.antworten.length > 1 ? welt.antworten.shift() : welt.antworten[0];
    const wert = typeof antwort === "function" ? antwort() : antwort;
    if (wert instanceof Error) throw wert;
    if (typeof wert === "number") return { ok: false, status: wert };
    return { ok: true, status: 200, jsonMitTimeout: async () => (wert.rumpf ? wert.rumpf() : wert) };
  },
}));

import { pollJob } from "../js/auftrag-abfrage.js";
import { state } from "../js/state.js";

const JETZT = 1_800_000_000_000;
let uhr;
beforeEach(() => {
  ablauf.length = 0;
  Object.assign(welt, { antworten: [], beimWarten: null });
  uhr = JETZT;
  vi.spyOn(Date, "now").mockImplementation(() => uhr);
  Object.assign(state, { requestId: 1, lastPollOk: 0 });
});
afterEach(() => vi.restoreAllMocks());

const WARTEN = "warten 2000";
const FRAGE = 'frage ?jobId=j%2F1&token=t%261 {"cache":"no-store"} 30000';
const frage = (antworten, { sofort = false, live = false, ticket = "t&1" } = {}) => {
  welt.antworten = antworten;
  return pollJob("j/1", 1, ticket, sofort, live);
};
const FERTIG = { status: "done", result: { a: 1 } };
const neuerUpload = () => (state.requestId = 2);
const GESCHEITERT = { error: "error.queueFailed" };
const ABRISS = { error: "error.connectionLost", transient: true };

describe("Takt und Anfrage", () => {
  it("erst warten, dann fragen; der Zeitpunkt der letzten guten Antwort wird gemerkt", async () => {
    expect(await frage([FERTIG])).toEqual({ result: { a: 1 } });
    expect(ablauf).toEqual([WARTEN, FRAGE]);
    expect(state.lastPollOk).toBe(JETZT);
  });
  it("nach dem Neuladen einmal sofort, danach im Takt", async () => {
    await frage([{ status: "queued", position: 3, etaSeconds: 40 }, FERTIG], { sofort: true });
    expect(ablauf).toEqual([FRAGE, 'anzeige ["queued",3,40]', WARTEN, FRAGE]);
  });
  it("ohne Abhol-Ticket fehlt es in der Adresse", async () => {
    await frage([FERTIG], { ticket: null });
    expect(ablauf[1]).toBe('frage ?jobId=j%2F1 {"cache":"no-store"} 30000');
  });
  it("genau 30 Minuten sind noch erlaubt, eine Millisekunde mehr nicht", async () => {
    welt.beimWarten = () => (uhr = JETZT + 30 * 60 * 1000);
    expect(await frage([FERTIG])).toEqual({ result: { a: 1 } });
    ablauf.length = 0;
    uhr = JETZT;
    welt.beimWarten = () => (uhr = JETZT + 30 * 60 * 1000 + 1);
    expect(await frage([FERTIG])).toEqual({ error: "error.timeout" });
    expect(ablauf).toEqual([WARTEN]);
  });
});

describe("ein neuer Upload löst den Lauf ab", () => {
  it("vor dem ersten Takt, während des Wartens und während der Anfrage: null, keine Anzeige mehr", async () => {
    state.requestId = 2;
    expect(await frage([FERTIG])).toBeNull();
    expect(ablauf).toEqual([]);

    state.requestId = 1;
    welt.beimWarten = neuerUpload;
    expect(await frage([FERTIG])).toBeNull();
    expect(ablauf).toEqual([WARTEN]);

    Object.assign(state, { requestId: 1, lastPollOk: 0 });
    welt.beimWarten = null;
    ablauf.length = 0;
    const waehrend = () => (neuerUpload(), { ...FERTIG, rcTicket: "x" });
    expect(await frage([waehrend])).toBeNull();
    expect(ablauf).toEqual([WARTEN, FRAGE]);
    expect(state.lastPollOk).toBe(JETZT);
  });
  it("abgelöst geht vor Zeitüberschreitung", async () => {
    welt.beimWarten = () => {
      neuerUpload();
      uhr += 31 * 60 * 1000;
    };
    expect(await frage([FERTIG])).toBeNull();
  });
  it("scheitert die Anfrage dabei, endet der Lauf vor dem nächsten Warten", async () => {
    expect(await frage([() => (neuerUpload(), new Error("weg"))])).toBeNull();
    expect(ablauf).toEqual([WARTEN, FRAGE]);
  });
});

describe("Verbindungsabbruch gegen echten Fehler", () => {
  it.each([
    ["Netz weg", new Error("weg")],
    ["Serverfehler", 500],
    ["zu viele Anfragen", 429],
    ["Antwort-Rumpf bricht ab", { rumpf: () => Promise.reject(new Error("abgerissen")) }],
    ["Antwort-Rumpf ist leer (null)", { rumpf: () => Promise.resolve(null) }],
  ])("%s: vier Fehlschläge werden ertragen, der fünfte meldet den Abriss", async (_n, stoerung) => {
    expect(await frage([stoerung])).toEqual(ABRISS);
    expect(ablauf).toEqual(Array(5).fill([WARTEN, FRAGE]).flat());
    expect(state.lastPollOk).toBe(0);
  });
  it("eine gute Antwort dazwischen setzt die Zählung zurück", async () => {
    const wartet = { status: "queued" };
    expect(await frage([500, 500, 500, 500, wartet, 500, 500, 500, 500, FERTIG])).toEqual({ result: { a: 1 } });
  });
  it("404: der Auftrag ist weg, sofort und ohne den Zeitpunkt zu merken", async () => {
    expect(await frage([404])).toEqual(GESCHEITERT);
    expect(ablauf).toEqual([WARTEN, FRAGE]);
    expect(state.lastPollOk).toBe(0);
  });
});

describe("Endzustände", () => {
  it.each([
    [
      { status: "failed", errorReason: "processing_timeout" },
      { ...GESCHEITERT, reason: "processing_timeout" },
    ],
    [{ status: "failed" }, { ...GESCHEITERT, reason: undefined }],
    [{ status: "abandoned" }, { abandoned: true }],
    [{ status: "neu-erfunden" }, GESCHEITERT],
    [{}, GESCHEITERT],
    [
      { status: "done", result: null, tokenRequired: true },
      { ...GESCHEITERT, reason: "token-fehlt" },
    ],
    [
      { status: "done", rcTicket: "x" },
      { ...GESCHEITERT, reason: "kein-ergebnis" },
    ],
  ])("%j", async (antwort, ergebnis) => {
    expect(await frage([antwort], { live: true })).toStrictEqual(ergebnis);
    expect(ablauf).toEqual([WARTEN, FRAGE]);
  });
  it("fertig: Ticket des Realitäts-Checks merken, dann den Live-Text abgleichen", async () => {
    const antwort = { ...FERTIG, rcTicket: "rc", liveTextVersuch: 2 };
    expect(await frage([antwort], { live: true })).toEqual({ result: { a: 1 } });
    expect(ablauf.slice(2)).toEqual(["ticket rc", "abgleichen 2"]);
    ablauf.length = 0;
    await frage([{ ...antwort, rcTicket: 7 }]);
    expect(ablauf.slice(2)).toEqual([]);
  });
});

describe("in Arbeit", () => {
  const LAEUFT = 'anzeige ["processing"]';
  const live = async (antwort, erlaubt = true) => {
    ablauf.length = 0;
    await frage([{ status: "processing", ...antwort }, FERTIG], { live: erlaubt });
    return ablauf.slice(2, ablauf.lastIndexOf(WARTEN)); /* bis zur nächsten Runde */
  };
  it("eine volle Welle geht als Ganzes an die Live-Anzeige", async () => {
    const [anzeige, welle] = await live({
      liveText: "N",
      liveTextBeast: "B",
      liveKartenStandard: [1],
      liveKartenBeast: [2],
      liveTextVersuch: 3,
      tippAnlaufMs: 900,
    });
    expect(anzeige).toBe(LAEUFT);
    expect(welle).toBe(
      'welle {"standard":"N","beast":"B","kartenStandard":[1],"kartenBeast":[2],"versuch":3,"tippAnlaufMs":900}'
    );
  });
  it("was fehlt oder den falschen Typ hat, ist null", async () => {
    expect(await live({ liveText: "", liveTextBeast: 5, liveKartenStandard: "x", liveKartenBeast: {} })).toEqual([
      LAEUFT,
      'welle {"standard":"","beast":null,"kartenStandard":null,"kartenBeast":null}',
    ]);
  });
  it("ohne Text oder ohne Erlaubnis: nur die Anzeige", async () => {
    expect(await live({ liveTextBeast: "B" })).toEqual([LAEUFT]);
    expect(await live({ liveText: "N" }, false)).toEqual([LAEUFT]);
  });
});
