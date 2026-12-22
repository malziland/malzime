"use strict";

/**
 * betriebsprofil-lesen.js — EIN Lesevorgang des Einstellungsdokuments, mit
 * Zeitgrenze (herausgeloest aus betriebsprofil.js am 22.12.2026).
 *
 * Hier steht nur, wie lange auf die Datenbank gewartet wird und was mit einer
 * zu spaeten Antwort geschieht. Was im Dokument stehen muss, was gemerkt wird
 * und was ohne Antwort gilt: betriebsprofil.js.
 */

const { datenbank } = require("./db");

const DOKUMENT = "config/betriebsprofil";
/* Zeitlimit fuer das Lesen. OHNE DAS waere die Rueckfallebene wertlos: Diese
   Funktion sitzt im Analyse-Pfad, und ein haengender Firestore-Aufruf haette
   den Start JEDER Analyse blockiert — statt still auf die Code-Werte
   zurueckzufallen, waere die Anwendung stehengeblieben. Zwei Sekunden sind
   grosszuegig fuer das Lesen EINES kleinen Dokuments und kurz genug, dass
   niemand es merkt. */
const LESE_ZEITLIMIT_MS = 2000;
/* BLEIBT IM CODE — Schutzgrenze wie oben, keine Einstellung.
   Der ERSTE Lesevorgang einer frisch gestarteten Instanz bekommt mehr Zeit:
   Solange die Datenbankverbindung aufgebaut wird, sind 2000 ms zu knapp
   (belegt 01.09.2026, ein Fehlschlag in sieben Tagen, ohne Folge fuer eine
   Analyse — Hergang im CHANGELOG). Im laufenden Betrieb bleibt es bei
   2000 ms; ein zweiter Leseversuch haette stattdessen die Wartezeit im
   Fehlerfall verdoppelt. */
const ERSTES_LESE_ZEITLIMIT_MS = 5000;
let schonGelesen = false;

/** Workshop 01.10.2026: Bei einer Zeitueberschreitung stand bisher nur
   "laenger als 2000 ms" im Protokoll — wie lange der Zugriff WIRKLICH
   brauchte, blieb offen (SECURITY-MODEL, "Ein Ausrutscher der Datenbank
   ist kein Alarm": gemessen am 10.09. auf Googles Seite <= 0,15 s, die Zeit
   ging dazwischen verloren). Kommt die Antwort nach dem Zeitlimit doch
   noch, wird ihre Dauer einmal protokolliert. Nur eine Zahl, nichts sonst
   (Datenschutzerklaerung: "wie lange er dauerte").
   @param {Promise<unknown>} lesen
   @param {() => boolean} istZuSpaet */
function meldeSpaeteAntwort(lesen, istZuSpaet) {
  const leseStart = Date.now();
  lesen.then(
    () => {
      if (istZuSpaet())
        console.log(
          JSON.stringify({ step: "betriebsprofil", status: "spaete-antwort", dauerMs: Date.now() - leseStart })
        );
    },
    () => {}
  );
}

/**
 * Liest das Dokument. Wirft, wenn die Datenbank ablehnt oder das Zeitlimit
 * verstreicht ("Zeitlimit <ms> ms").
 */
async function leseEinstellungsdokument() {
  /* Das Limit wird VOR dem Versuch festgelegt und der Warmlauf sofort
     vermerkt: Ein zweiter Aufrufer, der waehrend dieses Lesevorgangs
     hereinkommt, soll nicht ebenfalls das grosse Limit bekommen. */
  const limit = schonGelesen ? LESE_ZEITLIMIT_MS : ERSTES_LESE_ZEITLIMIT_MS;
  schonGelesen = true;
  let zuSpaet = false;
  /* In einer Promise-Kette: Wirft schon `datenbank()` sofort (Befund R-07),
     lehnt sie ab wie bei jedem anderen Lesefehler. */
  const lesen = Promise.resolve().then(() => datenbank().doc(DOKUMENT).get());
  meldeSpaeteAntwort(lesen, () => zuSpaet);

  /* Der Zeitlimit-Timer wird nach dem Wettlauf AUFGERAEUMT.
     BEFUND (Pruefstand 30.08.2026): Ohne das lief nach jedem erfolgreichen
     Lesevorgang noch zwei Sekunden ein Timer weiter und feuerte anschliessend
     ins Leere. In der Function ist das ein kleines, aber stetiges Leck — bei
     einem Workshop mit tausend Analysen entsprechend viele offene Timer, die
     die Instanz am Herunterfahren hindern. Im Test brach es die Suite ab,
     weil die Ablehnung nach dem Testende ankam. */
  /** @type {NodeJS.Timeout|null} */
  let zeitgeber = null;
  const zeitlimit = new Promise((_, ab) => {
    zeitgeber = setTimeout(() => {
      zuSpaet = true;
      ab(new Error(`Zeitlimit ${limit} ms`));
    }, limit);
    /* unref: Ein wartender Timer darf den Prozess nicht am Ende hindern. */
    if (typeof zeitgeber.unref === "function") zeitgeber.unref();
  });
  try {
    return await Promise.race([lesen, zeitlimit]);
  } finally {
    clearTimeout(zeitgeber);
  }
}

/* Fuer betriebsprofil._cacheLeeren: wie nach einem Instanzstart, der naechste
   Lesevorgang bekommt wieder das grosse Zeitlimit. */
function naechsterLesevorgangIstDerErste() {
  schonGelesen = false;
}

module.exports = { leseEinstellungsdokument, naechsterLesevorgangIstDerErste };
