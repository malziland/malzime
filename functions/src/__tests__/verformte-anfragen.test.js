"use strict";

/* Eine verformte Anfrage ist ein Eingabefehler, kein Ausfall (Schluss-Audit
   22.12.2026, S2-K01). Drei Stellen warfen stattdessen: Jeder konnte ohne
   Anmeldung die Nachricht "Analyse gescheitert" oder den Stoerungsalarm
   ausloesen, und echte Ausfaelle waeren darin untergegangen. */

jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));

const speicher = require("./hilfen/speicher-datenbank");
const { createAdminToken, verifyAdminToken, createNonce, verifyNonce } = require("../auth");
const { handleAdmin } = require("../handle-admin");
const { handleEnqueue } = require("../handle-enqueue");

const GEHEIM = { ntfyUrl: { value: () => "" }, ntfyTopic: { value: () => "" }, adminSecret: { value: () => "s" } };

const antwort = () => ({
  statusCode: 200,
  body: null,
  setHeader() {},
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(rumpf) {
    this.body = rumpf;
    return this;
  },
  send(rumpf) {
    this.body = rumpf;
    return this;
  },
});

beforeEach(() => {
  speicher.leeren();
  for (const art of ["log", "warn", "error"]) jest.spyOn(console, art).mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const mitUmlaut = (marke) => `${marke.slice(0, -1)}\u00e4`;

test("Verwaltung: Marke mit gleich vielen Zeichen, aber mehr Bytes", () => {
  const link = createAdminToken("boost", "s", 60000);
  const nonce = createNonce("boost", "s");
  expect([verifyAdminToken(link, "boost", "s"), verifyNonce(nonce, "boost", "s")]).toEqual([true, true]);
  expect(verifyAdminToken(mitUmlaut(link), "boost", "s")).toBe(false);
  expect(verifyNonce(mitUmlaut(nonce), "boost", "s")).toBe(false);
});

test("Verwaltung: Der Aufruf mit so einer Marke endet mit 403", async () => {
  const hmac = mitUmlaut(createAdminToken("boost", "s", 60000));
  const res = antwort();
  await handleAdmin(
    { method: "GET", path: "/api/admin/boost", url: "/api/admin/boost", query: { hmac }, headers: {} },
    res,
    GEHEIM
  );
  expect(res.statusCode).toBe(403);
});

test.each([
  [
    "Formular ohne Trennzeichen",
    "multipart/form-data",
    Buffer.from("x"),
    { error: "Enqueue failed", code: "bad_multipart" },
  ],
  ["Bild als Objekt", "application/json", { imageBase64: { toString: 1 } }, { error: "Invalid image data" }],
  ["Bild als Zahl", "application/json", { imageBase64: 5 }, { error: "Invalid image data" }],
  ["Bild als Liste", "application/json", { imageBase64: ["AAAA"] }, { error: "Invalid image data" }],
])("Hochladen: %s wird mit 400 abgewiesen, ohne Alarm", async (_name, art, inhalt, rumpf) => {
  const res = antwort();
  await handleEnqueue(
    {
      method: "POST",
      headers: { "content-type": art, origin: "https://malzi.me" },
      ip: "192.0.2.7",
      body: inhalt,
      rawBody: Buffer.isBuffer(inhalt) ? inhalt : undefined,
      on() {},
    },
    res,
    GEHEIM
  );
  expect(res.statusCode).toBe(400);
  expect(res.body).toEqual(rumpf);
  expect(console.error).not.toHaveBeenCalled();
});
