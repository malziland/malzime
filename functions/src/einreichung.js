"use strict";

/**
 * einreichung.js — Die Zufallszahl `einreichung` eines Uploads und was der
 * Einlass (handle-enqueue.js) mit ihr tut: Auftragsnummer ableiten, einen
 * schon angelegten Auftrag desselben Fotos zurueckgeben.
 */

const crypto = require("crypto");
const { getJob } = require("./jobs");

/* ── DASSELBE FOTO NUR EINMAL (17.12.2026) ───────────────────────────────
   Der Browser versucht ein Hochladen, das an der Verbindung scheitert, bis zu
   zweimal neu (public/js/einreichen.js). Ob der erste Versuch angekommen war,
   weiss er dabei nicht: Reisst die Verbindung erst auf dem Rueckweg, liegt
   der Auftrag schon hier. Ohne Gegenmittel entstuende dann ein zweiter
   Auftrag — doppelt im Stundenlimit gezaehlt, doppelt bei Mistral bezahlt,
   und der erste bliebe verwaist liegen.
   Darum schickt der Browser je Foto eine Zufallszahl mit (`einreichung`,
   bei jedem Versuch dieselbe), und die Auftragsnummer wird aus ihr
   ABGELEITET statt vergeben. Kommt dieselbe Zahl wieder, gibt es den Auftrag
   schon: Er wird zurueckgegeben, nichts wird neu gezaehlt oder angelegt.
   Gespeichert wird dafuer NICHTS Neues — die Zahl steht weder im Auftrag noch
   im Protokoll, nur ihre Ableitung ist die Nummer, wie bisher eine
   unerratbare Nummer aus 20 Zeichen (Format: handle-job-status.js). Wer die
   Zahl nicht kennt, kommt an den Auftrag so wenig heran wie bisher.
   Ohne Zahl (aeltere, noch zwischengespeicherte Seite) vergibt Firestore die
   Nummer wie bisher. */
const EINREICHUNG_MUSTER = /^[A-Za-z0-9-]{16,64}$/;
const NUMMER_ZEICHEN = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
function auftragsNummerFuer(einreichung) {
  const h = crypto.createHash("sha256").update(`malzime-einreichung:${einreichung}`).digest();
  let nummer = "";
  for (let i = 0; i < 20; i++) nummer += NUMMER_ZEICHEN[h[i] % NUMMER_ZEICHEN.length];
  return nummer;
}
/* Ein Auftrag, der noch laeuft oder fertig ist, wird dem wiederholenden
   Browser zurueckgegeben. Ist er schon beendet (gescheitert, verworfen), gibt
   es fuer dieses Foto nichts mehr abzuholen: dieselbe Antwort wie bei einem
   gescheiterten Einreihen — und KEINE zweite Abweisung in der Statistik,
   denn das Foto ist mit seinem Auftrag schon gezaehlt. */
const AUFTRAG_LAEUFT = new Set(["queued", "processing", "done"]);
function antwortAufWiederholung(res, vorhanden, requestId) {
  if (AUFTRAG_LAEUFT.has(vorhanden.status) && vorhanden.resultToken) {
    console.log(JSON.stringify({ requestId, step: "enqueue", status: "wiederholung" }));
    res.status(200).json({ jobId: vorhanden.id, resultToken: vorhanden.resultToken });
    return;
  }
  console.log(JSON.stringify({ requestId, step: "enqueue", status: "wiederholung-beendet" }));
  res.status(503).json({ error: "Queue unavailable", code: "einreichung_beendet" });
}
/* BLEIBT IM CODE — Fehlercode von Firestore (gRPC ALREADY_EXISTS), kein Betriebswert. */
const SCHON_VORHANDEN = 6;

/* Ein Feld aus dem JSON-Rumpf oder, beim Multipart-Weg, aus den Formularfeldern. */
const feldAus = (jsonBody, fields, name) => (jsonBody && jsonBody[name]) || (fields && fields[name]) || "";

/* Die feste Nummer aus der mitgeschickten Zahl — oder null (keine oder
   ungueltige Zahl: Firestore vergibt die Nummer wie bisher). */
function festeNummerAus(jsonBody, fields) {
  const roh = feldAus(jsonBody, fields, "einreichung");
  return typeof roh === "string" && EINREICHUNG_MUSTER.test(roh) ? auftragsNummerFuer(roh) : null;
}

/* Gibt es den Auftrag zu dieser Nummer schon, antwortet diese Funktion selbst
   und liefert true. Nicht lesbar: weiter wie ein erster Versuch — gab es den
   Auftrag doch, faengt ihn das Anlegen ab (zweiterVersuchVerloren). */
async function wiederholungBeantwortet(res, festeNummer, requestId) {
  if (!festeNummer) return false;
  const vorhanden = await getJob(festeNummer).catch(() => null);
  if (!vorhanden) return false;
  antwortAufWiederholung(res, vorhanden, requestId);
  return true;
}

/* Zwei Versuche desselben Fotos gleichzeitig (der erste war beim Blick oben
   noch nicht angelegt): Der zweite verliert beim Anlegen. Er gibt seinen
   Stundenplatz zurueck (ueber die eine Rueckabwicklung des Einlasses, die der
   Aufrufer mitgibt — ohne Auftrag und ohne Grund) und antwortet mit dem Auftrag des ersten. Ein Foto hat er nie
   abgelegt — das Anlegen kommt vor dem Speichern. */
async function zweiterVersuchVerloren(
  res,
  err,
  { festeNummer, speichernBegonnen, stempel, requestId, einlassZuruecknehmen }
) {
  if (!festeNummer || speichernBegonnen || !err || err.code !== SCHON_VORHANDEN) return false;
  await einlassZuruecknehmen({ jobId: null, grund: null, stempel, imagePath: null });
  return wiederholungBeantwortet(res, festeNummer, requestId);
}

module.exports = {
  EINREICHUNG_MUSTER,
  SCHON_VORHANDEN,
  auftragsNummerFuer,
  feldAus,
  festeNummerAus,
  wiederholungBeantwortet,
  zweiterVersuchVerloren,
};
