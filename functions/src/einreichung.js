"use strict";

/**
 * einreichung.js — Die Zufallszahl `einreichung` eines Uploads und was der
 * Einlass (handle-enqueue.js) mit ihr tut: Auftragsnummer ableiten, einen
 * schon angelegten Auftrag desselben Fotos zurueckgeben.
 */

const crypto = require("crypto");
const jobs = require("./jobs");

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
/* BLEIBT IM CODE — Laufzeitgrenze der Function enqueue (index.js,
   timeoutSeconds 60). Danach antwortet der erste Versuch dem Browser nicht
   mehr. Sein Code kann auf Cloud Run trotzdem noch weiterlaufen (Abnahme
   17.12.2026, Fund a) — deshalb beendet die Wiederholung einen solchen
   Auftrag (abandonJob): Reiht ihn der Nachzuegler doch noch ein, nimmt ihn
   die Verarbeitung nicht mehr an (claimJob nur bei `queued`), kein Aufruf
   an Mistral. */
const EINLASS_HOECHSTENS_MS = 60 * 1000;

/* Was bekommt eine Wiederholung zurueck? (Abnahme 17.12.2026, Befunde 3 und 4)
   - Laeuft oder fertig: derselbe Auftrag samt Ticket.
   - Wartend, aber nie eingereiht (`eingereihtAm` fehlt): Ist der erste Versuch
     juenger als die Laufzeitgrenze, steckt er noch im Einlass und reiht gleich
     ein — derselbe Auftrag. Ist er aelter, starb er zwischen Anlegen und
     Einreihen oder haengt: Den Auftrag holt nie jemand ab — die Wiederholung
     beendet ihn und bekommt eine Fehlerantwort.
   - Beendet: dieselbe Antwort, die der erste Versuch bekommen haette — volle
     Warteschlange (verworfen beim Einlass) als 429 queueFull, sonst 503 wie ein
     gescheitertes Einreihen. KEINE zweite Abweisung in der Statistik: Das Foto
     ist mit seinem Auftrag schon gezaehlt. */
function wiederholungAbholbar(job, jetzt) {
  if (!job.resultToken) return false;
  if (job.status === "processing" || job.status === "done") return true;
  if (job.status !== "queued") return false;
  return Boolean(job.eingereihtAm) || jetzt - (job.createdAt || 0) < EINLASS_HOECHSTENS_MS;
}
function antwortAufWiederholung(res, vorhanden, requestId, jetzt = Date.now()) {
  if (wiederholungAbholbar(vorhanden, jetzt)) {
    console.log(JSON.stringify({ requestId, step: "enqueue", status: "wiederholung" }));
    res.status(200).json({ jobId: vorhanden.id, resultToken: vorhanden.resultToken });
    return;
  }
  console.log(JSON.stringify({ requestId, step: "enqueue", status: "wiederholung-beendet" }));
  if (vorhanden.status === "abandoned" && vorhanden.abbruchArt === "einlass") {
    res.status(429).json({
      blocked: "queueFull",
      retryAfterSeconds: 300,
      message: "Gerade warten sehr viele Analysen — bitte in ein paar Minuten nochmal.",
    });
    return;
  }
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
  const vorhanden = await jobs.getJob(festeNummer).catch(() => null);
  if (!vorhanden) return false;
  const jetzt = Date.now();
  if (vorhanden.status === "queued" && !wiederholungAbholbar(vorhanden, jetzt)) {
    await jobs.abandonJob(festeNummer).catch(() => false); /* Nachzuegler ohne Wirkung */
  }
  antwortAufWiederholung(res, vorhanden, requestId, jetzt);
  return true;
}

/* Zwei Versuche desselben Fotos gleichzeitig (der erste war beim Blick oben
   noch nicht angelegt): Der zweite verliert beim Anlegen. Er gibt seinen
   Stundenplatz zurueck (ueber die eine Rueckabwicklung des Einlasses, die der
   Aufrufer mitgibt — ohne Auftrag und ohne Grund) und antwortet mit dem
   Auftrag des ersten. Ein Foto hat er nie abgelegt — das Anlegen kommt vor
   dem Speichern. */
async function zweiterVersuchVerloren(
  res,
  err,
  { festeNummer, speichernBegonnen, stempel, requestId, einlassZuruecknehmen }
) {
  if (!festeNummer || speichernBegonnen || !err || err.code !== SCHON_VORHANDEN) return false;
  await einlassZuruecknehmen({ jobId: null, grund: null, stempel, imagePath: null });
  /* Zurueckgenommen ist zurueckgenommen: Ab hier antwortet diese Funktion
     IMMER selbst (Abnahme 17.12.2026, Befund 5) — sonst naehme der allgemeine
     Fehlerzweig denselben Einlass ein zweites Mal zurueck. */
  if (!(await wiederholungBeantwortet(res, festeNummer, requestId))) {
    console.log(JSON.stringify({ requestId, step: "enqueue", status: "wiederholung-nicht-lesbar" }));
    res.status(503).json({ error: "Queue unavailable", code: "einreichung_beendet" });
  }
  return true;
}

/* BLEIBT IM CODE — wie lange der Einlass hoechstens auf den Vermerk
   `eingereiht` wartet, bevor er antwortet (Abnahme 17.12.2026, Fund b): Haengt
   Firestore genau dann, bekaeme der Browser sonst nach 60 s eine Fehlermeldung
   fuer einen Auftrag, der laengst eingereiht ist. */
const VERMERK_HOECHSTENS_MS = 2000;
function alsEingereihtMarkieren(jobId) {
  let uhr;
  const frist = new Promise((fertig) => {
    uhr = setTimeout(fertig, VERMERK_HOECHSTENS_MS);
  });
  return Promise.race([jobs.alsEingereihtMarkieren(jobId), frist]).finally(() => clearTimeout(uhr));
}

module.exports = {
  alsEingereihtMarkieren,
  VERMERK_HOECHSTENS_MS,
  EINREICHUNG_MUSTER,
  EINLASS_HOECHSTENS_MS,
  SCHON_VORHANDEN,
  auftragsNummerFuer,
  feldAus,
  festeNummerAus,
  wiederholungBeantwortet,
  zweiterVersuchVerloren,
};
