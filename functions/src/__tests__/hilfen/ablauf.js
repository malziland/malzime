"use strict";

/* Schreibt mit, was ein Lauf der Reihe nach tut: jeden Zugriff auf die
   Datenbank im Arbeitsspeicher (speicher-datenbank.js), jeden Schreibvorgang
   innerhalb einer Transaktion und jede Protokollzeile — alles in EINER Liste,
   damit ein Test die Reihenfolge festhalten kann.

   Nach `speicher.leeren()` aufrufen; `jest.restoreAllMocks()` nimmt es zurueck.
   Zufaellige Kennungen eines Laufs stehen als "LAUF" in der Liste. */

const { zeileAlsText } = require("./als-text");

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

function mitschreiben(speicher) {
  const ablauf = [];
  const notiere = (...teile) =>
    ablauf.push(
      teile
        .filter((t) => t !== undefined && t !== null)
        .map((t) => (typeof t === "string" ? t : JSON.stringify(t)))
        .join(" ")
        .replace(UUID, "LAUF")
    );
  speicher.vor(({ art, pfad, daten }) => notiere(art, pfad, daten));
  const { runTransaction } = speicher.datenbank;
  jest.spyOn(speicher.datenbank, "runTransaction").mockImplementation((fn) =>
    runTransaction((tx) =>
      fn({
        ...tx,
        set: (ref, daten, optionen) => {
          notiere("tx.set", ref.pfad, daten, optionen);
          return tx.set(ref, daten, optionen);
        },
        update: (ref, daten) => {
          notiere("tx.update", ref.pfad, daten);
          return tx.update(ref, daten);
        },
      })
    )
  );
  for (const art of ["log", "warn", "error"])
    jest.spyOn(console, art).mockImplementation((...a) => notiere(`${art}:`, zeileAlsText(...a)));
  return { ablauf, notiere };
}

module.exports = { mitschreiben };
