"use strict";

/**
 * aufraeum-abfragen.js — die Abfragen des Aufraeumdienstes (handle-reap.js) und
 * das Abarbeiten ihrer Funde: beides einzeln abgesichert, mit Zeitgrenze, und die
 * Entscheidung, ab wann Ausfaelle hintereinander ein Alarm sind.
 */

const { letzterLeseversuchGescheitert } = require("./betriebsprofil");
const { mitZeitgrenze } = require("./wachen-hilfen");

/* OPS-2026-08-13-38: Jede Fund-Abfrage einzeln absichern. Vorher lagen die
   fünf `await findX(...)` ausserhalb jeder Fehlerbehandlung — eine einzige
   fehlschlagende Abfrage (fehlender Index, Berechtigungsentzug, Firestore-
   Stoerung) hielt den GANZEN Reaper an, inklusive der beiden Loeschzweige und
   des Erinnerungs-Waechters. Jetzt: schlaegt eine Abfrage fehl, meldet sie das
   laut (severity ERROR → Alarm) und liefert eine leere Liste, damit die
   uebrigen Zweige weiterlaufen.

   AUSNAHME seit 07.09.2026: fehlende Betriebswerte. Das ist kein kaputter
   Index und keine entzogene Berechtigung, sondern meist ein einzelner traeger
   Datenbankzugriff (BELEG 07.09.2026, 17:37 Wien: ein Lauf ohne Werte, der
   naechste gesund, niemand betroffen — und trotzdem zwei Alarme). Ein Lauf
   ist eine Warnung; ob es ein Fehler ist, entscheidet zaehleLaufOhneBetriebswerte
   am Ende ueber die Laeufe in Folge. */
/* Laeufe hintereinander, in denen mindestens eine Abfrage ohne Betriebswerte
   blieb. Lebt in der Instanz; ein Instanzwechsel setzt auf null — dann
   alarmiert ein Dauerzustand spaeter, nicht gar nicht. */
let laeufeOhneBetriebswerte = 0;
/* BLEIBT IM CODE — Schutzgrenze der Alarmierung, keine Betriebseinstellung:
   Sie haengt am Minutentakt des Aufraeumers, nicht an Last oder Modell. Fuenf
   Laeufe sind fuenf Minuten — ein Ausrutscher bleibt still, ein Dauerzustand
   nicht.
   BELEG fuer fuenf statt zwei (10.09.2026, 11:18 und 11:19 Wien): zwei traege
   Lesevorgaenge direkt hintereinander, der Lauf danach gesund, niemand
   betroffen — und trotzdem Alarm. Firestore selbst beantwortete in diesen
   Minuten laut Googles Messwerten jede Anfrage in hoechstens 0,15 s. Fuer
   diesen Alarm sind fuenf Minuten unschaedlich: Er ist die Reserve fuer die
   Zeit, in der niemand analysiert. */
const LAEUFE_BIS_ALARM = 5;
/* S4-K01: Eine haengende Abfrage hielt den ganzen Lauf an, bis Google ihn nach
   120 s ohne Protokollzeile abbrach; nichts wurde mehr geloescht oder gemeldet.
   Gezaehlt wird wie oben. */
let laeufeMitZeitgrenze = 0;
let laeufeMitFehlschlag = 0;
/* BLEIBT IM CODE — Schutzgrenzen: je Abfrage und je Abschnitt. Jeder der zwei
   Loeschzweige hat eine eigene Frist, damit langsame Schritte davor das Loeschen
   nicht verdraengen. Der Rest der 120 s (index.js) gehoert den Wachen am Ende. */
const ABFRAGE_HOECHSTENS_MS = 10 * 1000;
const FRISTEN_MS = { warteschlange: 17 * 1000, zugestellt: 12 * 1000, abgelaufen: 13 * 1000 };

/** @returns {Aufraeumlauf} */
const neuerLauf = () => ({ ende: Date.now() + FRISTEN_MS.warteschlange });
/** Vor der Abfrage und noch einmal nach dem Zaehlen: Auch das Zaehlen darf das
   Loeschen nicht verdraengen.
   @param {Aufraeumlauf} lauf
   @param {"zugestellt"|"abgelaufen"} abschnitt */
function neueFrist(lauf, abschnitt) {
  lauf.ende = Date.now() + FRISTEN_MS[abschnitt];
}
/** Was ein Schritt noch dauern darf; 0 heisst: Zeit des Abschnitts verbraucht.
   @param {Aufraeumlauf} lauf
   @param {number} hoechstens */
const nochMs = (lauf, hoechstens) => Math.max(0, Math.min(hoechstens, lauf.ende - Date.now()));

/** @param {string} name
 * @param {() => Promise<Auftrag[]>} fn
 * @param {Aufraeumlauf} lauf */
async function sicherFinden(name, fn, lauf) {
  try {
    return await mitZeitgrenze(fn(), nochMs(lauf, ABFRAGE_HOECHSTENS_MS));
  } catch (err) {
    if (err && /** @type {Fehler} */ (err).code === "zeitgrenze") {
      lauf.unvollstaendig = true;
      lauf.zeitgrenze = true;
      console.warn(JSON.stringify({ severity: "WARNING", step: "reap", warning: `reap-query-zeitgrenze:${name}` }));
      return [];
    }
    if (err && /** @type {Fehler} */ (err).code === "config_missing") {
      lauf.ohneBetriebswerte = true;
      console.warn(
        JSON.stringify({
          severity: "WARNING",
          step: "reap",
          warning: `reap-query-ohne-betriebswerte:${name}`,
          message: /** @type {Fehler} */ (err).message,
        })
      );
      return []; /* nicht unvollstaendig: Geloescht wird weiter, und der Satz hat seinen eigenen Alarm */
    }
    lauf.unvollstaendig = true;
    console.error(
      JSON.stringify({
        severity: "ERROR",
        step: "reap",
        error: `reap-query-fehlgeschlagen:${name}`,
        message: err && /** @type {Fehler} */ (err).message,
      })
    );
    return [];
  }
}

/* BLEIBT IM CODE — Schutzgrenzen: Haengt ein Schritt, kommt der naechste Auftrag
   dran (ein einzelnes Foto soll die uebrigen nicht aufhalten); haengt auch der,
   endet der Zweig. Der naechste Lauf beginnt dann weiter hinten
   in der Liste. Laenger als die 5 s, die belegtesFreigeben selbst wartet. */
const SCHRITT_HOECHSTENS_MS = 8 * 1000;
const HAENGER_JE_ZWEIG = 2;

/** Geht die Auftraege eines Zweigs der Reihe nach durch und zaehlt, bei welchen
   `schritt` mit `true` endet. Ein Fehler bei einem haelt die uebrigen nicht auf.

   FEHLERZEILEN DES AUFRAEUMDIENSTES OHNE jobId UND OHNE FEHLERTEXT
   (27.09.2026): Die Fristen, nach denen er einen Auftrag anfasst,
   liegen fest (Anlage + Aufbewahrung, Abholung + Zustellfenster). Eine
   jobId hier liesse sich darueber minutengenau der Abschlusszeile der
   Analyse und damit der Kinderschutz-Zeile zuordnen; ein
   Firestore-Fehlertext kann den Dokumentpfad samt jobId enthalten.
   Fehlgeschlagene Schritte wiederholt der naechste Lauf ohnehin. Was liegen
   bleibt, steht in `lauf`: dann kein Lebenszeichen, nach fuenf Laeufen Alarm.
   @param {Aufraeumlauf} lauf
   @param {Auftrag[]} auftraege
   @param {string} warnung
   @param {(job: Auftrag) => Promise<unknown>} schritt */
async function jeAuftrag(lauf, auftraege, warnung, schritt) {
  let erledigt = 0;
  let haenger = 0;
  const ab = auftraege.length ? (laeufeMitZeitgrenze * HAENGER_JE_ZWEIG) % auftraege.length : 0;
  for (const job of [...auftraege.slice(ab), ...auftraege.slice(0, ab)]) {
    const frist = nochMs(lauf, SCHRITT_HOECHSTENS_MS);
    if (frist === 0 || haenger >= HAENGER_JE_ZWEIG) {
      lauf.unvollstaendig = true;
      break;
    }
    try {
      if (await mitZeitgrenze(schritt(job), frist)) erledigt += 1;
    } catch (err) {
      lauf.unvollstaendig = true;
      if (err && /** @type {Fehler} */ (err).code === "zeitgrenze") {
        lauf.zeitgrenze = true;
        haenger += 1;
      } else lauf.schrittGescheitert = true;
      console.log(
        JSON.stringify({
          step: "reap",
          warning: warnung,
          code: (err && /** @type {Fehler} */ (err).code) || null,
          art: (err && /** @type {Fehler} */ (err).name) || null,
        })
      );
    }
  }
  return erledigt;
}

/** BUG-2026-10-03-32: Ist der Einstellungssatz gerade nicht lesbar, liefert
   betriebsprofil.js den zuletzt gueltig gelesenen weiter — die Abfragen
   laufen dann durch und werfen nicht. Fuer die Zaehlung ist so ein
   Lauf trotzdem einer ohne frisch gelesene Betriebswerte: sonst kaeme der
   Alarm fuer den Dauerzustand nie mehr. Eine Warnung je Lauf, mit demselben
   Namensanfang wie die Warnungen der einzelnen Abfragen (die Abfrage im
   RUNBOOK zaehlt sie nach Minuten).
   @param {Aufraeumlauf} lauf */
function warOhneBetriebswerte(lauf) {
  if (lauf.ohneBetriebswerte) return true;
  if (!letzterLeseversuchGescheitert()) return false;
  console.warn(
    JSON.stringify({
      severity: "WARNING",
      step: "reap",
      warning: "reap-query-ohne-betriebswerte:letzter-stand",
    })
  );
  return true;
}

/** Ohne Betriebswerte in LAEUFE_BIS_ALARM Laeufen hintereinander ist es kein
   Ausrutscher mehr — dann alarmieren, jede Minute erneut, bis es wieder geht. Ein
   gesunder Lauf setzt die Zaehlung zurueck (KERN 4: die Pruefung kann sich
   erholen).
   @param {boolean} ohneBetriebswerte */
function zaehleLaufOhneBetriebswerte(ohneBetriebswerte) {
  laeufeOhneBetriebswerte = ohneBetriebswerte ? laeufeOhneBetriebswerte + 1 : 0;
  if (laeufeOhneBetriebswerte < LAEUFE_BIS_ALARM) return;
  console.error(
    JSON.stringify({
      severity: "ERROR",
      step: "reap",
      error: "betriebswerte-wiederholt-nicht-lesbar",
      laeufeInFolge: laeufeOhneBetriebswerte,
      hinweis:
        "Der Aufraeumer kommt seit mehreren Laeufen nicht an die Betriebswerte (config/betriebsprofil). " +
        "Firestore und das Dokument pruefen (RUNBOOK).",
    })
  );
}

/** Dasselbe fuer Abfragen und Schritte, die nicht antworten.
   @param {boolean} zeitgrenze */
function zaehleLaufMitZeitgrenze(zeitgrenze) {
  laeufeMitZeitgrenze = zeitgrenze ? laeufeMitZeitgrenze + 1 : 0;
  if (laeufeMitZeitgrenze < LAEUFE_BIS_ALARM) return;
  console.error(
    JSON.stringify({
      severity: "ERROR",
      step: "reap",
      error: "abfragen-wiederholt-ohne-antwort",
      laeufeInFolge: laeufeMitZeitgrenze,
      hinweis:
        "Datenbank oder Bildspeicher antworten dem Aufraeumer seit mehreren Laeufen nicht; womoeglich wird nicht geloescht (RUNBOOK).",
    })
  );
}

/** Dasselbe fuer Schritte, die mit einem Fehler enden (etwa ein entzogenes Recht).
   @param {boolean} gescheitert */
function zaehleLaufMitFehlschlag(gescheitert) {
  laeufeMitFehlschlag = gescheitert ? laeufeMitFehlschlag + 1 : 0;
  if (laeufeMitFehlschlag < LAEUFE_BIS_ALARM) return;
  console.error(
    JSON.stringify({
      severity: "ERROR",
      step: "reap",
      error: "aufraeumen-wiederholt-gescheitert",
      laeufeInFolge: laeufeMitFehlschlag,
      hinweis: "Mindestens ein Auftrag laesst sich seit mehreren Laeufen nicht abraeumen (RUNBOOK).",
    })
  );
}

/** Nach den Zweigen: alle Zaehlungen fortschreiben.
 * @param {Aufraeumlauf} lauf */
function werteLaufAus(lauf) {
  zaehleLaufOhneBetriebswerte(warOhneBetriebswerte(lauf));
  zaehleLaufMitZeitgrenze(lauf.zeitgrenze === true);
  zaehleLaufMitFehlschlag(lauf.schrittGescheitert === true);
}

module.exports = { neuerLauf, neueFrist, sicherFinden, jeAuftrag, werteLaufAus, LAEUFE_BIS_ALARM };
