"use strict";

/**
 * einreichung.js — Die Zufallszahl `einreichung` eines Uploads und was der
 * Einlass (handle-enqueue.js) mit ihr tut: Auftragsnummer ableiten, einen
 * schon angelegten Auftrag desselben Fotos zurueckgeben oder weiterfuehren.
 * Dazu die zweite Haelfte des Einlasses (einlassAbschliessen): Foto speichern,
 * Platz bestaetigen, einreihen, antworten — oder alles zuruecknehmen.
 */

const crypto = require("crypto");
const jobs = require("./jobs");
const { storeImage, deleteImage } = require("./queue-storage");
const { belegtesFreigeben } = require("./ruecknahme");
const { enqueueJob } = require("./cloud-tasks");
const { zaehleAbweisung } = require("./statistik");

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
/** @param {unknown} einreichung
 * @returns {string|null} */
function auftragsNummerFuer(einreichung) {
  const h = crypto.createHash("sha256").update(`malzime-einreichung:${einreichung}`).digest();
  let nummer = "";
  for (let i = 0; i < 20; i++) nummer += NUMMER_ZEICHEN[h[i] % NUMMER_ZEICHEN.length];
  return nummer;
}

/** Was bekommt eine Wiederholung zurueck? (Abnahme 17.12.2026, Befunde 3 und 4;
   neu gefasst 21.12.2026, P2-K01 und P2-K04)
   - Eingereiht, laeuft oder fertig (laeuftWeiter): derselbe Auftrag samt Ticket.
   - Angelegt, aber nicht als eingereiht vermerkt (imEinlass): Ob der erste
     Versuch noch lebt, weiss niemand. Die Wiederholung hat das Foto selbst
     dabei und fuehrt den Auftrag zu Ende (einlassAbschliessen). Lebt der erste
     doch noch, stossen beide an — gerechnet wird nur einmal, weil claimJob
     einen Auftrag nur aus `queued` und nur einmal uebernimmt.
     Vorher bekam sie in den ersten 60 Sekunden ein Ticket fuer einen Auftrag,
     den niemand mehr einreihte (30 Minuten Warten), danach beendete sie ihn,
     ohne Foto und Stundenplatz zurueckzugeben.
   - Beendet: dieselbe Antwort, die der erste Versuch bekommen haette — volle
     Warteschlange (verworfen beim Einlass) als 429 queueFull, sonst 503 wie ein
     gescheitertes Einreihen. KEINE zweite Abweisung in der Statistik: Das Foto
     ist mit seinem Auftrag schon gezaehlt.
   Auch null (Auftrag verschwunden) ist erlaubt.
   @param {Auftrag} job */
const laeuftWeiter = (job) =>
  Boolean(job && job.resultToken) &&
  (job.status === "processing" || job.status === "done" || (job.status === "queued" && Boolean(job.eingereihtAm)));
/** @param {Auftrag} job */
const imEinlass = (job) => job.status === "queued" && !job.eingereihtAm;

const SCHLANGE_VOLL = {
  blocked: "queueFull",
  retryAfterSeconds: 300,
  message: "Gerade warten sehr viele Analysen — bitte in ein paar Minuten nochmal.",
};

/** @param {Antwort} res
 * @param {Auftrag} vorhanden
 * @param {string} requestId */
function antwortAufWiederholung(res, vorhanden, requestId) {
  if (laeuftWeiter(vorhanden)) {
    console.log(JSON.stringify({ requestId, step: "enqueue", status: "wiederholung" }));
    res.status(200).json({ jobId: vorhanden.id, resultToken: vorhanden.resultToken });
    return;
  }
  console.log(JSON.stringify({ requestId, step: "enqueue", status: "wiederholung-beendet" }));
  if (vorhanden.status === "abandoned" && vorhanden.abbruchArt === "einlass") {
    res.status(429).json(SCHLANGE_VOLL);
    return;
  }
  res.status(503).json({ error: "Queue unavailable", code: "einreichung_beendet" });
}
/* BLEIBT IM CODE — Fehlercode von Firestore (gRPC ALREADY_EXISTS), kein Betriebswert. */
const SCHON_VORHANDEN = 6;

/** Ein Feld aus dem JSON-Rumpf oder, beim Multipart-Weg, aus den Formularfeldern.
 * @param {Felder|null|undefined} jsonBody
 * @param {Felder|null|undefined} fields
 * @param {string} name */
const feldAus = (jsonBody, fields, name) => (jsonBody && jsonBody[name]) || (fields && fields[name]) || "";

/** Die feste Nummer aus der mitgeschickten Zahl — oder null (keine oder
   ungueltige Zahl: Firestore vergibt die Nummer wie bisher).
   @param {Felder|null|undefined} jsonBody
   @param {Felder|null|undefined} fields */
function festeNummerAus(jsonBody, fields) {
  const roh = feldAus(jsonBody, fields, "einreichung");
  return typeof roh === "string" && EINREICHUNG_MUSTER.test(roh) ? auftragsNummerFuer(roh) : null;
}

/** Gibt es den Auftrag zu dieser Nummer schon, antwortet diese Funktion selbst
   und liefert true. `weiterfuehren(job)` bringt einen Auftrag zu Ende, der noch
   im Einlass steckt, und antwortet dabei. Nicht lesbar: weiter wie ein erster
   Versuch — gab es den Auftrag doch, faengt ihn das Anlegen ab
   (zweiterVersuchVerloren).
   @param {Antwort} res
   @param {string|null} festeNummer
   @param {string} requestId
   @param {Weiterfuehren} weiterfuehren */
async function wiederholungBeantwortet(res, festeNummer, requestId, weiterfuehren) {
  if (!festeNummer) return false;
  const vorhanden = await jobs.getJob(festeNummer).catch(() => null);
  if (!vorhanden) return false;
  if (vorhanden.resultToken && imEinlass(vorhanden)) {
    console.log(JSON.stringify({ requestId, step: "enqueue", status: "wiederholung-uebernommen" }));
    await weiterfuehren(vorhanden);
  } else {
    antwortAufWiederholung(res, vorhanden, requestId);
  }
  return true;
}

/** Zwei Versuche desselben Fotos gleichzeitig (der erste war beim Blick oben
   noch nicht angelegt): Der zweite verliert beim Anlegen. Er gibt seinen
   Stundenplatz zurueck und macht dann weiter wie jede Wiederholung. Ein Foto
   hat er noch nicht abgelegt — das Anlegen kommt vor dem Speichern.
   @param {Antwort} res
   @param {Fehler} err
   @param {{ festeNummer: string|null, stempel?: number|null, requestId: string, weiterfuehren: Weiterfuehren }} lage */
async function zweiterVersuchVerloren(res, err, { festeNummer, stempel, requestId, weiterfuehren }) {
  if (!festeNummer || !err || err.code !== SCHON_VORHANDEN) return false;
  await einlassZuruecknehmen({ jobId: null, grund: null, stempel, imagePath: null });
  /* Zurueckgenommen ist zurueckgenommen: Ab hier antwortet diese Funktion
     IMMER selbst (Abnahme 17.12.2026, Befund 5) — sonst naehme der allgemeine
     Fehlerzweig denselben Einlass ein zweites Mal zurueck. */
  if (!(await wiederholungBeantwortet(res, festeNummer, requestId, weiterfuehren))) {
    console.log(JSON.stringify({ requestId, step: "enqueue", status: "wiederholung-nicht-lesbar" }));
    res.status(503).json({ error: "Queue unavailable", code: "einreichung_beendet" });
  }
  return true;
}

/** Das Anlegen des Auftrags endete mit einem Fehler. Drei Lagen, unterschieden
   am Abhol-Ticket (je Versuch neu):
   - Ein anderer Versuch desselben Fotos war schneller: dessen Auftrag nehmen.
     Auch dann, wenn die Datenbank nur "zu langsam" meldet — sonst gaelte eine
     laufende Analyse als gescheitert (Schluss-Audit 22.12.2026, S2-K01).
   - Trotz Fehler geschrieben: diesen Auftrag beenden, sonst fuehrte ihn eine
     Wiederholung ungezaehlt zu Ende (S2-K04).
   - Nichts angelegt: Platz zurueck, eine Meldung.
   @param {Antwort} res
   @param {Fehler} err
   @param {{ festeNummer: string|null, resultToken: string, stempel?: number|null, requestId: string, traceId: string|null, weiterfuehren: Weiterfuehren }} lage */
async function anlegenGescheitert(res, err, lage) {
  const { festeNummer, resultToken, stempel, requestId, traceId } = lage;
  if (await zweiterVersuchVerloren(res, err, lage)) return;
  /* Der Stunden-Slot ist hier schon gezogen, aber es entsteht nie eine
     Analyse — das Kind sieht "ueberlastet". */
  console.log(JSON.stringify({ requestId, traceId, warning: "store-or-create-failed", error: err.message }));
  const lesen = async () => (festeNummer ? jobs.getJob(festeNummer).catch(() => undefined) : null);
  const gefunden = (await lesen()) ?? (await lesen());
  const eigener = gefunden ? gefunden.resultToken === resultToken : false;
  const verloren = Object.assign(new Error("schon angelegt"), { code: SCHON_VORHANDEN });
  if (gefunden && !eigener && (await zweiterVersuchVerloren(res, verloren, lage))) return;
  const jobId = eigener ? festeNummer : null;
  await einlassZuruecknehmen({ jobId, grund: "store_failed", stempel, imagePath: null });
  res.status(503).json({ error: "Queue unavailable", code: "store_failed" });
}

/* BLEIBT IM CODE — wie lange der Einlass hoechstens auf den Vermerk
   `eingereiht` wartet, bevor er antwortet (Abnahme 17.12.2026, Fund b): Haengt
   Firestore genau dann, bekaeme der Browser sonst nach 60 s eine Fehlermeldung
   fuer einen Auftrag, der laengst eingereiht ist. */
const VERMERK_HOECHSTENS_MS = 2000;
/** @param {string} jobId */
function alsEingereihtMarkieren(jobId) {
  /** @type {NodeJS.Timeout|undefined} */
  let uhr;
  const frist = new Promise((fertig) => {
    uhr = setTimeout(fertig, VERMERK_HOECHSTENS_MS);
  });
  return Promise.race([jobs.alsEingereihtMarkieren(jobId), frist]).finally(() => clearTimeout(uhr));
}

/** DIE EINE RUECKABWICKLUNG des Einlasses (STRUCT-2026-10-03-36). Ab dem
   gezogenen Stundenplatz kann ein Auftrag an vier Stellen noch scheitern
   (Anlegen, Speichern, Warteschlange nachtraeglich voll, Einreihen).
   EINE Reihenfolge fuer alle:
     1. den Auftrag beenden — mit `grund` als gescheitert (sein Uebergang
        schreibt die eine Meldung "Analyse gescheitert"; ohne Auftrag oder
        bei einem Fehler dabei meldet der Einlass selbst), ohne `grund` als
        verlassen (zu spaet gekommen ist kein Fehler, keine Meldung, aber
        eine gezaehlte Abweisung)
     2. Foto loeschen und Platz im Stundenfenster freigeben (ruecknahme.js)
   `imagePath` nur mitgeben, wenn das Speichern begonnen hat. Ohne Auftrag
   und ohne Grund (17.12.2026: ein zweiter Versuch desselben Fotos, der beim
   Anlegen verloren hat) gibt es nichts zu beenden — nur den Platz frei.
   Hat ein anderer Versuch desselben Fotos den Auftrag inzwischen eingereiht
   (P2-K04), gehoeren Auftrag, Foto und Platz ihm: Dann bleibt alles stehen,
   und der Auftrag kommt zurueck. Laesst er sich dann auch beim zweiten Mal
   nicht lesen, bleibt ebenfalls alles stehen: Er koennte gerade rechnen, und
   sonst raeumt ihn der Aufraeumdienst (S2-K03). Endet das Beenden mit einem
   FEHLER, wird trotzdem freigegeben (P2-K05) — beides darf doppelt laufen.
   @param {{ jobId: string|null, grund: string|null, stempel?: number|null, imagePath?: string|null }} lage
   @returns {Promise<Auftrag|null>} der Auftrag, falls er weiterlaeuft */
async function einlassZuruecknehmen({ jobId, grund, stempel, imagePath }) {
  let nochOffen = true; /* noch von niemandem beendet, also auch nicht gezaehlt */
  let schonGemeldet = false;
  if (jobId) {
    const beenden = grund ? jobs.failJob(jobId, grund) : jobs.abandonJob(jobId, "einlass");
    const beendet = await beenden.catch(() => null);
    if (beendet === false) {
      const lesen = () => jobs.getJob(jobId);
      const stand = await lesen()
        .catch(lesen)
        .catch(() => undefined);
      if (stand === undefined) return null;
      if (stand && laeuftWeiter(stand)) return stand;
      /* Ein anderer Versuch desselben Fotos hat ihn schon beendet: gemeldet
         und gezaehlt ist er damit (Schluss-Audit 22.12.2026, S2-K01). */
      nochOffen = !stand;
      /* "Schlange voll" hat niemand gemeldet; eine Stoerung danach schon (N1-K03). */
      schonGemeldet = stand?.status === "failed";
    }
    if (!schonGemeldet && grund && !beendet) jobs.meldeGescheiterteAnalyse(grund);
  } else if (grund) {
    jobs.meldeGescheiterteAnalyse(grund);
    await zaehleAbweisung("anlegenGescheitert"); /* mit Auftrag: zaehlt der Aufraeumdienst */
  }
  await belegtesFreigeben({ zaehlerStempel: stempel, imagePath });
  if (jobId && !grund && nochOffen) await zaehleAbweisung("schlangeVoll");
  return null;
}

/** ZWEITE STUFE der Einlassgrenze (BUG-2026-08-30-14).
   Sie laeuft bei JEDEM Upload und kostet zwei Lesezugriffe (den Auftrag
   und eine zaehlende Abfrage). Eine Schwelle "erst ab 80 % der Grenze"
   stand hier vom 30.08. bis 01.09. als Kommentar — im Code gab es sie nie
   (DOC-2026-09-01-04). Gemessen am 01.09. im Emulator: 170 gleichzeitige
   Uploads mit dieser Stufe bei jedem Auftrag, keine einzige abgerissene
   Verbindung, 128 angenommen, 42 sauber abgewiesen. Die Verbindungs-
   abrisse vom 30.08. (94 von 170) stammten von der damals versuchten
   atomaren Reservierung, nicht von dieser Stufe (docs/ARCHITECTURE.md,
   "Einlass-Politik").

   Hier wird nur GEZAEHLT, ohne Sperre: Wie viele warten vor mir? Die
   Antwort ist stabil, jeder entscheidet fuer sich, und es gibt keinen
   Wettlauf. Wer zu spaet kommt, nimmt sich selbst zurueck — bevor der
   Auftrag Kosten verursacht.

   Nur die PRUEFUNG ist fail-open; das Zuruecknehmen liegt ausserhalb (P2-K05).
   Grenze `null`: nicht ermittelbar, Stufe ueberspringen.
   @param {string} jobId
   @param {number|null} einlassgrenze
   @returns {Promise<{ platz: boolean, stand: Auftrag|null }>} */
async function standUndPlatz(jobId, einlassgrenze) {
  let stand = null;
  if (einlassgrenze === null) return { platz: true, stand };
  try {
    stand = await jobs.getJob(jobId);
    if (stand && !imEinlass(stand)) return { platz: true, stand };
    return { platz: await jobs.platzBestaetigen(stand, einlassgrenze), stand };
  } catch (err) {
    /* Fail-open wie die erste Stufe: Eine Kapazitaetsbremse darf nie zum
       Ausfall eskalieren. Der Fehler geht laut ins Protokoll. */
    console.error(
      JSON.stringify({
        severity: "ERROR",
        error: "platz-bestaetigung-fehlgeschlagen",
        /* Nur Code und Art (27.09.2026): Der Fehlertext von Firestore kann
           den Dokumentpfad samt jobId enthalten, und der Auftrag wird
           danach analysiert. */
        code: (err && /** @type {Fehler} */ (err).code) || null,
        art: (err && /** @type {Fehler} */ (err).name) || null,
      })
    );
    return { platz: true, stand };
  }
}

/** DIE ZWEITE HAELFTE DES EINLASSES: Der Auftrag ist angelegt; jetzt Foto
   speichern, Platz bestaetigen, einreihen, antworten. Derselbe Weg fuer den
   ersten Versuch und fuer eine Wiederholung, die ihn weiterfuehrt (P2-K04).
   @param {Antwort} res
   @param {Einlasslage} lage */
async function einlassAbschliessen(res, lage) {
  const { jobId, resultToken, imagePath, stempel, file, einlassgrenze, requestId, traceId } = lage;
  const zuruecknehmen = async (
    /** @type {string|null} */ grund,
    /** @type {number} */ status,
    /** @type {object} */ rumpf
  ) => {
    const weiter = await einlassZuruecknehmen({ jobId, grund, stempel, imagePath });
    if (weiter) return antwortAufWiederholung(res, weiter, requestId);
    res.status(status).json(rumpf);
  };

  try {
    await storeImage(file.buffer, file.mimeType, imagePath);
  } catch (err) {
    /* Der Stunden-Slot ist hier schon gezogen, aber es entsteht nie eine
       Analyse — das Kind sieht "ueberlastet". Ein Speichern, das mit einem
       Fehler endet, kann trotzdem geschrieben haben: deshalb loeschen. */
    console.log(
      JSON.stringify({
        requestId,
        traceId,
        warning: "store-or-create-failed",
        error: /** @type {Fehler} */ (err).message,
      })
    );
    return zuruecknehmen("store_failed", 503, { error: "Queue unavailable", code: "store_failed" });
  }

  const { platz, stand } = await standUndPlatz(jobId, einlassgrenze);
  if (stand && !imEinlass(stand)) {
    /* Ein anderer Versuch desselben Fotos war schneller. Ist der Auftrag schon
       vorbei, loescht niemand mehr das eben gespeicherte Foto. */
    if (stand.status !== "queued" && stand.status !== "processing") await deleteImage(imagePath);
    return antwortAufWiederholung(res, stand, requestId);
  }
  if (!platz) {
    console.log(JSON.stringify({ requestId, traceId, warning: "queue-too-deep-nachtraeglich" }));
    return zuruecknehmen(null, 429, SCHLANGE_VOLL);
  }

  try {
    await enqueueJob(jobId);
  } catch (err) {
    /* Job ist angelegt, aber Cloud Tasks hat ihn nicht angenommen — sonst
       bliebe er für immer `queued` und der Client pollt ewig. Sauber als
       `failed` markieren, den Platz zurückgeben (BIZ-001: dieser Job löst
       nie eine echte Analyse aus) und das Bild gleich wieder löschen. */
    console.log(
      JSON.stringify({
        requestId,
        traceId,
        jobId,
        warning: "enqueue-failed",
        error: /** @type {Fehler} */ (err).message,
      })
    );
    return zuruecknehmen("enqueue_failed", 503, { error: "Queue unavailable", code: "enqueue_failed" });
  }
  await alsEingereihtMarkieren(jobId); /* Vermerk fuer Wiederholungen */

  /* Ohne jobId und traceId (27.09.2026): Auf dem Erfolgsweg eines Auftrags
     traegt keine Logzeile eine Kennung — Begruendung in handle-process-job.js
     ("AB HIER KEINE KENNUNG IM LOG"). requestId ist ein Server-Zufall. */
  console.log(JSON.stringify({ requestId, step: "enqueue", status: "ok" }));
  res.status(200).json({ jobId, resultToken });
}

module.exports = {
  anlegenGescheitert,
  alsEingereihtMarkieren,
  einlassAbschliessen,
  einlassZuruecknehmen,
  SCHLANGE_VOLL,
  VERMERK_HOECHSTENS_MS,
  EINREICHUNG_MUSTER,
  auftragsNummerFuer,
  feldAus,
  festeNummerAus,
  wiederholungBeantwortet,
  zweiterVersuchVerloren,
};
