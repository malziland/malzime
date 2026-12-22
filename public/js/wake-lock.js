/** ── Wake-Lock ──────────────────────────────────────────────────────
   Verhindert, dass das Gerät während der (bis ~3 min langen) Analyse in
   Standby geht. Geht es schlafen, friert der Browser die Seite ein und die
   laufende fetch-Anfrage stirbt — der User sieht beim Aufwachen einen Fehler,
   obwohl der Server fertig gerechnet hat. Best-Effort: nicht jedes Gerät
   unterstützt die API, und ein manueller Power-Knopf-Druck sperrt trotzdem.

   v1.10.8: wakeLockStatus erfasst, ob/warum der Wake-Lock scheitert. Wird in
   der Telemetrie (Success + Error) mitgeschickt. Hintergrund: Der Wake-Lock
   greift offenbar auf keinem Geraet — bisher verschluckte das catch jeden
   Fehler stumm, wir hatten null Diagnose-Daten. Werte: "not-attempted",
   "unsupported", "acquired", "denied:<FehlerName>".

   Seit 10.09.2026 ein eigenes Modul (vorher Teil von api.js).
   @type {WakeLockSentinel|null} */
let wakeLock = null;
let status = "not-attempted";
/* v1.10.8: Guard gegen Doppel-Anfrage. acquireWakeLock wird jetzt aus dem
   User-Gesture-Kontext heraus aufgerufen (app.js handleNewFile, direkt im
   change/drop-Event) — und zusaetzlich als Fallback in analyzeImage. Der
   Guard stellt sicher, dass nur die ERSTE Anfrage zaehlt: ein zweiter Aufruf
   nach `await`-Punkten wuerde auf iOS mit NotAllowedError scheitern und den
   bereits gewonnenen Status ueberschreiben. */
let wakeLockRequested = false;
/* Braucht gerade ein Durchgang den wachen Bildschirm? Steht von der ersten
   Anfrage bis zur Freigabe, auch wenn der Browser die Sperre zwischendurch
   nimmt oder verweigert. */
let gewollt = false;
/* Zaehlt Anforderungen und Freigaben. Die Zusage des Browsers kommt erst eine
   Aufgabe nach der Anforderung; endet die Analyse davor (Datei zu gross,
   Datei fehlt), fand die Freigabe nichts zum Freigeben — und die Zusage, die
   danach eintraf, blieb gehalten. Traegt die Zusage nicht mehr die juengste
   Nummer, wurde inzwischen freigegeben: Sie geht sofort zurueck. */
let laufendeNummer = 0;

/** Stand für die Telemetrie: "not-attempted", "unsupported", "acquired" oder "denied:<FehlerName>". */
export function wakeLockStatus() {
  return status;
}

/* WICHTIG: iOS Safari erlaubt navigator.wakeLock.request("screen") nur,
   solange noch transiente User-Aktivierung besteht — also unmittelbar nach
   dem Tippen, VOR jedem `await`. Deshalb wird diese Funktion aus dem
   synchronen change/drop-Handler (app.js) aufgerufen, nicht erst tief in der
   asynchronen analyzeImage-Pipeline. */
export async function acquireWakeLock() {
  gewollt = true;
  if (wakeLockRequested) return;
  wakeLockRequested = true;
  if (!("wakeLock" in navigator)) {
    status = "unsupported";
    return;
  }
  const meine = ++laufendeNummer;
  try {
    const zusage = await navigator.wakeLock.request("screen");
    if (meine !== laufendeNummer) {
      zusage.release().catch(() => {});
      return;
    }
    wakeLock = zusage;
    status = "acquired";
  } catch (err) {
    /* Eine ueberholte Anforderung aendert nichts mehr — auch nicht, wenn sie
       erst abgelehnt wird, nachdem die naechste schon zugesagt ist. */
    if (meine !== laufendeNummer) return;
    /* Verweigert/nicht verfügbar — kein Abbruch, läuft ohne Wake-Lock weiter. */
    wakeLock = null;
    wakeLockRequested = false; /* das naechste Antippen darf wieder fragen */
    status = "denied:" + (err && /** @type {Error} */ (err).name ? /** @type {Error} */ (err).name : "unknown");
  }
}

/* P1-K10: Wird die Seite verborgen (andere App, anderer Tab), gibt der Browser
   die Sperre von selbst frei. Beim Zurueckkommen wird sie neu angefordert,
   solange der Durchgang laeuft — sonst schlaeft das Geraet beim Warten ein. */
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !gewollt) return;
  if (wakeLock && !wakeLock.released) return;
  wakeLockRequested = false;
  acquireWakeLock();
});

export function releaseWakeLock() {
  gewollt = false;
  /* Guard zuruecksetzen, damit die naechste Analyse wieder anfordern darf. */
  wakeLockRequested = false;
  /* Eine Zusage, die noch unterwegs ist, gilt ab jetzt als freigegeben. */
  laufendeNummer += 1;
  if (!wakeLock) return;
  wakeLock.release().catch(() => {});
  wakeLock = null;
}
