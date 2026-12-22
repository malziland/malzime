/**
 * telemetry-logger.js — Anonyme Success-/Performance-Telemetrie.
 *
 * Sendet strukturierte Performance-Metriken an /api/telemetry: keine PII,
 * keine IP, kein Cookie, keine persistente Speicherung — nur Timings, Modus
 * und Motiv (Mensch/Tier). Gegenstueck zum error-logger, separater Endpoint
 * (INFO severity statt ERROR), damit Cloud Logging die Klassen sauber trennt.
 *
 * SEIT 26.09.2026 OHNE GERAETEANGABEN UND OHNE VORGANGSKENNUNG: Die
 * Erfolgsmeldung kommt Sekunden nach der Kinderschutz-Zeile an (beide 30 Tage
 * im Diagnose-Speicher); ueber die Uhrzeit liess sich die Altersschaetzung
 * dem Geraet zuordnen. Browsertyp, Bildschirm, Netz und Sprache des Geraets
 * schickt nur noch der error-logger — fuer die Fehlersuche. Der Server
 * verwirft die Angaben auch, falls ein aelterer Browser sie noch sendet
 * (functions/src/handle-telemetry.js).
 */

import { leseRcTicket } from "./rc-ticket.js";
import { apiUrl } from "./api-basis.js";

/* Im Betrieb direkt Cloud Run (EU), sonst relativ — siehe api-basis.js. */
const TELEMETRY_ENDPOINT = apiUrl("/api/telemetry");

/** @param {unknown} wert
 * @returns {number|null} */
function endlicheZahl(wert) {
  return typeof wert === "number" && isFinite(wert) ? wert : null;
}

/** @param {unknown} wert */
function objektOderNull(wert) {
  return wert && typeof wert === "object" ? wert : null;
}

/** @param {string} eventType
 * @param {Messkontext} [context] */
export function logTelemetry(eventType, context = {}) {
  try {
    const payload = {
      eventType: typeof eventType === "string" ? eventType : "unknown",
      durationMs: endlicheZahl(context.durationMs) ?? 0,
      /* 17.12.2026: Versuche des Hochladens (1 bis 3) — nie die Zufallszahl dahinter. */
      versuche: endlicheZahl(context.versuche),
      online: typeof navigator !== "undefined" ? navigator.onLine : true,
      hidden: typeof document !== "undefined" ? document.hidden : false,
      url: (typeof location !== "undefined" && location.pathname) || "",
      timings: objektOderNull(context.timings),
      meta: objektOderNull(context.meta),
    };

    fetch(TELEMETRY_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  } catch (_) {
    /* niemals werfen */
  }
}

/**
 * Realitäts-Check (v3.1): meldet die Selbsteinschätzung als anonymes
 * Ereignis. BEWUSST ein eigener, minimaler Pfad statt logTelemetry():
 * Es gehen AUSSCHLIESSLICH die Kategorie-Stufen und das Einmal-Ticket über
 * die Leitung — keine traceId, keine jobId, kein UserAgent, keine
 * Geräteklassen, nichts, was die Eingabe mit einer Analyse oder einem Gerät
 * verknüpfen könnte (Privacy-Zusage der Spezifikation). Den Score rechnet
 * der Server selbst.
 *
 * KA-02: Das Ticket (ein bedeutungsloser Zufallswert aus der
 * job-status-Antwort) beweist dem Server nur „echte Analyse" und wird dort
 * sofort entwertet — er loggt und speichert es nicht. Ohne Ticket zählt die
 * Stimme nicht; gesendet wird trotzdem NICHT anders (der Bildschirm-Check
 * funktioniert unabhängig davon).
 * @param {Record<string, number>} stufen
 */
export function logRealitaetsCheck(stufen) {
  try {
    const ticket = leseRcTicket();
    const nutzlast = ticket
      ? { eventType: "realitaets-check", stufen, ticket }
      : { eventType: "realitaets-check", stufen };
    fetch(TELEMETRY_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(nutzlast),
      keepalive: true,
    }).catch(() => {});
  } catch (_) {
    /* niemals werfen */
  }
}
