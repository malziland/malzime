"use strict";

/**
 * ergebnis-abholung.js — das fertige Ergebnis herausgeben, nur an den Browser
 * mit dem Abhol-Ticket, und das erste Abholen festhalten.
 *
 * Gerufen von der Statusabfrage (handle-job-status.js). Hier steht auch, wann
 * ein Ticket passt: dieselbe Pruefung gilt fuer das Ergebnis, fuer den
 * Live-Text als Vorgriff darauf und fuer das Abmelden.
 */

const { randomUUID } = require("crypto");
const { markDelivered } = require("./jobs");
const { safeCompare, sha256Hex } = require("./auth");

/** PRIV-003: das fertige Profil nur an den Browser herausgeben, der das
   Abhol-Ticket besitzt. Jeder Job trägt ein Ticket (createJob setzt es
   unkonditional) — fehlt es wider Erwarten, wird nie ausgeliefert statt
   offen zu bleiben.
   @param {Auftrag} job
   @param {string} token */
function ticketPasst(job, token) {
  return Boolean(job.resultToken) && safeCompare(token, job.resultToken);
}

/** Auslieferungs-Messung (Diagnose): Beim ERSTEN Ausliefern eines fertigen
   Jobs den Zeitpunkt festhalten und die Auslieferungs-Lücke loggen —
   `deliveryGapMs` = fertig gerechnet → tatsächlich beim Client angekommen,
   `totalMs` = erstellt → ausgeliefert (die volle serverseitige Kette).
   Erlaubt „done vs. wirklich abgeholt" sauber zu trennen, unabhängig von
   der best-effort Client-Telemetrie. Wiederholte Polls (Reload, zweiter
   Tab) loggen nicht erneut. Der Schreibvorgang wird ABGEWARTET, bevor die
   Antwort hinausgeht (BUG-2026-10-03-29, siehe unten).
   @param {Auftrag} job */
async function vermerkeErstesAbholen(job) {
  const now = Date.now();
  /* KA-02 (Kurzaudit 2026-08-12): Einmal-Ticket für den Realitäts-Check.
     Es wird GENAU EINMAL ausgegeben — bei der ersten Auslieferung, hinter
     derselben Ticket-Prüfung wie das Ergebnis selbst. Der Browser merkt
     es sich (sessionStorage); in der Datenbank liegt nur der Hash. Der
     Telemetrie-Endpunkt zählt eine Realitäts-Check-Stimme nur noch gegen
     ein gültiges, unverbrauchtes Ticket — eine echte Analyse, eine
     Stimme. Der Hash wird mit dem Zeitpunkt der Abholung in EINEM
     Schreibvorgang abgelegt (markDelivered). */
  const rcTicket = randomUUID();
  /* BUG-2026-10-03-29: ABWARTEN, dann antworten. Am Zeitpunkt der
     Abholung haengt die Loeschung des Ergebnisses 15 Minuten spaeter, und
     nach der Antwort fragt dieser Browser nicht noch einmal. Was erst nach
     der Antwort zu Ende laeuft, kommt vielleicht nie an (SECURITY-MODEL,
     "Jeder eingelassene Auftrag zaehlt genau einmal") — das Ergebnis laege
     dann 2 Stunden statt 15 Minuten. Ein Schreibvorgang, Millisekunden.
     Scheitert er auch im zweiten Versuch (jobs.js), bekommt das Kind sein
     Ergebnis trotzdem; dann steht eine Warnung im Protokoll.
     Ohne jobId und ohne Fehlertext (27.09.2026): Diese Zeile steht im
     selben Aufruf wie `job-delivered` (gemeinsames Label execution_id),
     und ein Firestore-Fehlertext kann den Dokumentpfad samt jobId
     enthalten. Nur der Fehlercode. */
  await markDelivered(job.id, sha256Hex(rcTicket)).catch((err) =>
    console.warn(
      JSON.stringify({
        severity: "WARNING",
        warning: "markDelivered-error",
        code: (err && err.code) || null,
        art: (err && err.name) || null,
      })
    )
  );
  /* OHNE jobId UND traceId (27.09.2026): Zeitstempel minus deliveryGapMs
     ergibt den Fertigzeitpunkt, und der liegt Millisekunden neben der
     Kinderschutz-Zeile. Mit Kennung waere die Altersschaetzung darueber
     dem Vorgang zuzuordnen. Wie man "nie abgeholt" ohne Kennung
     naehert: docs/SECURITY-MODEL.md, Abschnitt "Erfolgsweg eines
     Auftrags ohne Kennung im Log". */
  console.log(
    JSON.stringify({
      step: "job-delivered",
      deliveryGapMs: typeof job.finishedAt === "number" ? now - job.finishedAt : null,
      totalMs: typeof job.createdAt === "number" ? now - job.createdAt : null,
    })
  );
  return rcTicket;
}

/** @param {Auftrag} job
 * @param {string} token
 * @param {Antwort} res */
async function antworteFertig(job, token, res) {
  if (!ticketPasst(job, token)) {
    res.status(200).json({ status: "done", result: null, tokenRequired: true });
    return;
  }
  /** @type {Statusantwort} */
  const antwort = { status: "done", result: job.result || null };
  /* Neuversuch (01.10.2026): Sah die Anzeige den letzten Versuch nicht, wirft
     sie den Text der verworfenen Antwort weg statt ihn zu Ende zu tippen. */
  if (Number.isInteger(job.liveTextVersuch)) antwort.liveTextVersuch = job.liveTextVersuch;
  if (!job.deliveredAt) antwort.rcTicket = await vermerkeErstesAbholen(job);
  res.status(200).json(antwort);
}

module.exports = { ticketPasst, antworteFertig };
