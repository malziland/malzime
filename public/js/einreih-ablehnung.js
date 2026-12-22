/* ── Der Server nimmt ein Foto nicht an ──────────────────────────────────
   Seit 22.12.2026 ein eigenes Modul (vorher Teil von analyzeImageQueued in
   api.js). Hier steht, welche Ablehnung welche Anzeige bekommt; wann eine
   Ablehnung vorliegt und dass sie zum juengsten Durchgang gehoert, hat der
   Ablauf in api.js schon geprueft. */

import { setStatus, showLimitBanner, showMaintenanceModal } from "./ui.js";
import { t } from "./i18n.js";
import { logClientError } from "./error-logger.js";
import { wakeLockStatus } from "./wake-lock.js";

/**
 * Zeigt die passende Meldung und meldet die Ablehnung an die Fehlererfassung.
 * @param {number} status HTTP-Status der Ablehnung.
 * @param {Ablehnungsrumpf|null} rumpf Der gelesene Rumpf; null, wenn er kein JSON war.
 * @param {Durchgang} lauf
 */
export function zeigeAblehnung(status, rumpf, lauf) {
  if (!zeigeEigenesFenster(status, rumpf)) {
    const schluessel = ablehnungsText(status, rumpf);
    setStatus(t(schluessel), lauf.traceId, schluessel);
  }
  const { versuche } = lauf.timings;
  logClientError(new Error(`enqueue HTTP ${status}`), {
    phase: "queue-enqueue",
    durationMs: Date.now() - lauf.beginn,
    requestId: String(lauf.myId),
    traceId: lauf.traceId,
    httpStatus: status,
    versuche,
    wakeLock: wakeLockStatus(),
  });
}

/** Stundenlimit und Wartung haben eine eigene Anzeige statt der Statuszeile.
   Antwort: ob eine davon gezeigt wurde.
   @param {number} status
   @param {Ablehnungsrumpf|null} rumpf */
function zeigeEigenesFenster(status, rumpf) {
  if (status === 429 && rumpf && rumpf.blocked === "limit") {
    /* UX-2026-10-03-47: Nur der Limit-Hinweis, keine zweite Zeile. Er
       nennt Ursache und Wartezeit; „Zu viele Anfragen aus eurem Netzwerk.
       Wartet kurz …" daneben widersprach ihm. */
    showLimitBanner(rumpf.retryAfterSeconds || 600);
    return true;
  }
  if (status === 503 && rumpf && rumpf.maintenance) {
    showMaintenanceModal(rumpf.message);
    return true;
  }
  return false;
}

/** Der Schluessel des Textes fuer die Statuszeile.
 * @param {number} status
 * @param {Ablehnungsrumpf|null} rumpf */
function ablehnungsText(status, rumpf) {
  /* UX-2026-08-13-FE-02: Die volle Warteschlange ist im Workshop-Burst der
     ERWARTETE Fall, nicht ein Serverfehler. Vorher fiel er in den letzten Zweig
     ("KI ueberlastet"). Eigener Text; die Wartezeit, die der Server
     mitschickt, wird nicht angezeigt. */
  if (status === 429 && rumpf && rumpf.blocked === "queueFull") return "error.queueFull";
  /* BEFUND 01.09.2026 (Pruefrunde 8, N-P2-2): Dieser Fall fiel in den
     letzten Zweig und zeigte "Die KI ist gerade ueberlastet — bitte 2-3
     Minuten warten". Die KI ist nicht ueberlastet, und Warten hilft
     nicht: Ohne gueltige Betriebseinstellungen kann keine Analyse
     laufen, egal wie lange jemand wartet. Der Text dafuer existiert
     seit jeher (blocked.configMissing, "das liegt nicht an dir und
     nicht an deinem Foto") und wurde am Einlass nie erreicht — der Weg
     dorthin ging nur ueber einen fertigen Job, also den seltenen Fall.

     Der falsche Rat ist der eigentliche Schaden: Eine Klasse, die drei
     Minuten wartet und es dann wieder versucht, verliert die
     Workshop-Zeit zweimal. */
  if (status === 503 && rumpf && rumpf.blocked === "configMissing") return "blocked.configMissing";
  if (status === 413) return "error.imageTooLarge";
  if (status === 400) return "error.invalidFormat";
  /* UX-2026-10-03-47: Jedes uebrige 429 ist die Sperre je
     Netzwerk-Adresse (der Server antwortet dort ohne das Merkmal
     `blocked`). Das ist der Fall „zu viele Anfragen aus eurem Netzwerk"
     — nicht „KI ueberlastet": Eine Klasse hinter einer gemeinsamen
     Schul-Adresse bekaeme sonst die falsche Ursache und den falschen
     Rat. */
  if (status === 429) return "error.rateLimit";
  return "error.serverBusy";
}
