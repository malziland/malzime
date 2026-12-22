"use strict";

/* P2-K02 (Tief-Audit 21.12.2026): Geht nur die BESTAETIGUNG der Datenbank
   verloren, wiederholt die Firestore-Bibliothek den Schreibvorgang von selbst.
   Der zweite Durchlauf findet dann den eigenen Stand vor und darf ihn nicht
   fuer einen fremden halten — sonst wartet ein Kind auf eine Analyse, die
   niemand rechnet. Geprueft mit der echten Bibliothek (hilfen/). */

jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
jest.mock("../db", () => ({ datenbank: () => require("./hilfen/firestore-gestoerte-leitung").datenbank }));
jest.mock("../queue-storage", () => ({ deleteImage: jest.fn(async () => true) }));

const leitung = require("./hilfen/firestore-gestoerte-leitung");
const jobs = require("../jobs");
const counter = require("../counter");

const NUMMER = "FesteNummer000000001";
const anlegen = (ticket = "ticket-1") =>
  jobs.createJob({ lang: "de", imagePath: "queue-uploads/a.jpg", resultToken: ticket, jobId: NUMMER });
const auftrag = () => leitung.lies(`jobs/${NUMMER}`);

beforeEach(() => {
  leitung.leeren();
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

/* Jeder Fall laeuft zweimal: ungestoert (Kontrolle) und mit verlorener
   Bestaetigung. Beide Male muss dasselbe herauskommen. */
describe.each([
  ["ungestoert", 0],
  ["Bestaetigung einmal verloren", 1],
])("%s", (_name, verluste) => {
  const stoeren = () => leitung.bestaetigungVerlieren(verluste);
  /* Messmittel: Die Stoerung ist wirklich eingetreten. */
  afterEach(() => expect(leitung.verloren()).toBe(verluste));

  test("Anlegen mit fester Nummer gelingt", async () => {
    stoeren();
    await expect(anlegen()).resolves.toBe(NUMMER);
    expect((await auftrag()).status).toBe("queued");
  });

  test("Uebernahme durch den Arbeiter gelingt genau einmal", async () => {
    await anlegen();
    stoeren();
    await expect(jobs.claimJob(NUMMER)).resolves.toBe(true);
    expect(await auftrag()).toMatchObject({ status: "processing", attempts: 1 });
    await expect(jobs.claimJob(NUMMER)).resolves.toBe(false);
  });

  test("Verwerfen gelingt genau einmal", async () => {
    await anlegen();
    stoeren();
    await expect(jobs.abandonJob(NUMMER)).resolves.toBe(true);
    expect((await auftrag()).status).toBe("abandoned");
    await expect(jobs.abandonJob(NUMMER)).resolves.toBe(false);
  });

  test("der Stundenzaehler traegt genau einen Eintrag ein, die Freigabe nimmt ihn heraus", async () => {
    stoeren();
    const einlass = await counter.checkAndIncrement();
    expect(einlass).toMatchObject({ allowed: true, count: 1 });
    expect((await leitung.lies("stats/current")).recentAnalyses).toEqual([einlass.stempel]);
    await counter.releaseHourlySlot(einlass.stempel);
    expect((await leitung.lies("stats/current")).recentAnalyses).toEqual([]);
  });

  test("ein Boost hebt genau einmal an", async () => {
    stoeren();
    await expect(counter.boostLimit(100)).resolves.toEqual({ limit: 600, abgelehnt: false });
    expect((await leitung.lies("stats/current")).limit).toBe(600);
  });

  test("die Gesamtzahl steigt um genau eins", async () => {
    stoeren();
    await counter.incrementTotals();
    expect(await leitung.lies("stats/totals")).toMatchObject({ allTime: 1, today: 1, year: 1 });
  });

  test("das Ticket des Realitaets-Checks gilt genau einmal", async () => {
    await anlegen();
    await jobs.markDelivered(NUMMER, "hash-1");
    stoeren();
    await expect(jobs.verbraucheRcTicket("hash-1")).resolves.toBe(true);
    await expect(jobs.verbraucheRcTicket("hash-1")).resolves.toBe(false);
  });
});

test("ein FREMDER Auftrag unter derselben Nummer bleibt fremd: Code 6, unveraendert", async () => {
  await anlegen("ticket-des-ersten");
  await expect(anlegen("ticket-des-zweiten")).rejects.toMatchObject({ code: 6 });
  expect((await auftrag()).resultToken).toBe("ticket-des-ersten");
});
