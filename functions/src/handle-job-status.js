"use strict";

/**
 * handle-job-status.js — GET /job-status?jobId=… (Queue-Architektur v2.0).
 *
 * Leichtgewichtiger Polling-Endpoint. Der Client fragt hier im Sekundentakt
 * den Stand seines Jobs ab und erhält: Status, Warteschlangen-Position,
 * grobe ETA und — sobald fertig — das Ergebnis.
 *
 * DELETE /job-status?jobId=…&token=… meldet einen noch WARTENDEN Job ab, den
 * der Browser nicht mehr abholt (siehe verwerfeAufWunsch).
 *
 * Kein IP-Rate-Limit: Der Endpoint wird konstruktionsbedingt im 2-Sekunden-
 * Takt gepollt; der Upload-Rate-Limiter (für /enqueue) würde legitime
 * Workshop-Klassen hinter einer geteilten Schul-IP sofort aussperren. Schutz
 * stattdessen: Die jobId ist eine zufällige, praktisch nicht erratbare
 * Firestore-ID, und der teure Einstieg (/enqueue) ist sehr wohl limitiert.
 * Ein Poll löst nur einen günstigen Firestore-Read aus.
 */

const { geltendeWerte } = require("./betriebsprofil");
const { MISTRAL_MODEL, modellEinstellungen } = require("./config");
const { dauerJeAnalyse } = require("./durchsatz");
const { wartezeitSekunden } = require("./warteschlangen-rechnung");
const { getFeatureFlags } = require("./feature-flags");
const { getJob, getQueuePosition, markFailedIfStale, touchJob, abandonJob } = require("./jobs");
const { ticketPasst, antworteFertig } = require("./ergebnis-abholung");
const { belegtesFreigeben } = require("./ruecknahme");

/* Firestore-Auto-IDs: genau 20 Zeichen aus [A-Za-z0-9] (jobs.js:58 nutzt
   `jobsRef().doc()` ohne eigenen Namen). Bewusst eng gefasst — alles, was nicht
   so aussieht, ist keine Job-Nummer dieses Systems. */
const JOB_ID_MUSTER = /^[A-Za-z0-9]{20}$/;

/* SEC-2026-08-13-C: Mindestabstand zwischen zwei Herzschlag-Schreibvorgängen.
   Der Client pollt im Sekundentakt; die Karenz für "Client noch da" liegt bei
   Minuten. 30 s nimmt den Großteil der Schreibvorgänge weg, ohne dass ein Job
   fälschlich als verlassen gilt. */
const TOUCH_MINDESTABSTAND_MS = 30_000;

/** Wartezeit-Schätzung aus der Warteschlangen-Position.

   FEATURE-2026-08-29-02: Rechnet mit der GEMESSENEN Dauer der letzten Läufe
   statt mit `QUEUE_AVG_JOB_SECONDS`. Die feste Zahl stammte vom 23.05. und war
   am 28.08. um mehr als die Hälfte zu optimistisch — eine Ansage, die nicht
   stimmt, ist schlechter als keine.

   `null` heißt ausdrücklich „keine belastbare Zeitangabe" (zu wenige oder zu
   alte Messwerte). Der Client zeigt dann die Position, die immer stimmt.
   @param {number} position */
async function etaForPosition(position) {
  const { sekunden, frisch, gemessen } = await dauerJeAnalyse(await isGemesseneDauerAn());
  if (gemessen && !frisch) return null;
  /* Die Parallelitaet kommt aus dem Einstellungssatz. Frueher stand hier der
     Code-Wert: Wer die Warteschlange umstellte, bekam eine Wartezeit-Ansage,
     die zur alten Zahl passte — der Fehler war fuer den Wartenden unsichtbar.
     BUG-2026-10-03-35: Gerechnet wird mit der engeren von zwei Bremsen
     (Parallelitaet und Rate), an derselben Stelle wie die Einlassgrenze. */
  const { werte } = await geltendeWerte();
  if (!werte || !sekunden) return null;
  return wartezeitSekunden(werte, position, sekunden);
}

/* Flag-Abfrage, die niemals wirft: Ist Firestore nicht erreichbar, gilt der
   Code-Wert — dieselbe Rückfallebene wie im Rest des Moduls. */
async function isGemesseneDauerAn() {
  try {
    const flags = await getFeatureFlags();
    return flags.useGemesseneDauer === true;
  } catch (_) {
    return false;
  }
}

/** PRIV-2026-10-03-57: Der Browser meldet einen Job ab, den er nicht mehr
   abholt — jemand hat ein anderes Foto gewählt. Ohne Abmeldung liefe die
   Analyse des verworfenen Fotos trotzdem (ein KI-Aufruf, ein Platz im
   Stundenkontingent), bis die Karenz des Aufräumdienstes greift.

   Zwei Grenzen, beide Pflicht:
   - Nur mit dem Abhol-Ticket des Jobs (PRIV-003). Die Job-Nummer allein
     genügt nicht — sonst könnte, wer eine Nummer kennt, fremde Aufträge
     abräumen.
   - Nur ein noch WARTENDER Job. Was schon in Arbeit oder fertig ist, bleibt
     unberührt (`abandonJob` prüft das in einer Transaktion).

   Danach dieselbe Rücknahme wie im Aufräumdienst (ruecknahme.js): Bild
   löschen und Platz im Stundenkontingent zurückgeben. Der Aufrufer wertet die
   Antwort nicht aus; scheitert etwas, räumt der Aufräumdienst wie bisher.
   @param {Auftrag} job
   @param {string} token
   @param {Antwort} res */
async function verwerfeAufWunsch(job, token, res) {
  if (!ticketPasst(job, token)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  let verworfen = false;
  try {
    if (job.status === "queued" && (await abandonJob(job.id))) {
      verworfen = true;
      await belegtesFreigeben(job);
    }
  } catch (err) {
    /* Ohne jobId und ohne Fehlertext (wie in handle-reap.js): Ein
       Firestore-Fehlertext kann den Dokumentpfad samt jobId enthalten. */
    console.log(
      JSON.stringify({
        severity: "WARNING",
        warning: "job-abmelden-fehlgeschlagen",
        code: (err && /** @type {Fehler} */ (err).code) || null,
        art: (err && /** @type {Fehler} */ (err).name) || null,
      })
    );
  }
  res.status(200).json({ verworfen });
}

/** Ohne Einstellungssatz (07.10.2026): Fristen und Wartezeit kommen aus dem
   Satz; fehlt er, werfen die Stellen, die ihn brauchen. Bisher blieb das
   ungefangen — der Browser bekam einen Serverfehler, und jede Abfrage (alle
   zwei Sekunden je wartendem Geraet) schrieb eine Fehlerzeile in den Alarm.
   Jetzt: 503, eine Warnung ohne Auftragsnummer. Der Browser fragt weiter wie
   bei jeder kurzen Stoerung; den Alarm zum fehlenden Satz loesen der Einlass
   und die Satz-Wache aus, nicht jede einzelne Abfrage.
   @param {Anfrage} req
   @param {Antwort} res */
async function handleJobStatus(req, res) {
  try {
    await beantworte(req, res);
  } catch (err) {
    if (!err || /** @type {Fehler} */ (err).code !== "config_missing") throw err;
    console.log(JSON.stringify({ severity: "WARNING", warning: "job-status-ohne-einstellungssatz" }));
    res.status(503).json({ error: "config_missing" });
  }
}

/** Prueft Methode und Auftragsnummer, bevor irgendetwas gelesen wird.
   Liefert den Eingabefehler oder null.
   @param {Anfrage} req
   @param {string} jobId */
function eingabeFehler(req, jobId) {
  if (req.method !== "GET" && req.method !== "DELETE") return { status: 405, error: "Method not allowed" };
  if (!jobId) return { status: 400, error: "Missing jobId" };
  /* AUDIT-BEFUND SEC-2026-08-12-08: Ohne Formatprüfung reicht ein Aufruf mit
     einer Job-Nummer wie "a/b" bis in `.doc()`, wo die Firestore-Bibliothek
     wirft ("path does not contain an even number of components"). Der Handler
     fing nichts ab, firebase-functions protokollierte "Unhandled error" mit
     severity ERROR, und die Alarmrichtlinie feuert auf genau diesen Dienst —
     ein beliebiger Dritter konnte so ohne Anmeldung den Fehleralarm (E-Mail
     und Push) auslösen, alle 5 Minuten, kostenlos.
     Firestore-Auto-IDs sind 20 Zeichen aus [A-Za-z0-9]; alles andere kann kein
     echter Job sein und wird als Eingabefehler beantwortet, nicht als
     Serverabsturz. Im Zweifel verweigern (KERN: fail-closed). */
  if (!JOB_ID_MUSTER.test(jobId)) return { status: 400, error: "Invalid jobId" };
  return null;
}

/** Eine Angabe aus der Adresse, nur als Text — Listen und Objekte zaehlen nicht.
 * @param {Anfrage} req
 * @param {string} name */
const angabe = (req, name) => (req.query && typeof req.query[name] === "string" ? req.query[name] : "");

/** @param {Auftrag} job
 * @param {string} jobId
 * @param {Antwort} res */
async function antworteWartend(job, jobId, res) {
  /* Liveness-Herzschlag: Dieser Poll belegt, dass der Client noch da ist.
     SEC-2026-08-13-C: NICHT bei jedem Poll schreiben. Vorher war /api/job-status
     ein unauthentifizierter Schreib-Verstärker (ein `update()` je Poll, während
     der Kommentar "nur ein günstiger Read" behauptete). Der Herzschlag wird nur
     aufgefrischt, wenn der letzte älter als TOUCH_MINDESTABSTAND_MS ist — das
     kostet nichts an Liveness (die Karenz ist Minuten, nicht Sekunden) und nimmt
     den Großteil der Schreibvorgänge weg. */
  const zuletzt = Number(job.lastSeenAt || 0);
  if (Date.now() - zuletzt >= TOUCH_MINDESTABSTAND_MS) {
    await touchJob(jobId);
  }
  const position = await getQueuePosition(job);
  res.status(200).json({
    status: "queued",
    position,
    etaSeconds: await etaForPosition(position),
  });
}

/** v3.0 Phase 1: Der bereits angekommene Live-Profiltext, sobald der
   Worker ihn ins Job-Dokument gelegt hat (fest eingebaut seit 10.09.2026,
   vorher Flag `useLiveText`). Er ist ein Vorgriff auf das `result` und
   unterliegt deshalb DEMSELBEN PRIV-003-Abhol-Ticket wie das fertige
   Ergebnis — der Client schickt das Ticket ohnehin bei jedem Poll mit.
   Vor der ersten Welle fehlen die Felder einfach.
   @param {Auftrag} job
   @param {string} token */
async function liveVorgriff(job, token) {
  if (typeof job.liveText !== "string" || !ticketPasst(job, token)) return {};
  /** @type {Partial<Statusantwort>} */
  const felder = { liveText: job.liveText };
  /* DOC-2026-08-13-FE-08: Zeitstempel des Live-Text-Stands. Der Client wertet
     ihn derzeit nicht aus (Teil des Live-Text-Protokolls, für Reihenfolge/
     Debugging reserviert) — bewusst mitgegeben und getestet, kein toter Rest. */
  felder.liveTextStand = typeof job.liveTextStand === "number" ? job.liveTextStand : null;
  /* Tipp-Anlauf des gewaehlten Modells (modell-einstellungen.js):
     Der Browser kennt das Modell nicht, der Anlauf haengt aber daran. */
  const { modell } = await geltendeWerte();
  felder.tippAnlaufMs = modellEinstellungen(modell || MISTRAL_MODEL).tippAnlaufMs;
  /* Neuversuch nach Verbindungsabriss (01.10.2026, jobs.setLiveText): Steigt
     die Zahl, faengt die Live-Anzeige von vorn an; eine kleinere ist eine
     verspaetete Welle der verworfenen Antwort. */
  if (Number.isInteger(job.liveTextVersuch)) felder.liveTextVersuch = job.liveTextVersuch;
  /* v3.0 Phase 3: Der Beast-Text, sobald das Modell ihn schreibt —
     BEWUSST im selben Ticket-Block: dieselbe PRIV-003-Bindung, kein
     zweiter Pruefpfad. Solange Beast fehlt, fehlt auch das Feld. */
  if (typeof job.liveTextBeast === "string") felder.liveTextBeast = job.liveTextBeast;
  /* FEATURE-2026-08-29-01: Fertige Kategorie-Karten — BEWUSST im selben
     Ticket-Block wie die Texte. Sie sind derselbe Vorgriff auf `result`
     und unterliegen damit derselben PRIV-003-Bindung; ein zweiter
     Pruefpfad waere eine zweite Stelle, an der man ihn vergessen kann. */
  for (const feld of /** @type {const} */ (["liveKartenStandard", "liveKartenBeast"])) {
    if (Array.isArray(job[feld])) felder[feld] = job[feld];
  }
  return felder;
}

/** @param {Auftrag} job
 * @param {string} token
 * @param {Antwort} res */
async function antworteLaufend(job, token, res) {
  /* Der Job läuft bereits — die Restzeit ist die Dauer einer Analyse. */
  const laufend = await dauerJeAnalyse(await isGemesseneDauerAn());
  const stand = {
    status: "processing",
    position: 0,
    etaSeconds: laufend.gemessen && !laufend.frisch ? null : laufend.sekunden,
  };
  const vorgriff = await liveVorgriff(job, token);
  res.status(200).json({ ...stand, ...vorgriff });
}

/** Je Zustand des Auftrags eine Antwort; unbekannte Zustaende gelten als gescheitert.
 * @param {Auftrag} job
 * @param {{ jobId: string, token: string }} anfrage
 * @param {Antwort} res */
async function beantworteStand(job, { jobId, token }, res) {
  if (job.status === "queued") return antworteWartend(job, jobId, res);
  if (job.status === "processing") return antworteLaufend(job, token, res);
  if (job.status === "done") return antworteFertig(job, token, res);
  if (job.status === "abandoned") {
    /* Der Client hatte die Seite verlassen; der Job wurde nicht verarbeitet.
       Beim Wiederkehren erfährt er das hier und kann neu hochladen. */
    res.status(200).json({ status: "abandoned" });
    return;
  }
  /* status === "failed" */
  res.status(200).json({ status: "failed", errorReason: job.errorReason || "unknown" });
}

/** @param {Anfrage} req
 * @param {Antwort} res */
async function beantworte(req, res) {
  const jobId = angabe(req, "jobId");
  const abgelehnt = eingabeFehler(req, jobId);
  if (abgelehnt) {
    res.status(abgelehnt.status).json({ error: abgelehnt.error });
    return;
  }
  /* PRIV-003: Abhol-Ticket fürs Ergebnis (vom enqueue an genau diesen Browser
     ausgegeben). Status/Position bleiben ohne Ticket abrufbar; nur das fertige
     `result` ist an das Ticket gebunden. */
  const token = angabe(req, "token");

  const job = await getJob(jobId);
  if (!job) {
    res.status(404).json({ error: "Job not found" });
    return;
  }
  if (req.method === "DELETE") {
    await verwerfeAufWunsch(job, token, res);
    return;
  }
  /* Hängt der Job zu lange in `processing` (Worker abgestürzt o.ä.), hier
     auf `failed` kippen — damit der pollende Client nicht ewig wartet. */
  const stand = job.status === "processing" ? await markFailedIfStale(job) : job;
  await beantworteStand(stand, { jobId, token }, res);
}

/* _etaForPosition ist fuer die Pruefung exportiert: Ohne Einstellungssatz
   muss die Wartezeit-Ansage "weiss nicht" liefern statt einer Zahl. Der Test
   dafuer lief zuvor gruen, OHNE die Funktion je aufzurufen — sie war nicht
   exportiert und die Pruefung uebersprang sich selbst (gefunden 30.08.2026). */
module.exports = { handleJobStatus, _etaForPosition: etaForPosition };
