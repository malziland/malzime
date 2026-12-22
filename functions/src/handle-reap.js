"use strict";

/**
 * handle-reap.js — Reaper für hängengebliebene Queue-Jobs (v2.0).
 *
 * Läuft als geplante Function im Minutentakt und räumt drei Sorten auf:
 *
 *  1. Verlassene wartende Jobs — Status `queued`, aber der Client-Herzschlag
 *     (`lastSeenAt`) ist älter als das Karenz-Fenster: Der Browser pollt nicht
 *     mehr, der Nutzer hat die Seite verlassen. → `abandoned`. Damit wird kein
 *     Mistral-Call mehr für ein Ergebnis verbraucht, das niemand abholt, und
 *     der Warteschlangen-Platz wird für andere frei.
 *
 *  2. Hängende Jobs — Status `processing` über dem Verarbeitungs-Timeout
 *     (Worker abgestürzt). `markFailedIfStale` greift nur, wenn ein Client
 *     pollt; pollt keiner mehr, bliebe das Dokument ewig liegen. → `failed`.
 *
 *  2c. PRIV-107b: Zugestellte Ergebnisse nach Ablauf des Browser-
 *     Wiederholungs-Fensters (15 min ab Erstzustellung) — das Dokument hat
 *     ab da keinen Zweck mehr, der Browser zeigt das Ergebnis ohnehin nicht
 *     mehr an. Vorher deckelte nur Zweig (3) mit 2 h.
 *
 *  3. Abgelaufene Job-Dokumente — älter als JOB_RETENTION_MS. Das Dokument
 *     wird endgültig gelöscht (Datensparsamkeit: das fertige Profil im Feld
 *     `result` soll nicht unbegrenzt liegen bleiben).
 *
 * Vor dem Loeschen in (2c)/(3) zaehlen Werbe-Wache und statistik.js, am Ende
 * schauen Wartezeit- und Guthaben-Wache (je eine Datei *-wache.js).
 * Bei (1) und (2) wird das zwischengespeicherte Bild mitgelöscht (die GCS-
 * Lifecycle-Regel bleibt nur das Sicherheitsnetz).
 */

const {
  findAbandonedJobs,
  findUeberfaelligeJobs,
  findStaleProcessingJobs,
  findExpiredJobs,
  findZugestellteJobs,
  abandonJob,
  failJob,
  deleteJob,
  nachmeldenBeimLoeschen,
} = require("./jobs");
const { pruefeErinnerungsLebenszeichen } = require("./erinnerungs-waechter");
const { deleteImage } = require("./queue-storage");
const { belegtesFreigeben } = require("./ruecknahme");
const { zaehleVorDemLoeschen } = require("./statistik");
const { pruefeWartezeit } = require("./wartezeit-wache");
const { pruefeWerbung } = require("./werbe-wache");
const { pruefeGuthaben } = require("./guthaben-wache");
const {
  neuerLauf,
  neueFrist,
  sicherFinden,
  jeAuftrag,
  werteLaufAus,
  LAEUFE_BIS_ALARM,
} = require("./aufraeum-abfragen");

/* Obergrenze der Jobs, die ein einzelner Lauf je Sorte abräumt — verhindert,
   dass ein extremer Rückstau einen Lauf überlange macht. Der nächste Lauf
   (1 min später) nimmt den Rest. */
/* Die Stapelgroesse kommt aus dem Einstellungssatz (aufraeumStapel). Die
   find*-Funktionen holen sie sich selbst, wenn kein Wert uebergeben wird. */

/** (1) und (2b): einen wartenden Auftrag verwerfen, der nie eine Analyse machte.
 * @param {Auftrag} job */
async function nimmZurueck(job) {
  const ok = await abandonJob(job.id);
  /* Schlug der Übergang fehl, hat ein Worker den Job zwischen Query und
     Abbruch geclaimt — er läuft noch und braucht das Bild: nichts anfassen. */
  if (!ok) return false;
  /* BIZ-001: Foto loeschen und Stunden-Slot zurückgeben (ruecknahme.js). */
  await belegtesFreigeben(job);
  return true;
}

/** (2) In `processing` hängende Jobs → failed.
 * @param {Auftrag} job */
async function lassScheitern(job) {
  await failJob(job.id, "processing_timeout");
  await deleteImage(job.imagePath);
  return true;
}

/** Das Dokument loeschen. OPS-2026-10-03-31: Was eine Fehlermeldung zeigte und
   noch nicht gemeldet ist, wird jetzt gemeldet — in beiden Loeschzweigen.
   @param {Auftrag} job */
async function loescheDokument(job) {
  await deleteJob(job.id);
  nachmeldenBeimLoeschen(job);
}

/** (2c) PRIV-2026-08-12-26: Erst loeschen, dann pruefen. Scheitert die Bild-
   loeschung, bleibt das Job-Dokument mit seinem `imagePath` stehen — sonst
   verschwindet der einzige Verweis auf die Datei und niemand kann sie je
   wieder finden. Der naechste Reaper-Lauf versucht es erneut; spaetestens
   Zweig (3) raeumt das Dokument nach 2 h ab.
   @param {Auftrag} job */
async function loescheZugestellten(job) {
  if (job.imagePath && !(await deleteImage(job.imagePath))) return false;
  await loescheDokument(job);
  return true;
}

/** (3) BUG-002 (Audit 2026-08-10): Zuerst das Bild, dann das Dokument.
   Mit dem Dokument verschwindet `imagePath` — danach kennt niemand mehr
   den Pfad, und ein Bild, das ein anderer Pfad liegen gelassen hat,
   waere endgueltig verwaist. Dieser Zweig sieht JEDEN abgelaufenen Job
   unabhaengig vom Status und ist damit die einzige Stelle, die jede
   denkbare Waise erwischt: Stirbt der Worker hart, kippt der erste
   Client-Poll den Job ueber `markFailedIfStale` auf `failed` — ohne
   Loeschung — und Zweig (2) sucht nur nach `processing`, findet ihn also
   nie wieder. Deckelt die Verweildauer auf 2 h statt auf die
   Lifecycle-Regel (1 Tag).

   PRIV-2026-08-12-26: Auch hier erst pruefen. Anders als in Zweig (2c)
   wird das Dokument hier trotzdem geloescht, wenn die Bildloeschung
   dauerhaft scheitert — sonst sammelten sich abgelaufene Dokumente mit
   Nutzerdaten unbegrenzt an, und das waere der schwerere Verstoss. Der
   Fehlschlag ist dank deleteImage laut (severity ERROR) und faellt damit
   in die Alarmrichtlinie.
   @param {Auftrag} job */
async function loescheAbgelaufenen(job) {
  const bildWeg = job.imagePath ? await deleteImage(job.imagePath) : true;
  if (!bildWeg) {
    console.error(
      JSON.stringify({
        severity: "ERROR",
        error: "reap-bild-blieb-liegen",
        hinweis: "Dokument wird trotzdem geraeumt; das Bild faellt auf die Lifecycle-Regel zurueck.",
      })
    );
  }
  await loescheDokument(job);
  return true;
}

/** DER ABLAUF EINES LAUFS. Die Reihenfolge traegt Zusagen: Die Werbe-Wache und
   die dauerhaften Zaehler sehen einen Auftrag, BEVOR er geloescht wird.
   Die drei Melder: Versandwege der Wachen (index.js: ntfy); ohne sie nur Protokoll.
   `lebenszeichen`: nach einem vollstaendigen Lauf (aufraeumdienst-lebenszeichen.js).
   @param {{ melder?: Melder|null, werbeMelder?: Melder|null, guthabenMelder?: Melder|null, lebenszeichen?: (() => Promise<void>)|null }} [optionen] */
async function reapJobs({ melder = null, werbeMelder = null, guthabenMelder = null, lebenszeichen = null } = {}) {
  const lauf = neuerLauf();
  /* (1) Verlassene wartende Jobs → abandoned. */
  const verlassen = await sicherFinden("abandoned", () => findAbandonedJobs(), lauf);
  const abandoned = await jeAuftrag(lauf, verlassen, "abandon-failed", nimmZurueck);

  /* (2) In `processing` hängende Jobs → failed. */
  const haengend = await sicherFinden("stale", () => findStaleProcessingJobs(), lauf);
  const staleProcessing = await jeAuftrag(lauf, haengend, "fail-stale-failed", lassScheitern);

  /* (2b) SEC-003: Jobs, die nur noch durch Pollen am Leben gehalten werden.
     Jeder Poll erneuert `lastSeenAt`, deshalb sieht Zweig (1) sie nie. Ohne
     diese Grenze kann jemand 500 Mini-Uploads anlegen, im Takt weiterfragen und
     damit das komplette Stundenfenster dauerhaft blockieren — ohne dass je ein
     Platz zurueckkommt. Nach 35 Minuten wartet niemand mehr ernsthaft; der
     Browser gibt bereits nach 30 auf. */
  const zuLangeWartend = await sicherFinden("ueberfaellig", () => findUeberfaelligeJobs(), lauf);
  const ueberfaellig = await jeAuftrag(lauf, zuLangeWartend, "overdue-failed", nimmZurueck);

  /* (2c) PRIV-107b: Zugestellte Ergebnisse nach dem Browser-Wiederholungs-
     Fenster löschen — Bild zuerst (BUG-002-Regel), defensiv: normal ist es
     nach der Analyse längst weg. Davor die Werbe-Wache (wirft nie): Ein kurzes
     Zustellfenster naehme ihr sonst Auftraege weg, bevor sie sie zaehlt. */
  await pruefeWerbung({ melder: werbeMelder });
  neueFrist(lauf, "zugestellt");
  const abgeholt = await sicherFinden("zugestellt", () => findZugestellteJobs(), lauf);
  /* ZAEHLEN VOR DEM LOESCHEN (16.10.2026): wirft nie, wartet begrenzt; scheitert
     es, wird trotzdem geloescht, doppelt zaehlt nichts (statistik.js). */
  const zaehlLauf = {}; /* eine Zeitgrenze fuer beide Zweige */
  await zaehleVorDemLoeschen(abgeholt, zaehlLauf);
  neueFrist(lauf, "zugestellt");
  const zugestellt = await jeAuftrag(lauf, abgeholt, "delete-delivered-failed", loescheZugestellten);

  /* (3) Abgelaufene Job-Dokumente → gelöscht. */
  neueFrist(lauf, "abgelaufen");
  const abgelaufen = await sicherFinden("expired", () => findExpiredJobs(), lauf);
  await zaehleVorDemLoeschen(abgelaufen, zaehlLauf); /* wie in (2c) */
  neueFrist(lauf, "abgelaufen");
  const expired = await jeAuftrag(lauf, abgelaufen, "delete-expired-failed", loescheAbgelaufenen);

  /* Vor den Wachen: Auch wenn eine von ihnen haengt, ist der Lauf ausgewertet. */
  werteLaufAus(lauf);
  if (lebenszeichen && !lauf.unvollstaendig) await lebenszeichen(); /* wirft nie */

  /* AUDIT-BEFUND OPS-2026-08-12-11, P5-K03, P5-K06: Waechter ueber die
     Erinnerung, die taegliche Wache und einen vergessenen Wartungsmodus. Hier,
     weil dieser Lauf jede Minute kommt und in der Alarmrichtlinie steht. */
  await pruefeErinnerungsLebenszeichen(LAEUFE_BIS_ALARM);

  /* Beide Wachen hier, weil dieser Lauf jede Minute kommt. Werfen nie. */
  await pruefeWartezeit({ melder });
  await pruefeGuthaben({ melder: guthabenMelder });

  const ergebnis = { abandoned, staleProcessing, expired, ueberfaellig, zugestellt };
  console.log(JSON.stringify({ step: "reap", ...ergebnis }));
  return ergebnis;
}

module.exports = { reapJobs };
