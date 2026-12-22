"use strict";

/**
 * handle-process-job.js — Worker der Queue-Architektur (v2.0).
 *
 * Wird AUSSCHLIESSLICH von Cloud Tasks aufgerufen (POST mit { jobId }).
 * Der Schutz vor öffentlichem Aufruf liegt auf IAM-Ebene: die processJob-
 * Function wird NICHT public deployt — nur der Service-Account von Cloud
 * Tasks erhält die Invoker-Rolle (siehe index.js + Deploy-Schritt). Cloud
 * Run weist unauthentifizierte Aufrufe damit ab, bevor dieser Code läuft.
 *
 * Ablauf:
 *  1. Job aus Firestore lesen, claimen (idempotent: queued → processing).
 *  2. Bild aus Storage laden.
 *  3. Analyse (job-pipelines.js): ein KI-Aufruf mit Foto, ein kleiner fuer die
 *     Beast-Werbung, Kinderschutz.
 *  4. Ergebnis ins Job-Dokument schreiben (completeJob).
 *  5. Bild aus Storage löschen (immer — Erfolg ODER Fehler).
 *
 * Idempotenz: Liefert Cloud Tasks denselben Task doppelt, schlägt der
 * zweite claimJob fehl → der Worker bestätigt nur (200) und tut nichts.
 *
 * Fehlerverhalten: Jeder Pipeline-Fehler wird zu einem regulären „blocked"-
 * Ergebnis (completeJob mit blockedReason) — der Client bekommt eine saubere,
 * renderbare Antwort. Der Worker antwortet
 * immer mit 200; ein Job, der den Worker zum Absturz bringt, wird vom
 * Stale-Timeout in jobs.js aufgefangen.
 */

const { isLocalQueueMode, localQueueConcurrency } = require("./config");
const { loggeMinorSafety } = require("./job-helfer");

/* Der Analyseweg. Hier bleiben Annahme des Auftrags und Wegschreiben des Ergebnisses. */
const { runPipeline } = require("./job-pipelines");
const { incrementTotals, zaehlerNachtragen } = require("./counter");
const { belegtesFreigeben } = require("./ruecknahme");
const { getJob, claimJob, ergebnisSpeichern, ersatzErgebnisSpeichern } = require("./jobs");
const { isAbandoned, abandonJob, countProcessingJobs } = require("./jobs");
const { geltendeWerte } = require("./betriebsprofil");
const { deleteImage } = require("./queue-storage");
const { redispatchJobLocal } = require("./cloud-tasks");
/* FEATURE-2026-08-29-02: Jede erfolgreiche Analyse meldet ihre Dauer. */
const { meldungOhneInhalt } = require("./protokoll-ohne-inhalt");
const { merkeDauer } = require("./durchsatz");

/** Antwort an Cloud Tasks: 200 heisst "erledigt, nicht noch einmal".
 * @param {Antwort} res
 * @param {string} reason */
const bestaetige = (res, reason) => res.status(200).json({ ok: false, reason });

/** Zeile VOR dem Claim — nur dort darf die jobId im Protokoll stehen (siehe
   "AB HIER KEINE KENNUNG IM LOG").
   @param {string} jobId
   @param {string} status
   @param {object} [mehr] */
const melde = (jobId, status, mehr = {}) =>
  console.log(JSON.stringify({ step: "process-job", jobId, status, ...mehr }));

/** OPS-2026-08-13-34: Ein Worker kann nach dem Claim sterben (Instanz-Kill,
   OOM). Cloud Tasks stellt binnen 0,1 s erneut zu und trägt dabei
   `X-CloudTasks-TaskRetryCount ≥ 1`. Trifft eine solche Wiederholung auf einen
   Job, der noch `processing` ist, ist der vorige Versuch mit hoher
   Wahrscheinlichkeit abgestürzt — der Nutzer wartet sonst bis zu 9 Minuten auf
   `failed` (die Request-Logs mit dem 503 sind per PRIV-12 ausgeschlossen).
   Seit 01.10.2026 eine WARNUNG: Den Alarm loest das `failed` aus (jobs.js),
   sonst kaeme eine zweite Nachricht, bei falschem Verdacht eine ohne Fehler
   beim Kind. Der idempotente Claim verhindert jede Doppelverarbeitung.
   @param {Anfrage} req
   @param {Auftrag} job
   @param {string} jobId */
function meldeAbsturzVerdacht(req, job, jobId) {
  const retryCount = Number(req.headers && req.headers["x-cloudtasks-taskretrycount"]);
  if (!(retryCount >= 1 && job.status === "processing")) return;
  console.warn(
    JSON.stringify({
      severity: "WARNING",
      step: "process-job",
      jobId,
      error: "worker-abgestuerzt-verdacht",
      retryCount,
      hinweis:
        "Task-Wiederholung traf einen noch verarbeitenden Job - der vorige Worker ist vermutlich abgestuerzt. Der Nutzer wartet sonst bis zur Stale-Grenze auf failed.",
    })
  );
}

/** Ohne Einstellungssatz laeuft keine Analyse, statt mit erfundenen Werten
   zu rechnen. Jeder Versuch schreibt die Fehlerzeile (sie loest den
   Alarm aus) und antwortet 503. Die Warteschlange versucht es hoechstens
   im Minutenabstand erneut und hoert nach 30 Minuten auf (Regel bei
   Google, scripts/verify-infrastructure.sh Abschnitt 1a). Als gescheitert
   markiert wird der Auftrag hier NICHT: Er bleibt wartend. Kommt der Satz
   zurueck, laeuft er mit dem naechsten Versuch an; sonst gibt der Browser
   nach 30 Minuten mit „dauert zu lange" auf, und der Aufraeumdienst
   verwirft den Auftrag nach `wartendesHoechstalterMs`, sobald er selbst
   wieder Betriebswerte hat.
   @param {Antwort} res
   @param {string} jobId
   @param {string|null} [grund] */
function ohneEinstellungssatz(res, jobId, grund) {
  console.error(JSON.stringify({ step: "process-job", jobId, status: "kein-einstellungssatz", grund }));
  res.status(503).json({ ok: false, reason: "config_missing" });
}

/** Liveness: Hat der Client die Seite verlassen, während der Job wartete?
   Dann gar nicht erst Mistral aufrufen — Job auf `abandoned` setzen, Bild
   löschen, fertig. Backstop für die Lücke, bis der Reaper den Job erwischt.
   @param {Antwort} res
   @param {Auftrag} job
   @param {string} jobId */
async function verwirfVerlassenen(res, job, jobId) {
  const didAbandon = await abandonJob(jobId);
  /* BIZ-001: nur freigeben, wenn DIESER Aufruf den Job wirklich verlassen hat
     (sonst Doppel-Freigabe, falls der Reaper parallel war). Übergang verloren
     heisst: Entweder hat der Reaper parallel abgeräumt (Bild dort gelöscht)
     oder ein zweiter Dispatch hat den Job geclaimt und braucht das Bild noch —
     in beiden Fällen gehört das Aufräumen ihm. */
  if (didAbandon) await belegtesFreigeben(job);
  melde(jobId, didAbandon ? "abandoned" : "abandon-raced");
  bestaetige(res, "abandoned");
}

/** Lokal-Modus-Drosselung: Cloud Tasks gibt es im Emulator nicht. Sind schon
   genug Jobs in Verarbeitung, diesen Job vertagen — er bleibt `queued` und
   wird kurz darauf erneut angestoßen. So staut sich eine echte Warteschlange
   mit sichtbaren Positionen. In Produktion (kein QUEUE_LOCAL) ist dieser
   Block inaktiv — dort drosselt das echte Cloud Tasks.
   `true`: vertagt, die Antwort ist gegeben.
   @param {Antwort} res
   @param {Auftrag} job
   @param {string} jobId */
async function lokalVertagt(res, job, jobId) {
  if (!isLocalQueueMode() || job.status !== "queued") return false;
  const processing = await countProcessingJobs();
  if (!(processing >= localQueueConcurrency())) return false;
  redispatchJobLocal(jobId);
  melde(jobId, "deferred", { processing });
  bestaetige(res, "deferred");
  return true;
}

/** Der Claim ging verloren: Ein anderer Versuch hat den Auftrag, oder er ist beendet.
 * @param {Antwort} res
 * @param {Auftrag} job
 * @param {string} jobId */
async function schonVergeben(res, job, jobId) {
  /* Schon beendet: Hier raeumt niemand mehr auf. Ein Nachzuegler des Einlasses
     kann das Foto erst nach dem Beenden gespeichert haben (P2-K01). */
  if (job.status !== "queued" && job.status !== "processing") await deleteImage(job.imagePath);
  melde(jobId, "already-claimed", { jobStatus: job.status });
  bestaetige(res, "already_claimed");
}

/* AB HIER KEINE KENNUNG IM LOG (26./27.09.2026): Ab dem Claim kann dieser
   Aufruf die Kinderschutz-Zeile schreiben (geschaetztes Alter, 30 Tage im
   Diagnose-Speicher, bewusst ohne Vorgangskennung, PRIV-2026-09-10-02).
   Zwei Wege wuerden sie trotzdem mit der Vorgangskennung verbinden — und
   darueber mit den Geraeteangaben, die der Browser unter dieser Kennung in
   Fehlermeldungen schickt:
     1. Das Label `execution_id` steht an JEDER Logzeile eines Aufrufs (die
        Laufzeit schreibt es; firebase-tools schaltet es beim Deploy ein,
        abschalten laesst es sich nicht).
     2. Die Dauern der Zeilen von Analyse und Abholung ergeben Anlage- und
        Fertigzeitpunkt des Auftrags millisekundengenau, und der
        Fertigzeitpunkt liegt Millisekunden neben der Kinderschutz-Zeile.
   Deshalb schreibt kein Aufruf mit Analyse und weder Annahme noch
   Abholung eines erfolgreichen Auftrags jobId oder traceId ins Log, auch
   keine Fehlerzeile des Aufraeumdienstes (feste Fristen). Die Dauern
   bleiben. Wie man "nie abgeholt" ohne Kennung naehert und welche Wege
   noch Kennungen tragen: docs/SECURITY-MODEL.md, Abschnitt "Erfolgsweg
   eines Auftrags ohne Kennung im Log". Pruefung (alle Ausgaben des
   jeweiligen Aufrufs): analyse-aufruf-ohne-kennung.test.js,
   handle-enqueue.test.js, handle-job-status.test.js, handle-reap.test.js. */

/** Fehlertexte ohne Kennung (27.09.2026): Ein Firestore-Fehler zu diesem
   Auftrag kann den Dokumentpfad samt jobId nennen (etwa "No document to
   update: projects/.../jobs/<jobId>"), ein Speicherfehler den Bildpfad.
   Die Texte bleiben fuer die Fehlersuche lesbar; entfernt werden die
   bekannten Werte dieses Auftrags und jeder Firestore-Pfad.
   @param {Auftrag} job
   @param {string} jobId
   @returns {(text: unknown) => string} */
const ohneKennungVon = (job, jobId) => (text) => {
  let t = String(text || "").replace(/projects\/[^\s'"`,)]+/g, "‹pfad›");
  for (const wert of [jobId, job.traceId, job.imagePath]) {
    if (typeof wert === "string" && wert) t = t.split(wert).join("‹kennung›");
  }
  return t;
};

/* BUG-2026-08-13-35: Rückgabewert des Speicherns auswerten. Er liefert
   `false`, wenn der Job nicht mehr `processing` ist (der Reaper hat ihn
   zwischenzeitlich auf `failed` gekippt, und eine CPU-gedrosselt wieder
   auflebende Fortsetzung landet hier). Vorher wurde das verworfen: das
   fertige Ergebnis ging still verloren, `incrementTotals` zählte trotzdem
   eine Analyse, und die Logzeile behauptete `status: "done"` — das Log log
   aktiv, statt zu schweigen. Seit 01.10.2026 eine Warnung: Den Alarm hat
   der Wechsel auf `failed` bereits ausgeloest (jobs.js). */
function meldeVerworfen() {
  console.warn(
    JSON.stringify({
      severity: "WARNING",
      step: "process-job",
      error: "ergebnis-verworfen-job-bereits-terminal",
      hinweis:
        "completeJob gab false - der Job war nicht mehr processing (Reaper/markFailedIfStale war schneller). Ergebnis wird NICHT gezaehlt.",
    })
  );
}

/** @param {Auftrag} job
 * @param {{ result: Ergebnis, success: boolean }} ausgang
 * @param {number} start */
function meldeAbschluss(job, { result, success }, start) {
  console.log(
    JSON.stringify({
      step: "process-job",
      status: success ? "done" : "blocked",
      /* OPS-2026-08-31-01: Der SPERRGRUND gehoert ins Server-Log. Vorher
         stand hier nur `status: "blocked"` — bei einem Vorfall liess sich
         die Ursache nicht mehr feststellen. Am 31.08. war sie nur deshalb
         rekonstruierbar, weil das Frontend sie als client-error
         zurueckmeldete; eine Sekunde frueher weggeklickt und sie waere fuer
         immer weg gewesen. Kein Personenbezug: einer von wenigen festen
         Bezeichnern (blocked.overloaded, blocked.apiError, ...).
         Bei Erfolg bleibt das Feld WEG, damit die Logsuche nach echten
         Sperren nicht von leeren Werten eingefaerbt wird. */
      ...(success ? {} : { blockedReason: result.blockedReason || null }),
      mode: result.meta.mode,
      /* Wartezeit in der Warteschlange: erstellt → Verarbeitungsbeginn.
         `start` wird unmittelbar nach dem erfolgreichen Claim gesetzt. */
      queueWaitMs: typeof job.createdAt === "number" ? start - job.createdAt : null,
      totalMs: Date.now() - start,
    })
  );
}

/** Analysieren, speichern, zaehlen, melden. `false`: Der Auftrag war schon
   beendet, das Ergebnis ist verworfen.
   @param {Auftrag} job
   @param {string} jobId
   @param {number} start
   @param {(text: unknown) => string} ohneKennung */
async function analysiereUndSpeichere(job, jobId, start, ohneKennung) {
  const { result, success, kennzahlen } = await runPipeline(job);
  /* Mit den Kennzahlen fuer die dauerhaften Zaehler — im selben
     Schreibvorgang wie das Ergebnis, kein zusaetzlicher (statistik.js). */
  const gespeichert = await ergebnisSpeichern(jobId, result, kennzahlen);
  if (!gespeichert) {
    meldeVerworfen();
    return false;
  }
  if (success) {
    await incrementTotals().catch((err) =>
      console.log(JSON.stringify({ warning: "incrementTotals-error", error: ohneKennung(err.message) }))
    );
  }
  meldeAbschluss(job, { result, success }, start);
  /* FEATURE-2026-08-29-02: Die Dauer dieses Laufs fuettert die Wartezeit-
     Ansage der naechsten Besucher. NUR bei Erfolg — ein blockierter oder an
     der Uhr gestorbener Lauf sagt nichts darueber, wie lange eine Analyse
     braucht, und wuerde die Ansage verfaelschen. Abgewartet wie der Zaehler
     oben (BUG-2026-10-03-29): Das Ergebnis steht schon, das Kind wartet nicht.
     Wirft nie; einen Fehlschlag meldet die Messung selbst (durchsatz.js). */
  if (success) await merkeDauer((Date.now() - start) / 1000);
  return true;
}

/** Unerwarteter Fehler → trotzdem ein sauberes, renderbares blocked-
   Ergebnis liefern. Liess sich nur das fertige Ergebnis nicht speichern
   (BUG-2026-10-03-30), nennt die Meldung das Speichern, nicht die KI.
   @param {Fehler} err
   @param {Auftrag} job
   @param {string} jobId
   @param {number} start
   @param {(text: unknown) => string} ohneKennung */
async function speichereErsatz(err, job, jobId, start, ohneKennung) {
  console.log(
    JSON.stringify({
      step: "process-job",
      status: "error",
      error: ohneKennung(meldungOhneInhalt(err)),
      totalMs: Date.now() - start,
    })
  );
  await ersatzErgebnisSpeichern(jobId, job, err && err.code === "ergebnis_speichern" ? err.code : null).catch((e) =>
    console.log(JSON.stringify({ warning: "completeJob-error", error: ohneKennung(meldungOhneInhalt(e)) }))
  );
}

/** Alles nach dem Claim: Dieser Aufruf besitzt den Auftrag und raeumt auf
   jedem Weg hinter sich auf.
   @param {Antwort} res
   @param {Auftrag} job
   @param {string} jobId */
async function verarbeite(res, job, jobId) {
  const ohneKennung = ohneKennungVon(job, jobId);
  const start = Date.now();
  /* Stundenzaehler (11.09.2026): War der Zaehler beim Einlass ausgewichen,
     traegt dieser Auftrag seine Marke jetzt selbst nach — neben der Analyse
     her und vor der Antwort abgewartet, solange die Instanz sicher rechnet
     (counter.js, "GENAU EINMAL IM FENSTER"). Wirft nie. */
  const zaehlerNachtrag =
    job.zaehlerNachtrag === true ? zaehlerNachtragen(/** @type {number} */ (job.zaehlerStempel)) : null;
  try {
    if (!(await analysiereUndSpeichere(job, jobId, start, ohneKennung))) {
      bestaetige(res, "already_terminal");
      return;
    }
  } catch (err) {
    await speichereErsatz(/** @type {Fehler} */ (err), job, jobId, start, ohneKennung);
  } finally {
    /* Bild immer löschen — Erfolg ODER Fehler. Die Storage-Lifecycle-Regel
       ist das zweite Sicherheitsnetz. */
    await deleteImage(job.imagePath);
    if (zaehlerNachtrag) await zaehlerNachtrag;
  }
  res.status(200).json({ ok: true });
}

/** Bis zum Claim: Darf und soll dieser Versuch den Auftrag verarbeiten?
 * @param {Anfrage} req
 * @param {Antwort} res
 * @param {Auftrag} job
 * @param {string} jobId */
async function beansprucheUndVerarbeite(req, res, job, jobId) {
  meldeAbsturzVerdacht(req, job, jobId);
  const { werte, grund } = await geltendeWerte();
  if (!werte) return ohneEinstellungssatz(res, jobId, grund);
  if (isAbandoned(job, werte.livenessGnadenfristMs)) return verwirfVerlassenen(res, job, jobId);
  if (await lokalVertagt(res, job, jobId)) return;

  /* Idempotenter Claim — verhindert Doppelverarbeitung bei Task-Wiederholung. */
  const claimed = await claimJob(jobId);
  if (!claimed) return schonVergeben(res, job, jobId);
  await verarbeite(res, job, jobId);
}

/** @param {Anfrage} req
 * @param {Antwort} res */
async function handleProcessJob(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const jobId = req.body && req.body.jobId;
  if (!jobId || typeof jobId !== "string") {
    /* Kein gültiger Task-Body — bestätigen, damit Cloud Tasks nicht endlos
       einen kaputten Task wiederholt. */
    console.log(JSON.stringify({ step: "process-job", status: "missing-jobId" }));
    bestaetige(res, "missing_jobId");
    return;
  }

  const job = await getJob(jobId);
  if (!job) {
    melde(jobId, "job-not-found");
    bestaetige(res, "job_not_found");
    return;
  }
  await beansprucheUndVerarbeite(req, res, job, jobId);
}

module.exports = { handleProcessJob, runPipeline, _loggeMinorSafety: loggeMinorSafety };
