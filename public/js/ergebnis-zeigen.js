/* ── Das fertige Ergebnis zeigen ─────────────────────────────────────────
   Seit 22.12.2026 ein eigenes Modul (vorher Teil von api.js). Hier steht, was
   vom fertigen Ergebnis bis zum Profil auf dem Bildschirm geschieht; wann ein
   Ergebnis da ist und zu welchem Durchgang es gehoert, entscheidet der Ablauf
   in api.js.

   `lauf` ist der Durchgang, dem das Ergebnis gehoert: seine Nummer (`myId`),
   seine Vorgangskennung (`traceId`) und seine Messwerte (`timings`). */

import { elements } from "./dom.js";
import { state } from "./state.js";
import { setStatus } from "./ui.js";
import { renderCurrentMode } from "./render.js";
import * as liveAnzeige from "./live-anzeige.js";
import * as realitaetsCheck from "./realitaets-check.js";
import { t, getLanguage, texteAbwarten } from "./i18n.js";
import { logClientError } from "./error-logger.js";
import { logTelemetry } from "./telemetry-logger.js";
import { PROFIL_FERTIG } from "./beast-lockruf.js";
import { wakeLockStatus } from "./wake-lock.js";
import { markiereErgebnisZustellung } from "./auftrag-speicher.js";
import { meldeSichtbarenFehler, liveAbbrechenWegenFehler } from "./sichtbare-fehler.js";

/**
 * Rendert das fertige Queue-Ergebnis (renderCurrentMode → Success-Telemetrie).
 * v3.0.0: Lief Live-Text, wird VOR dem Rendern der Rest-Puffer im
 * Schnellvorlauf ausgetippt — deshalb async. Das Rendern samt Verdecken der
 * Enthüllung bleibt danach synchron im selben Frame.
 * @param {Anzeigeergebnis|null|undefined} data Das Ergebnis des Servers.
 * @param {Durchgang} lauf
 * @param {Aufbereitung|null} prepared Die Aufbereitung des Fotos, zu dem dieses
 *        Ergebnis gehört (Ort und Aufnahmedatum daraus bleiben im Browser).
 * @param {boolean} [liveErlaubt] Nur beim frischen Upload: Der fertige Text
 *        geht vor dem Rendern noch an die Live-Anzeige.
 */
export async function renderQueueResult(data, lauf, prepared, liveErlaubt = false) {
  /* PRIV-107: Ab der ersten Zustellung läuft die Wiederholungs-Frist. */
  markiereErgebnisZustellung();
  if (!data) {
    /* Nie halben Live-Text stehen lassen — Karte weg, normale Fehlermeldung. */
    liveAbbrechenWegenFehler();
    setStatus(t("error.queueFailed"), lauf.traceId, "error.queueFailed");
    meldeSichtbarenFehler("error.queueFailed", "ergebnis-leer", {
      traceId: lauf.traceId,
      requestId: String(lauf.myId),
    });
    return;
  }
  ortUndDatumEinsetzen(data, prepared);

  const renderStart = Date.now();
  /* v3.0.0: Erst den ungetippten Rest im Schnellvorlauf zu Ende tippen (ohne
     Live-Lauf löst das sofort auf), DANN rendern — sonst bricht das Tippen
     mitten im Wort ab und das Ergebnis springt hart ins Bild. */
  if (liveErlaubt) schlusstextUebergeben(data);
  await liveAnzeige.schnellVorlauf();
  await texteAbwarten();
  if (state.requestId !== lauf.myId) return;

  zeichneErgebnis(data);
  meldeErgebnis(data, lauf, renderStart);
}

/** Client-seitige Daten injizieren — GPS/dateTimeOriginal erreichen nie unsere
   Server. Nach einem Reload fehlt die Aufbereitung; dann bleibt GPS leer.
   BUG-2026-10-03-45: Eingesetzt wird die Aufbereitung DIESES Durchgangs,
   die der Aufrufer mitgibt — nicht, was gerade im gemeinsamen Zustand
   steht.
   @param {Anzeigeergebnis} data
   @param {Aufbereitung|null} prepared */
function ortUndDatumEinsetzen(data, prepared) {
  if (!data.exif) data.exif = {};
  if (prepared && prepared.gps) {
    data.exif.gpsLatitude = prepared.gps.latitude;
    data.exif.gpsLongitude = prepared.gps.longitude;
  }
  if (prepared && prepared.dateTimeOriginal) {
    data.exif.dateTimeOriginal = prepared.dateTimeOriginal;
  }
}

/** Der Live-Anzeige den fertigen Text beider Profile geben — nicht beim
   Tierprofil und nicht, wenn die Analyse gesperrt endete.
   @param {Anzeigeergebnis} data */
function schlusstextUebergeben(data) {
  if (!data.profiles || data.meta?.mode === "animal" || data.meta?.mode === "blocked") return;
  liveAnzeige.schlusstext({
    standard: data.profiles.normal?.profileText,
    beast: data.profiles.boost?.profileText,
  });
}

/** Alles, was sich auf dem Bildschirm aendert — in einem Zug, ohne Warten.
 * @param {Anzeigeergebnis} data */
function zeichneErgebnis(data) {
  state.lastData = data;
  renderCurrentMode(data);
  /* v3.1: Realitäts-Check VOR der Enthüllung aufbauen — bei einem echten
     Menschen-Profil wird die Karte sichtbar und die Enthüllung staffelt
     sie zwischen Manipulations- und Datenwert-Box mit ein; bei Tier-
     Profil, blocked oder leerem Profil bleibt sie versteckt. */
  realitaetsCheck.neuesErgebnis(data);
  const liveEnthuellung = enthuelleOderMeldeFertig(data);
  setStatus("");
  /* Kein Sprung nach oben mitten in der Enthüllung — der Blick bleibt bei
     der Live-Karte („das wirkt irgendwie unnatürlich", Live-Test 11.08.).
     Ohne Live-Lauf bleibt das alte Verhalten unverändert. */
  if (!liveEnthuellung) window.scrollTo({ top: 0, behavior: "smooth" });
  fokusAufErgebnis();
}

/** v3.0: Lief für diesen Job Live-Text, wird das eben Gerenderte im selben
   Frame verdeckt und gestaffelt enthüllt (live-anzeige.js). Lief KEINER
   (Tier-Profil, blocked, Wiederaufnahme nach einem Neuladen), räumt
   abbrechen() höchstens eine verwaiste Live-Karte weg — der heutige Pfad
   bleibt Pixel für Pixel unverändert.
   Antwort: ob enthüllt wird.
   @param {Anzeigeergebnis} data */
function enthuelleOderMeldeFertig(data) {
  if (liveAnzeige.hatLiveGelaufen() && data.profiles && data.meta?.mode !== "animal") {
    liveAnzeige.starteEnthuellung();
    return true;
  }
  liveAnzeige.abbrechen();
  /* OHNE Enthuellung steht das Profil hier schon vollstaendig da — dann
     meldet es niemand sonst. Der Beast-Lockruf haengt sonst nur am Ende
     der Enthuellung und bliebe in genau diesen Faellen stumm: beim
     Tier-Profil und vor allem bei der Wiederaufnahme nach einem Neuladen.
     Die Wache gegen Fehlerfaelle sitzt im Empfaenger, der auf
     `data-has-result` prueft (js/beast-lockruf.js). */
  document.dispatchEvent(new CustomEvent(PROFIL_FERTIG));
  return false;
}

/* Fokus auf das Ergebnis, damit Screenreader dort weiterlesen — aber nur,
   wenn niemand ihn inzwischen selbst bewegt hat.
   BUG-2026-09-10-01: Bis 4.8.1 zog dieser Zeitgeber den Fokus in JEDEM
   Fall auf den Ergebnisbereich. Wer in den 300 ms schon den Beast-
   Umschalter angesteuert hatte, verlor ihn mitten im Tastendruck: Die
   Leertaste ging am Schalter runter und am Ergebnisbereich hoch, und der
   Schalter blieb stehen. Nachgestellt mit angehaltener Uhr (e2e/a11y-
   fokus-nach-ergebnis.test.js); in der Pipeline dreimal als roter
   Tastatur-Test (30.08., 01.09., 10.09.). */
function fokusAufErgebnis() {
  const fokusBeimRendern = document.activeElement;
  setTimeout(() => {
    const jetzt = document.activeElement;
    if (jetzt !== fokusBeimRendern && jetzt !== document.body) return;
    if (elements.resultsPanel) elements.resultsPanel.focus({ preventScroll: true });
  }, 300);
}

/** Meldet den Ausgang: eine gesperrte Analyse als Fehler, jede als Messwert.
 * @param {Anzeigeergebnis} data
 * @param {Durchgang} lauf
 * @param {number} renderStart */
function meldeErgebnis(data, lauf, renderStart) {
  const { timings } = lauf;
  const meta = data.meta || {};
  /* BUG-2026-08-17-05: Ein `blocked`-Ergebnis IST ein Fehler — der Nutzer
     sieht die Karte „technischer Fehler", nicht sein Profil. Der Grund steht
     in `blockedReason` und wird mitgeschickt. */
  if (meta.mode === "blocked") {
    logClientError(new Error(data.blockedReason || "blocked.generic"), {
      phase: "analyse-blockiert",
      durationMs: timings.totalMs,
      requestId: String(lauf.myId),
      traceId: lauf.traceId,
      wakeLock: wakeLockStatus(),
    });
  }
  /* Ohne Vorgangskennung und ohne Geraeteangaben (26.09.2026, Begruendung
     in telemetry-logger.js). */
  const { versuche, ...messung } = timings; /* die Versuchszahl ist kein Messwert */
  logTelemetry("analyze-success", {
    durationMs: timings.totalMs,
    versuche,
    timings: { ...messung, renderMs: Date.now() - renderStart },
    meta: {
      subject: typeof meta.subject === "string" ? meta.subject : undefined,
      mode: typeof meta.mode === "string" ? meta.mode : undefined,
      lang: getLanguage(),
      queue: true,
    },
  });
}
