"use strict";

/* consumeNonce: Eine Nonce wirkt genau einmal (SEC-002). Geht nur die
   Bestaetigung der Datenbank verloren, wiederholt die Bibliothek den
   Schreibvorgang und meldet "gibt es schon" — das ist der eigene Eintrag und
   kein zweites Einloesen. Ein zweiter AUFRUF bleibt immer abgewiesen. */

const mockDokumente = new Map();
/* Bei so vielen der naechsten Schreibvorgaenge geht die Bestaetigung verloren. */
let mockVerluste = 0;
let mockLesen = null;
jest.mock("../db", () => ({
  datenbank: () => ({
    collection: (sammlung) => ({
      doc: (id) => {
        const pfad = `${sammlung}/${id}`;
        const schreibe = async (daten) => {
          await null;
          if (mockDokumente.has(pfad)) throw Object.assign(new Error("ALREADY_EXISTS"), { code: 6 });
          mockDokumente.set(pfad, { ...daten });
        };
        return {
          async create(daten) {
            await schreibe(daten);
            if (mockVerluste > 0) {
              mockVerluste -= 1;
              await schreibe(daten);
            }
          },
          async get() {
            if (mockLesen) throw mockLesen;
            const daten = mockDokumente.get(pfad);
            return { exists: daten !== undefined, data: () => daten };
          },
        };
      },
    }),
  }),
}));

const { consumeNonce, createNonce } = require("../auth");

let nonce;
beforeEach(() => {
  mockDokumente.clear();
  mockVerluste = 0;
  mockLesen = null;
  nonce = createNonce("boost", "s");
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test("verlorene Bestaetigung: der eigene Eintrag gilt als Erfolg", async () => {
  mockVerluste = 1;
  expect(await consumeNonce(nonce)).toBe(true);
});

test("danach ist die Nonce verbraucht, auch wenn wieder eine Bestaetigung verloren geht", async () => {
  mockVerluste = 1;
  await consumeNonce(nonce);
  mockVerluste = 1;
  expect(await consumeNonce(nonce)).toBe(false);
  expect(await consumeNonce(nonce)).toBe(false);
});

test.each([[0], [1], [10]])("zehn Aufrufe gleichzeitig, %i verlorene Bestaetigungen: genau einer gilt", async (n) => {
  mockVerluste = n;
  const ergebnisse = await Promise.all(Array.from({ length: 10 }, () => consumeNonce(nonce)));
  expect(ergebnisse.filter(Boolean)).toHaveLength(1);
});

test("ein Eintrag von frueher ohne Marke gilt als verbraucht", async () => {
  await consumeNonce(nonce);
  const [pfad] = mockDokumente.keys();
  mockDokumente.set(pfad, { usedAt: 1 });
  expect(await consumeNonce(nonce)).toBe(false);
});

test("laesst sich der Eintrag nicht nachlesen: abgewiesen", async () => {
  mockVerluste = 1;
  mockLesen = new Error("UNAVAILABLE");
  expect(await consumeNonce(nonce)).toBe(false);
});
