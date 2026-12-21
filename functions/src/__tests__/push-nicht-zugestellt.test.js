"use strict";

/* P5-K04: Jeder endgueltig gescheiterte Push hinterlaesst genau eine
   Fehlerzeile. Sie faellt in die vorhandene Alarmregel "malziME Function
   Errors" (docs/ERROR-ALERTING.md), die auch eine E-Mail schickt. */

jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());

const fs = require("fs");
const path = require("path");

const ZIEL = { ntfyUrl: "https://ntfy.test", ntfyTopic: "geheimes-topic" };
let notify;
let antwort;
let fehler;
let stummVorher;
beforeEach(() => {
  /* Der Versandweg wird hier absichtlich benutzt — gegen eine Attrappe. */
  stummVorher = process.env.NTFY_STUMM;
  delete process.env.NTFY_STUMM;
  jest.isolateModules(() => {
    notify = require("../notify");
  });
  antwort = async () => ({ ok: false, status: 503, text: async () => "" });
  notify.setFetchForTest((...a) => antwort(...a));
  fehler = jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  if (stummVorher !== undefined) process.env.NTFY_STUMM = stummVorher;
});
const zeilen = () => fehler.mock.calls.map(([z]) => JSON.parse(z));

test.each([
  ["abgewiesen", async () => ({ ok: false, status: 503, text: async () => "" }), "Status 503"],
  [
    "Netz weg",
    async () => {
      throw new Error("ECONNREFUSED");
    },
    "ECONNREFUSED",
  ],
])("%s: eine Fehlerzeile mit dem Text, ohne Zugangsdaten", async (_name, wie, grund) => {
  antwort = wie;
  expect(await notify.sendeNtfy({ ...ZIEL, text: "Hallo", titel: "T" })).toBe(false);
  expect(zeilen()).toMatchObject([
    { severity: "ERROR", step: "ntfy", error: "push-nicht-zugestellt", titel: "T", grund, nachricht: "Hallo" },
  ]);
  expect(fehler.mock.calls[0][0]).not.toMatch(/geheimes-topic|ntfy\.test/);
});

test("zugestellt oder abgeschaltet: keine Fehlerzeile", async () => {
  await notify.sendeNtfy({ ntfyUrl: "none", ntfyTopic: "none", text: "x" });
  await notify.sendeNtfy({ ntfyUrl: "", ntfyTopic: "", text: "x" });
  antwort = async () => ({ ok: true });
  expect(await notify.sendeNtfy({ ...ZIEL, text: "x" })).toBe(true);
  expect(zeilen()).toEqual([]);
});

test("wer selbst wiederholt: die ersten zwei Versuche still, dann eine Zeile, nach 24 Stunden die naechste", async () => {
  jest.useFakeTimers();
  const sende = () => notify.sendeNtfy({ ...ZIEL, text: "x", titel: "W", beiFehlschlag: "wiederholt" });
  await sende();
  await sende();
  expect(zeilen()).toEqual([]);
  for (let i = 0; i < 5; i += 1) await sende();
  expect(zeilen()).toHaveLength(1);
  jest.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
  await sende();
  expect(zeilen()).toHaveLength(2);
});

test("ein gelungener Versand setzt die Zaehlung zurueck", async () => {
  const sende = () => notify.sendeNtfy({ ...ZIEL, text: "x", titel: "W", beiFehlschlag: "wiederholt" });
  const scheitert = antwort;
  await sende();
  await sende();
  antwort = async () => ({ ok: true });
  await sende();
  antwort = scheitert;
  await sende();
  await sende();
  expect(zeilen()).toEqual([]);
});

test("Stundenlimit erreicht: Fehlerzeile ohne Knopf-Links", async () => {
  await notify.notifyLimitReached({ ...ZIEL, adminSecret: "s3cret", count: 500, limit: 500 });
  expect(zeilen()).toMatchObject([{ severity: "ERROR", error: "push-nicht-zugestellt", grund: "Status 503" }]);
  expect(fehler.mock.calls[0][0]).not.toMatch(/hmac|geheimes-topic|s3cret/);
});

/* Der Einlass versucht es nach einem `false` mit dem naechsten Upload wieder. */
describe("Rueckgabe von notifyLimitReached", () => {
  const melde = (mehr = {}) =>
    notify.notifyLimitReached({ ...ZIEL, adminSecret: "s3cret", count: 500, limit: 500, ...mehr });

  test("true nur, wenn der Versand bestaetigt ist", async () => {
    expect(await melde()).toBe(false);
    antwort = async () => {
      throw new Error("ECONNREFUSED");
    };
    expect(await melde()).toBe(false);
    antwort = async () => ({ ok: true });
    expect(await melde()).toBe(true);
    expect(await melde({ ntfyUrl: "" })).toBe(false);
    expect(await melde({ ntfyUrl: "none", ntfyTopic: "none" })).toBe(false);
    expect(await melde({ adminSecret: undefined })).toBe(false);
  });

  test("viele Versuche in einer Stoerung: eine Fehlerzeile, nach einem Erfolg wieder eine", async () => {
    const scheitert = antwort;
    for (let i = 0; i < 6; i += 1) await melde();
    expect(zeilen()).toHaveLength(1);
    antwort = async () => ({ ok: true });
    await melde();
    antwort = scheitert;
    await melde();
    expect(zeilen()).toHaveLength(2);
  });
});

test("die Alarmregel erfasst die Dienste, die so melden", () => {
  const doku = fs.readFileSync(path.join(__dirname, "../../../docs/ERROR-ALERTING.md"), "utf8");
  const dienste = doku.match(/service_name=\(("admin" OR [^)]*)\)/)[1];
  for (const dienst of ["enqueue", "reapjobs", "laufzeitwache", "satzwache"]) {
    expect(dienste).toContain(`"${dienst}"`);
  }
  /* Darum meldet fuer die Erinnerung der Aufraeumdienst. */
  expect(dienste).not.toContain('"erinnerung"');
});
