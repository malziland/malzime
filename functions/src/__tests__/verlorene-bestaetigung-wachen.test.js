"use strict";

/* Verlorene Bestaetigung der Datenbank (wie P2-K02): Der Schreibvorgang ist
   angekommen, nur die Antwort nicht. Die Bibliothek wiederholt ihn dann von
   selbst und trifft auf den eigenen Stand. Die Wachen duerfen ihn nicht fuer
   den eines anderen Laufs halten — sonst bleibt die Nachricht aus. */

jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));

const speicher = require("./hilfen/speicher-datenbank");
const wartezeit = require("../wartezeit-wache");
const werbung = require("../werbe-wache");
const guthaben = require("../guthaben-wache");

const T = Date.UTC(2027, 0, 11, 8, 0, 0);
const MIN = 60 * 1000;

let melder;
beforeEach(() => {
  speicher.leeren();
  for (const wache of [wartezeit, werbung, guthaben]) wache._zuruecksetzen();
  melder = jest.fn(async () => true);
  for (const art of ["log", "warn", "error"]) jest.spyOn(console, art).mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

/* Die erste Transaktion schreibt, ihre Bestaetigung geht verloren, die
   Bibliothek fuehrt sie noch einmal aus. */
function bestaetigungGehtVerloren() {
  const echt = speicher.datenbank.runTransaction.bind(speicher.datenbank);
  jest.spyOn(speicher.datenbank, "runTransaction").mockImplementationOnce(async (fn) => {
    await echt(fn);
    return echt(fn);
  });
}

const LAGEN = {
  wartezeit: {
    lege: () => speicher.lege("jobs/a", { status: "queued", createdAt: T - 6 * MIN, startedAt: null }),
    pruefe: (jetzt) => wartezeit.pruefeWartezeit({ melder, jetzt }),
  },
  werbung: {
    lege: () => {
      /* Der Ausfall laeuft seit 40 Minuten, der letzte Fehlversuch ist neu. */
      speicher.lege("stats/werbe-wache", {
        geprueftBis: T - 5 * MIN,
        ausfallSeit: T - 40 * MIN,
        letzterFehlversuch: T - 6 * MIN,
        fehlversuche: 11,
      });
      speicher.lege("jobs/w", { status: "done", finishedAt: T - MIN, kennzahlen: { werbeAufruf: "fehler" } });
    },
    pruefe: (jetzt) => werbung.pruefeWerbung({ melder, jetzt }),
  },
  guthaben: {
    lege: () => speicher.lege(guthaben.DOKUMENT, { letzteAblehnung: T - MIN, code: "2308" }),
    pruefe: (jetzt) => guthaben.pruefeGuthaben({ melder, jetzt }),
  },
};

describe.each(Object.entries(LAGEN))("%s", (_name, { lege, pruefe }) => {
  test("Bestaetigung geht verloren: die Nachricht geht im selben Lauf hinaus, genau einmal", async () => {
    lege();
    bestaetigungGehtVerloren();
    expect((await pruefe(T)).status).toBe("gemeldet");
    await pruefe(T + MIN);
    expect(melder).toHaveBeenCalledTimes(1);
  });

  test("zwei Laeufe im selben Augenblick: weiterhin nur eine Nachricht", async () => {
    lege();
    /* Wie Firestore: Transaktionen auf dasselbe Dokument wirken nacheinander. */
    const echt = speicher.datenbank.runTransaction.bind(speicher.datenbank);
    let schlange = Promise.resolve();
    jest.spyOn(speicher.datenbank, "runTransaction").mockImplementation((fn) => {
      const p = schlange.then(() => echt(fn));
      schlange = p.catch(() => {});
      return p;
    });
    await Promise.all([pruefe(T), pruefe(T)]);
    expect(melder).toHaveBeenCalledTimes(1);
  });
});
