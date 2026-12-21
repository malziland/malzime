"use strict";

/* P2-K06 am echten Zaehler: Die Antwort auf den Boost-Knopf nennt das Limit,
   das boostLimit zurueckgibt, nicht das der Statistik. */

jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));
jest.mock("../auth", () => ({
  ...jest.requireActual("../auth"),
  consumeNonce: jest.fn(async () => true),
  cleanupNonces: jest.fn(async () => {}),
}));

const speicher = require("./hilfen/speicher-datenbank");
const { SATZ } = require("../test-satz");
const { createNonce } = require("../auth");
const { handleAdmin } = require("../handle-admin");

const STUNDE = 60 * 60 * 1000;

async function druecke() {
  const res = {
    code: 200,
    status(c) {
      this.code = c;
      return this;
    },
    type() {
      return this;
    },
    send(html) {
      this.text = html;
    },
    json(daten) {
      this.text = JSON.stringify(daten);
    },
  };
  await handleAdmin(
    { method: "POST", path: "/api/admin/boost", headers: {}, query: {}, body: { nonce: createNonce("boost", "s") } },
    res,
    { adminSecret: { value: () => "s" } }
  );
  return res;
}

beforeEach(() => {
  speicher.leeren();
  for (const art of ["log", "warn", "error"]) jest.spyOn(console, art).mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test("Boost gewirkt, danach ist die Datenbank nicht lesbar: Erfolg mit der neuen Grenze", async () => {
  speicher.lege("stats/current", { recentAnalyses: [] });
  let gewirkt = false;
  speicher.vor(({ art }) => {
    if (art === "transaktion-ende") gewirkt = true;
    else if (gewirkt && art === "get") throw new Error("weg");
  });
  const res = await druecke();
  expect(res.code).toBe(200);
  expect(res.text).toContain(`Neues Limit: ${SATZ.stundenlimit + 100}`);
  expect(speicher.lies("stats/current").limit).toBe(SATZ.stundenlimit + 100);
});

test("Obergrenze erreicht: Ablehnung nennt sie, ohne gruenen Haken", async () => {
  const obergrenze = SATZ.stundenlimit * SATZ.boostFaktor;
  speicher.lege("stats/current", { recentAnalyses: [], limit: obergrenze, limitBis: Date.now() + STUNDE });
  const res = await druecke();
  expect(res.text).toContain(`Die Obergrenze (${obergrenze}) ist erreicht.`);
  expect(res.text).toContain('class="icon icon--warn"');
});
