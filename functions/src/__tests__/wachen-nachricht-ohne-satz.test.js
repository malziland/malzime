"use strict";

/* Die zwei Nachrichten "kein gueltiger Einstellungssatz" sagen auch, was mit
   den liegenden Auftraegen geschieht (PRIV-2026-10-03-26): Wartende werden
   nicht abgeraeumt, geloescht wird weiter nach den zugesagten Fristen.

   Geprueft am echten Einstiegspunkt (index.js): die Wache am Dokument
   (satzWache) und die taegliche Pruefung (laufzeitWache). */

jest.mock("firebase-admin/app", () => ({ initializeApp: jest.fn() }));
jest.mock("firebase-functions/params", () => ({
  defineSecret: jest.fn((name) => ({ name, value: () => "" })),
}));
jest.mock("firebase-functions/v2/https", () => ({ onRequest: jest.fn((_opts, handler) => handler) }));
jest.mock("firebase-functions/v2/scheduler", () => ({ onSchedule: jest.fn((_opts, handler) => handler) }));
jest.mock("firebase-functions/v2/firestore", () => ({ onDocumentWritten: jest.fn((_opts, handler) => handler) }));
jest.mock("../betriebsprofil", () => ({
  ...jest.requireActual("../betriebsprofil"),
  geltendeWerte: jest.fn(),
  _cacheLeeren: jest.fn(),
}));
jest.mock("../notify", () => ({ sendeNtfy: jest.fn(async () => {}) }));
jest.mock("../laufzeit-wache", () => ({ pruefeLaufzeit: jest.fn(async () => ({ status: "ok" })) }));
jest.mock("../kapazitaets-wache", () => ({ pruefeKapazitaet: jest.fn(async () => ({ auffaellig: false })) }));
jest.mock("../cloud-tasks", () => ({
  warteschlangeNachziehen: jest.fn(async () => ({ ok: true, geaendert: false, parallel: 7, rate: 0.5 })),
}));

jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));
jest.mock("../handle-reap", () => ({ reapJobs: jest.fn(async () => {}) }));

const { SATZ } = require("../test-satz");
const betriebsprofil = require("../betriebsprofil");
const { sendeNtfy } = require("../notify");
const speicher = require("./hilfen/speicher-datenbank");
const { pruefeLaufzeit } = require("../laufzeit-wache");
const { pruefeKapazitaet } = require("../kapazitaets-wache");
const { warteschlangeNachziehen } = require("../cloud-tasks");
const { reapJobs } = require("../handle-reap");
const index = require("../index");

const HINWEIS = "geloescht wird weiter nach den festen Fristen (2 Stunden, 15 Minuten nach der Abholung)";

const texte = () => sendeNtfy.mock.calls.map((aufruf) => aufruf[0].text);

beforeEach(() => {
  sendeNtfy.mockClear();
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("ohne gueltigen Einstellungssatz", () => {
  beforeEach(() => {
    betriebsprofil.geltendeWerte.mockResolvedValue({
      werte: null,
      quelle: "fehlt",
      profil: null,
      grund: "kein Dokument",
    });
  });

  test("die Wache am Dokument nennt, was mit den liegenden Auftraegen geschieht", async () => {
    await index.satzWache();

    expect(texte()).toHaveLength(1);
    expect(texte()[0]).toContain("UNGUELTIG");
    expect(texte()[0]).toContain("Wartende Auftraege werden solange nicht abgeraeumt");
    expect(texte()[0]).toContain(HINWEIS);
  });

  test("die taegliche Pruefung nennt es ebenfalls", async () => {
    await index.laufzeitWache();

    const ohneSatz = texte().filter((text) => text.includes("KEIN gueltiger Einstellungssatz"));
    expect(ohneSatz).toHaveLength(1);
    expect(ohneSatz[0]).toContain(HINWEIS);
  });
});

describe("mit gueltigem Einstellungssatz", () => {
  beforeEach(() => {
    betriebsprofil.geltendeWerte.mockResolvedValue({
      werte: { ...SATZ },
      quelle: "firestore",
      profil: "test",
      grund: null,
    });
  });

  test("die Wache am Dokument meldet die Uebernahme ohne diesen Hinweis", async () => {
    await index.satzWache();

    expect(texte()).toHaveLength(1);
    expect(texte()[0]).toContain("uebernommen");
    expect(texte()[0]).not.toContain("nicht abgeraeumt");
  });

  test("die taegliche Pruefung schickt keine Nachricht zum Einstellungssatz", async () => {
    await index.laufzeitWache();

    expect(texte().filter((text) => text.includes("Einstellungssatz"))).toEqual([]);
  });
});

/* Die drei Wachen des Aufraeumdienstes: jede mit ihrem eigenen Titel. */
test("der Aufraeumdienst bekommt je Wache einen Versandweg mit Titel", async () => {
  const { reapJobs } = require("../handle-reap");
  await index.reapJobs();
  const wege = reapJobs.mock.calls[0][0];
  for (const name of ["melder", "werbeMelder", "guthabenMelder"]) await wege[name](`Text ${name}`);
  expect(sendeNtfy.mock.calls.map(([a]) => [a.text, a.titel])).toEqual([
    ["Text melder", "malziME: lange Wartezeit"],
    ["Text werbeMelder", "malziME: Beast-Werbung faellt aus"],
    ["Text guthabenMelder", "malziME: Mistral-Guthaben pruefen"],
  ]);
  /* Sie versuchen es selbst wieder: Fehlerzeile erst nach mehreren (P5-K04). */
  expect(sendeNtfy.mock.calls.every(([a]) => a.beiFehlschlag === "wiederholt")).toBe(true);
});

const fehlerZeilen = () => console.error.mock.calls.map(([z]) => JSON.parse(z));
const GUELTIG = { werte: { ...SATZ }, quelle: "firestore", profil: "test", grund: null };
const UNLESBAR = { werte: null, quelle: "fehlt", profil: null, grund: "nicht lesbar (UNAVAILABLE)" };

/* P5-K08: Ob die Wachen ihre Meldung wirklich verschicken, prueft vorher
   niemand — vier Ausbauten in index.js blieben gruen. */
describe("die Meldungen gehen wirklich hinaus (P5-K08)", () => {
  beforeEach(() => {
    speicher.leeren();
    speicher.lege("stats/aufraeumdienst", { letzterLauf: Date.now() });
    betriebsprofil.geltendeWerte.mockReset().mockResolvedValue(GUELTIG);
  });

  test("Kapazitaet auffaellig: ein Push mit der Meldung", async () => {
    pruefeKapazitaet.mockResolvedValueOnce({ auffaellig: true, meldung: "PARALLELITAET: laeuft auseinander" });
    await index.laufzeitWache();
    expect(texte()).toEqual(["PARALLELITAET: laeuft auseinander"]);
  });

  test("der Melder der Laufzeit-Wache landet beim Versand und gibt dessen Ergebnis zurueck", async () => {
    sendeNtfy.mockResolvedValueOnce(false);
    let ergebnis;
    pruefeLaufzeit.mockImplementationOnce(async ({ melder }) => {
      ergebnis = await melder("Analysen dauern derzeit laenger");
      return {};
    });
    await index.laufzeitWache();
    expect(texte()).toEqual(["Analysen dauern derzeit laenger"]);
    expect(ergebnis).toBe(false);
  });

  test("Warteschlange laesst sich nicht nachziehen: Nachricht und Fehlerzeile sagen es", async () => {
    warteschlangeNachziehen.mockResolvedValueOnce({ ok: false, grund: "PERMISSION_DENIED" });
    await index.satzWache();
    expect(texte()[0]).toContain("NICHT nachgezogen");
    expect(fehlerZeilen().length).toBeGreaterThan(0);
  });
});

describe("Lebenszeichen der taeglichen Wache (P5-K03)", () => {
  beforeEach(() => {
    speicher.leeren();
    speicher.lege("stats/aufraeumdienst", { letzterLauf: Date.now() });
    betriebsprofil.geltendeWerte.mockReset().mockResolvedValue(GUELTIG);
  });

  test("am Ende jedes Laufs, auch wenn eine Pruefung wirft — die anderen laufen weiter", async () => {
    pruefeLaufzeit.mockRejectedValueOnce(new Error("kaputt"));
    pruefeKapazitaet.mockResolvedValueOnce({ auffaellig: true, meldung: "RATE: x" });
    await index.laufzeitWache();
    expect(texte()).toEqual(["RATE: x"]);
    expect(speicher.lies("stats/tages-wache").letzterLauf).toEqual(expect.any(Number));
    expect(fehlerZeilen()).toMatchObject([{ step: "laufzeit-wache", status: "fehler" }]);
  });
});

describe("die zwei Dienste bewachen einander (S4-K01)", () => {
  test("die taegliche Wache meldet einen stehenden Aufraeumdienst", async () => {
    speicher.leeren();
    betriebsprofil.geltendeWerte.mockReset().mockResolvedValue(GUELTIG);
    await index.laufzeitWache();
    expect(texte()).toEqual([expect.stringContaining("Der Aufraeumdienst ist")]);
  });

  test("der Aufraeumdienst bekommt das Schreiben seines Lebenszeichens mit", async () => {
    speicher.leeren();
    reapJobs.mockClear();
    await index.reapJobs();
    await reapJobs.mock.calls[0][0].lebenszeichen();
    expect(speicher.lies("stats/aufraeumdienst").letzterLauf).toEqual(expect.any(Number));
  });
});

describe("nicht lesbar ist nicht ungueltig (P5-K10)", () => {
  beforeEach(() => {
    speicher.leeren();
    speicher.lege("stats/aufraeumdienst", { letzterLauf: Date.now() });
    betriebsprofil.geltendeWerte.mockReset();
  });

  test("ein einzelner Lesefehler: noch einmal gelesen, normale Nachricht", async () => {
    betriebsprofil.geltendeWerte.mockResolvedValueOnce(UNLESBAR).mockResolvedValue(GUELTIG);
    await index.satzWache();
    expect(texte()[0]).toContain("uebernommen");
  });

  test("dreimal nicht lesbar: eigener Text ohne UNGUELTIG und ohne KEINE Analyse, dazu die Fehlerzeile", async () => {
    betriebsprofil.geltendeWerte.mockResolvedValue(UNLESBAR);
    await index.satzWache();
    expect(betriebsprofil.geltendeWerte).toHaveBeenCalledTimes(3);
    expect(texte()).toHaveLength(1);
    expect(texte()[0]).toContain("nicht lesen");
    expect(texte()[0]).not.toMatch(/UNGUELTIG|KEINE Analyse/);
    expect(fehlerZeilen()).toMatchObject([{ step: "satz-wache", status: "nicht-lesbar" }]);
  });

  test("taegliche Pruefung: Fehlerzeile statt 'es laeuft KEINE Analyse'", async () => {
    betriebsprofil.geltendeWerte.mockResolvedValue(UNLESBAR);
    await index.laufzeitWache();
    expect(texte()).toEqual([]);
    expect(fehlerZeilen()).toMatchObject([{ step: "betriebsprofil-wache", status: "nicht-lesbar" }]);
  });
});
