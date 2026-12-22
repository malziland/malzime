"use strict";

/* Der taegliche Lauf um 7:20 (laufzeitWache in index.js) am echten Einstiegspunkt:
   Haengt eine Pruefung, kommen die anderen trotzdem dran, und zwar vor dem
   Abbruch durch Google (Schluss-Audit 22.12.2026, S4-K01). */

let mockEinstellungen;
jest.mock("firebase-admin/app", () => ({ initializeApp: jest.fn() }));
jest.mock("firebase-functions/params", () => ({ defineSecret: jest.fn((name) => ({ name, value: () => "" })) }));
jest.mock("firebase-functions/v2/https", () => ({ onRequest: jest.fn((_opts, handler) => handler) }));
jest.mock("firebase-functions/v2/scheduler", () => ({
  onSchedule: jest.fn((opts, handler) => {
    if (opts.schedule === "every day 07:20") mockEinstellungen = opts;
    return handler;
  }),
}));
jest.mock("firebase-functions/v2/firestore", () => ({ onDocumentWritten: jest.fn((_opts, handler) => handler) }));
jest.mock("../betriebsprofil", () => ({
  ...jest.requireActual("../betriebsprofil"),
  geltendeWerte: jest.fn(),
  _cacheLeeren: jest.fn(),
}));
jest.mock("../notify", () => ({ sendeNtfy: jest.fn(async () => true) }));
jest.mock("../laufzeit-wache", () => ({ pruefeLaufzeit: jest.fn() }));
jest.mock("../kapazitaets-wache", () => ({ pruefeKapazitaet: jest.fn() }));
jest.mock("../aufraeumdienst-lebenszeichen", () => ({
  pruefeAufraeumdienst: jest.fn(),
  schreibeAufraeumdienstLebenszeichen: jest.fn(),
}));
jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));

const { SATZ } = require("../test-satz");
const speicher = require("./hilfen/speicher-datenbank");
const { geltendeWerte } = require("../betriebsprofil");
const { pruefeLaufzeit } = require("../laufzeit-wache");
const { pruefeKapazitaet } = require("../kapazitaets-wache");
const { pruefeAufraeumdienst } = require("../aufraeumdienst-lebenszeichen");
const index = require("../index");

const HAENGT = () => new Promise(() => {});
let folge;
const merke = (name, antwort) => async () => (folge.push(name), antwort);
beforeEach(() => {
  jest.useFakeTimers();
  speicher.leeren();
  folge = [];
  geltendeWerte.mockReset().mockImplementation(merke("satz", { werte: { ...SATZ }, quelle: "firestore", profil: "t" }));
  pruefeLaufzeit.mockReset().mockImplementation(merke("laufzeit", { status: "ok" }));
  pruefeKapazitaet.mockReset().mockImplementation(merke("kapazitaet", { auffaellig: false }));
  pruefeAufraeumdienst.mockReset().mockImplementation(merke("aufraeumdienst", { status: "ok" }));
  for (const art of ["log", "warn", "error"]) jest.spyOn(console, art).mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function lauf() {
  let fertig = false;
  index.laufzeitWache().then(() => (fertig = true));
  await jest.advanceTimersByTimeAsync((mockEinstellungen.timeoutSeconds - 3) * 1000);
  expect(fertig).toBe(true);
}
const fehler = () => console.error.mock.calls.map(([z]) => JSON.parse(z)).filter((z) => z.grund === "Zeitgrenze");
const lebenszeichen = () => speicher.lies("stats/tages-wache");

test("Kontrolle: der Aufraeumdienst zuerst, dann alles andere, zuletzt das Lebenszeichen", async () => {
  await lauf();
  expect(folge[0]).toBe("aufraeumdienst");
  expect(new Set(folge)).toEqual(new Set(["aufraeumdienst", "satz", "laufzeit", "kapazitaet"]));
  expect(lebenszeichen()).toEqual({ letzterLauf: expect.any(Number) });
  expect(fehler()).toEqual([]);
});

test.each([
  ["aufraeumdienst", pruefeAufraeumdienst, "aufraeumdienst-wache"],
  ["laufzeit", pruefeLaufzeit, "laufzeit-wache"],
  ["kapazitaet", pruefeKapazitaet, "kapazitaets-wache"],
  ["satz", geltendeWerte, "betriebsprofil-wache"],
])("%s haengt: Die anderen laufen, eine Fehlerzeile nennt sie", async (name, modul, step) => {
  modul.mockImplementation(HAENGT);
  await lauf();
  const uebrige = ["aufraeumdienst", "satz", "laufzeit", "kapazitaet"].filter((n) => n !== name);
  expect([...new Set(folge)].sort()).toEqual(uebrige.sort());
  expect(fehler().map((z) => z.step)).toContain(step);
  expect(lebenszeichen()).toBeDefined();
});

test("alles haengt: Der Lauf endet vor dem Abbruch und schreibt sein Lebenszeichen", async () => {
  for (const modul of [pruefeAufraeumdienst, pruefeLaufzeit, pruefeKapazitaet, geltendeWerte])
    modul.mockImplementation(HAENGT);
  await lauf();
  expect(fehler()).toHaveLength(4);
  expect(lebenszeichen()).toBeDefined();
});
