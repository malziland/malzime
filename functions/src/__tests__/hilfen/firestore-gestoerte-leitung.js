"use strict";
/* global setImmediate */

/* Die ECHTE Firestore-Bibliothek mit ihrer echten Wiederholung, nur die Leitung
   ist eine Attrappe im Arbeitsspeicher (kein Port, kein Netz). Damit laesst sich
   nachstellen, was eine selbst gebaute Datenbank-Attrappe nicht zeigt: Der
   Schreibvorgang kam an, die Bestaetigung ging verloren (UNAVAILABLE), und die
   Bibliothek wiederholt von selbst (Tief-Audit 21.12.2026, P2-K02).

     const leitung = require("./hilfen/firestore-gestoerte-leitung");
     jest.mock("../db", () => ({ datenbank: () => require("./hilfen/firestore-gestoerte-leitung").datenbank }));
     leitung.bestaetigungVerlieren();      // die naechste Bestaetigung geht verloren
     leitung.verloren()                    // wie viele tatsaechlich verloren gingen

   Nachgebildet sind Lesen einzelner Dokumente, Abfragen mit Gleichheit und
   Schreiben samt "nur anlegen, wenn es fehlt". */

const { PassThrough } = require("stream");
const { Firestore } = require("firebase-admin/firestore");
const gax = require("google-gax");

const NICHT_ERREICHBAR = 14;
const SCHON_VORHANDEN = 6;

const dokumente = new Map();
let fassung = 0;
let nochZuVerlieren = 0;
let verlorene = 0;

const fehler = (code, text) => Object.assign(new Error(`${code} ${text}`), { code });
const zeit = () => ({ seconds: String(1766311200 + fassung), nanos: 0 });
const gefunden = (name) => ({ name, fields: dokumente.get(name), createTime: zeit(), updateTime: zeit() });

function schreiben(anfrage) {
  for (const w of anfrage.writes) {
    const nurNeu = w.currentDocument && w.currentDocument.exists === false;
    if (nurNeu && dokumente.has(w.update.name)) throw fehler(SCHON_VORHANDEN, "ALREADY_EXISTS");
  }
  for (const w of anfrage.writes) {
    const alt = dokumente.get(w.update.name) || {};
    dokumente.set(w.update.name, w.updateMask ? { ...alt, ...w.update.fields } : { ...w.update.fields });
  }
  fassung += 1;
  return {
    writeResults: anfrage.writes.map(() => ({ updateTime: zeit(), transformResults: [] })),
    commitTime: zeit(),
  };
}

function commitUeberDieLeitung(anfrage, _kopf, _optionen, fertig) {
  let antwort = null;
  let schiefgegangen = null;
  try {
    antwort = schreiben(anfrage);
    if (nochZuVerlieren > 0) {
      nochZuVerlieren -= 1;
      verlorene += 1;
      schiefgegangen = fehler(NICHT_ERREICHBAR, "UNAVAILABLE");
    }
  } catch (err) {
    schiefgegangen = err;
  }
  setImmediate(() => (schiefgegangen ? fertig(schiefgegangen) : fertig(null, antwort)));
  return { cancel() {} };
}

function strom(eintraege) {
  const s = new PassThrough({ objectMode: true });
  setImmediate(() => {
    for (const eintrag of eintraege) s.write(eintrag);
    s.end();
  });
  return s;
}

const verbindung = {
  commit: (anfrage, optionen) =>
    gax.createApiCall(Promise.resolve(commitUeberDieLeitung), new gax.CallSettings({}))(anfrage, optionen),
  rollback: async () => [{}],
  batchGetDocuments: (anfrage) =>
    strom(
      anfrage.documents.map((name) => ({
        transaction: Buffer.from("tx"),
        readTime: zeit(),
        ...(dokumente.has(name) ? { found: gefunden(name) } : { missing: name }),
      }))
    ),
  runQuery: (anfrage) => {
    const { fieldFilter } = anfrage.structuredQuery.where;
    const treffer = [...dokumente.keys()].filter(
      (name) => JSON.stringify(dokumente.get(name)[fieldFilter.field.fieldPath]) === JSON.stringify(fieldFilter.value)
    );
    return strom(
      treffer.length ? treffer.map((name) => ({ document: gefunden(name), readTime: zeit() })) : [{ readTime: zeit() }]
    );
  },
  close: async () => {},
};

const datenbank = new Firestore({ projectId: "p" });
datenbank._clientPool.run = async (_kennung, _grpc, tun) => tun(verbindung);
datenbank._projectId = "p";

module.exports = {
  datenbank,
  bestaetigungVerlieren(anzahl = 1) {
    nochZuVerlieren = anzahl;
    verlorene = 0;
  },
  verloren: () => verlorene,
  lies: async (pfad) => (await datenbank.doc(pfad).get()).data(),
  leeren() {
    dokumente.clear();
    nochZuVerlieren = 0;
    verlorene = 0;
  },
};
