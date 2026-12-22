/**
 * error-logger.js — Anonymes Client-Error-Logging.
 *
 * Sendet strukturierte Fehler-Metadaten an /api/errors. DSGVO: keine PII,
 * keine IP-Speicherung serverseitig, keine Cookies, kein User-Tracking —
 * nur Fehler-Typ, Phase, Dauer, anonyme Hardware-/Netzwerk-Klassen + grober
 * User-Agent.
 *
 * ── Warum es hier eine Warteschlange gibt (v3.3.1, BUG-2026-08-17-04) ──
 *
 * Bis v3.3.0 ging die Meldung per `fetch` raus und ein Fehler dabei wurde
 * still verschluckt. Das klingt harmlos, ist aber die Stelle, an der sich die
 * Fehlererfassung selbst aushebelt: Der haeufigste Fehler dieser Anwendung ist
 * „Verbindung weg" — und die Meldung darueber muss ueber genau die Verbindung,
 * die weg ist. Die Fehlerklasse, die am dringendsten sichtbar sein muesste,
 * war damit die einzige, die systematisch unsichtbar blieb.
 *
 * Belegt an echten Daten: Im 30-Tage-Diagnose-Bucket lagen ganze ZWEI
 * Client-Fehler, obwohl im selben Zeitraum mehrere Nutzer Fehler gemeldet
 * hatten. Die Statistik sah sauber aus, weil das Messmittel bei genau diesem
 * Fehler mit ausfiel.
 *
 * ── Warum die Warteschlange NUR im Arbeitsspeicher liegt ──
 *
 * NICHT im `sessionStorage` und nicht im `localStorage`. Die
 * Datenschutzerklaerung zaehlt abschliessend auf, was im Browser abgelegt wird;
 * ein weiterer Eintrag hiesse, den Rechtstext an eine Funktion anzupassen. Die
 * Reihenfolge ist umgekehrt — der Rechtstext ist die Vorgabe, der Code richtet
 * sich danach. Wer diese Warteschlange „haltbarer" machen will, aendert also
 * zuerst nichts hier.
 *
 * Sie lebt deshalb als einfaches Array im Modul. Sie hinterlaesst
 * NICHTS im Browser, ueberdauert kein Neuladen und braucht keine Zeile in der
 * Datenschutzerklaerung — der Seite steht ohnehin frei, waehrend ihrer Laufzeit
 * Daten im Arbeitsspeicher zu halten (das Profil selbst liegt genauso dort).
 *
 * Was das kostet, ehrlich benannt: Wer den Tab schliesst oder neu laedt,
 * waehrend das Netz weg ist, dessen Meldung ist verloren. Abgedeckt ist der
 * Fall, der in den Logs tatsaechlich auftrat — die Verbindung kommt zurueck,
 * waehrend die Seite noch offen ist.
 */

import { collectClientContext, coarseUserAgent } from "./client-context.js";
import { apiUrl } from "./api-basis.js";

/* Im Betrieb direkt Cloud Run (EU), sonst relativ — siehe api-basis.js. */
const ERROR_ENDPOINT = apiUrl("/api/errors");
/* Deckel gegen Endlos-Wachstum: Bei einem laengeren Netzausfall koennte sonst
   jeder Poll-Durchgang eine Meldung nachlegen. Die aeltesten fliegen zuerst —
   der juengste Fehler ist der, der zum aktuellen Zustand passt. */
const WARTESCHLANGE_MAX = 10;

/** Reiner Arbeitsspeicher — bewusst kein sessionStorage, kein localStorage.
   Siehe Modul-Kommentar.
   @type {object[]} */
let warteschlange = [];

/** @param {object} payload */
function zurueckstellen(payload) {
  warteschlange.push(payload);
  if (warteschlange.length > WARTESCHLANGE_MAX) {
    warteschlange = warteschlange.slice(-WARTESCHLANGE_MAX);
  }
}

/* Nachsenden nach einer Pause (07.10.2026): Meldet sich der Browser nie als
   getrennt — bei einem kurzen Abriss im Schul-WLAN der Normalfall —, kommt
   auch kein „wieder online". Die Meldung laege dann bis zum Verlassen der
   Seite, und die Auswertung saehe gerade die Verbindungsabrisse verspaetet
   oder gar nicht. Deshalb drei Versuche in wachsendem Abstand, solange die
   Seite offen ist. Danach bleiben „wieder online" und das Verlassen der Seite.
   Gebaut ist das fuer Abrisse und kurze Serverfehler. Lehnt der Server wegen
   zu vieler Anfragen ab (429), helfen die drei Versuche kaum: Seine Sperre je
   Adresse dauert laenger als alle drei Pausen zusammen.
   Abgelegt wird dabei weiterhin nichts — die Uhr lebt wie die Warteschlange
   nur im Arbeitsspeicher. */
const NACHSENDE_PAUSEN_MS = [15000, 60000, 180000];
let nachsendeVersuche = 0;
/** @type {Zeitgeber|null} */
let nachsendeUhr = null;

function planeNachsenden() {
  if (nachsendeUhr !== null || nachsendeVersuche >= NACHSENDE_PAUSEN_MS.length) return;
  nachsendeUhr = setTimeout(() => {
    nachsendeUhr = null;
    /* Inzwischen zugestellt („wieder online", Verlassen der Seite)? Dann war
       das kein Versuch — sonst begaenne die naechste Stoerung bei 60 statt
       bei 15 Sekunden. */
    if (warteschlange.length === 0) return;
    nachsendeVersuche += 1;
    fehlerNachschicken();
  }, NACHSENDE_PAUSEN_MS[nachsendeVersuche]);
}

/** Nur fuer Tests und die Selbstpruefung: aktueller Stand der Warteschlange. */
export function offeneMeldungen() {
  return warteschlange.slice();
}

/**
 * Schickt eine Meldung ab. Gelingt das nicht, wandert sie in die
 * Warteschlange.
 *
 * `keepalive` sorgt dafuer, dass der Beacon auch beim Tab-Schliessen noch
 * durchgeht. Beachte: `fetch` lehnt einen echten Netzfehler mit einer
 * abgelehnten Promise ab — ein HTTP-Fehlerstatus dagegen gilt als Erfolg.
 * Beides wird hier getrennt behandelt, sonst zaehlte ein 500er als zugestellt.
 * @param {object} payload
 */
function senden(payload) {
  return fetch(ERROR_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    keepalive: true,
  })
    .then((resp) => {
      /* 4xx bedeutet: Der Server WILL diese Meldung nicht (Whitelist, Format).
         Sie erneut zu schicken, wuerde nur die Warteschlange verstopfen. 5xx
         dagegen ist ein voruebergehendes Serverproblem — die heben wir auf.
         BUG-2026-08-20-16: 429 gehoert zur zweiten Gruppe, nicht zur ersten. Die
         Antwort heisst "gerade zu viele", nicht "will ich nicht" — und sie kommt
         ausgerechnet dann, wenn viele Geraete gleichzeitig Fehler melden, also im
         Massenfehler-Fall, fuer den die Erfassung ueberhaupt gebaut wurde. Vorher
         verschwanden genau diese Meldungen lautlos; die 429-Ablehnung selbst wird
         serverseitig nicht protokolliert (Routine-Request-Logs sind bewusst
         ausgeschlossen), es blieb also gar keine Spur. */
      if (resp && !resp.ok && (resp.status >= 500 || resp.status === 429)) {
        throw new Error(`HTTP ${resp.status}`);
      }
      return true;
    })
    .catch(() => {
      zurueckstellen(payload);
      planeNachsenden();
      return false;
    });
}

/**
 * Schickt zurueckgestellte Meldungen nach. Wird beim Ereignis „wieder online",
 * beim Verlassen der Seite und nach einer Pause gerufen (planeNachsenden).
 *
 * Die Warteschlange wird VOR dem Senden geleert und eine misslungene Meldung
 * von `senden()` wieder zurueckgelegt. Andernfalls koennte ein Fehlschlag
 * mitten in der Schleife Meldungen doppelt ablegen.
 *
 * @returns {Promise<number>} Anzahl der erfolgreich zugestellten Meldungen.
 */
export function fehlerNachschicken() {
  if (warteschlange.length === 0) return Promise.resolve(0);
  const offen = warteschlange;
  warteschlange = [];
  return Promise.all(offen.map((p) => senden(p))).then((ergebnisse) => {
    /* Alles zugestellt: Die naechste Stoerung bekommt wieder alle Versuche. */
    if (warteschlange.length === 0) nachsendeVersuche = 0;
    return ergebnisse.filter(Boolean).length;
  });
}

/** Verdrahtet das Nachschicken. Wird einmal beim Seitenstart gerufen. */
export function initFehlerNachsendung() {
  window.addEventListener("online", () => {
    fehlerNachschicken();
  });
  /* Letzter Versuch, bevor die Seite geht. `keepalive` in senden() haelt die
     Anfrage am Leben, auch wenn das Dokument schon abgebaut wird. Ist das Netz
     weiterhin weg, ist die Meldung verloren — das ist der bewusst getragene
     Preis dafuer, nichts im Browser zu hinterlassen. */
  window.addEventListener("pagehide", () => {
    fehlerNachschicken();
  });
}

/** Nur der erwartete Typ kommt durch, sonst `null`. `laenge` kuerzt.
 * @param {unknown} wert
 * @param {number} [laenge] */
const textOderNull = (wert, laenge) => (typeof wert === "string" ? wert.slice(0, laenge) : null);
/** @param {unknown} wert */
const messwertOderNull = (wert) => (typeof wert === "number" && isFinite(wert) ? wert : null);

/* Zustand der Seite im Augenblick des Fehlers; ohne Browser-Umgebung gelten Vorgaben. */
const istOnline = () => (typeof navigator !== "undefined" ? navigator.onLine : true);
const istVerborgen = () => (typeof document !== "undefined" ? document.hidden : false);
const seitenPfad = () => (typeof location !== "undefined" && location.pathname) || "";

/** DIE FESTE FELDLISTE der Meldung — gespiegelt in functions/src/handle-errors.js.
   Ein Feld, das hier nicht steht, geht nie hinaus.
   @param {Error|null|undefined} error
   @param {Fehlerkontext} context
   @param {Geraeteangaben} client */
function baueMeldung(error, context, client) {
  return {
    errorName: (error && error.name) || "Error",
    errorMessage: ((error && error.message) || "").slice(0, 500),
    phase: textOderNull(context.phase) ?? "unknown",
    durationMs: messwertOderNull(context.durationMs) ?? 0,
    online: istOnline(),
    hidden: istVerborgen(),
    userAgent: coarseUserAgent(),
    url: seitenPfad(),
    requestId: textOderNull(context.requestId),
    traceId: textOderNull(context.traceId),
    httpStatus: typeof context.httpStatus === "number" ? context.httpStatus : null,
    /* 17.12.2026: Versuche des Hochladens (1 bis 3) — nie die Zufallszahl dahinter. */
    versuche: messwertOderNull(context.versuche),
    wakeLock: textOderNull(context.wakeLock),
    fileFormat: textOderNull(context.fileFormat),
    errorDetail: textOderNull(context.errorDetail),
    fileSizeKb: messwertOderNull(context.fileSizeKb),
    msSeitAuswahl: messwertOderNull(context.msSeitAuswahl),
    zweiterLeseweg: textOderNull(context.zweiterLeseweg),
    /* Kopf-Lesetest (16.09.2026): "ok", "leer" oder ein Fehlername — kein Inhalt. */
    kopfLesetest: textOderNull(context.kopfLesetest, 40),
    /* Ausweichweg (09.11.2026): "ok" kommt hier nie an; sonst "kein-helfer",
       "status-422:NotReadableError", "leer" oder ein Fehlername — kein Inhalt. */
    ausweichweg: textOderNull(context.ausweichweg, 40),
    /* Lesefehler (09.10.2026): Art der Zeitangabe der Datei ("keine",
       "sekunden", "millisekunden", "unbekannt") und Vergleich mit der
       vorigen Auswahl ("neu", "gleich", "bis-2s", "stunden", "anders") —
       feste Woerter, kein Datum, kein Dateiname. */
    dateizeit: textOderNull(context.dateizeit, 15),
    zeitsprung: textOderNull(context.zeitsprung, 10),
    timings: context.timings && typeof context.timings === "object" ? context.timings : null,
    client,
  };
}

/** @param {Error} error
 * @param {Fehlerkontext} [context] */
export function logClientError(error, context = {}) {
  try {
    const payload = baueMeldung(error, context, collectClientContext());

    /* Ist das Geraet nachweislich offline, gar nicht erst senden: Der Versuch
       scheitert ohnehin und die Warteschlange ist der schnellere Weg. */
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      zurueckstellen(payload);
      return;
    }

    senden(payload);
  } catch (_) {
    /* niemals werfen */
  }
}
