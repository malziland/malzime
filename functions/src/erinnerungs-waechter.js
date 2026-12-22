"use strict";

/**
 * erinnerungs-waechter.js — Waechter ueber Laeufe und Zustaende, deren Ausfall
 * sonst niemand meldet. Der Aufraeumdienst (handle-reap.js) ruft ihn in jedem
 * seiner Laeufe, weil er jede Minute laeuft und in der Alarmrichtlinie steht.
 *
 *   config/erinnerung    Lebenszeichen der Erinnerung (OPS-2026-08-12-11): Sie
 *                        schweigt in jedem Fehlerfall. Dazu ihr nicht
 *                        zugestellter Push (P5-K04) — ihr eigener Dienst steht
 *                        in keiner Alarmrichtlinie.
 *   stats/tages-wache    Lebenszeichen der taeglichen Wache `laufzeitWache`
 *                        (P5-K03): Ein geloeschter oder angehaltener Zeitplan
 *                        fiel vorher niemandem auf.
 *   config/maintenance   Vergessener Wartungsmodus (P5-K06).
 *
 * WIE OFT: je Stoerung eine Fehlerzeile, solange sie anhaelt nach 24 Stunden
 * die naechste (P5-K01; vorher jede Minute, echte Serverfehler gingen darin
 * unter). Wann zuletzt gemeldet wurde, steht in `stats/waechter`.
 */

const { datenbank } = require("./db");
const { mitZeitgrenze } = require("./wachen-hilfen");

const TAGESWACHE_DOC = "stats/tages-wache";
const MARKEN_DOC = "stats/waechter";
/* BLEIBT IM CODE — Umrechnung, kein Betriebswert. */
const STUNDE_MS = 60 * 60 * 1000;
const TAG_MS = 24 * STUNDE_MS;
/* Die Erinnerung prueft taeglich: Neun Tage ohne Erfolg heissen, dass neun
   Laeufe hintereinander ausfielen oder scheiterten. */
const LEBENSZEICHEN_MAX_ALTER_MS = 9 * TAG_MS;
/* BLEIBT IM CODE — Schwelle der Alarmierung: Zwei Tage und eine Stunde, ein
   einzelner ausgefallener Morgen loest nichts aus. */
const TAGESWACHE_MAX_ALTER_MS = 2 * TAG_MS + STUNDE_MS;
/* BLEIBT IM CODE — Schwelle der Alarmierung, AUSSCHLIESSLICH: 60 Minuten nein,
   61 ja. Eine Auslieferung braucht wenige Minuten. */
const WARTUNG_MAX_MS = STUNDE_MS;
/* OPS-2026-08-13-44: Bezugsdatum gegen die unbefristete Gnadenfrist. Vorher
   kehrte der Wächter bei fehlendem Lebenszeichen einfach zurück — läuft die
   Erinnerung NIE an (Zeitplan gelöscht, Function nicht deployt, Dauerfehler),
   schwieg er für immer statt nach neun Tagen zu warnen. Ab diesem Datum + neun
   Tagen ist ein fehlendes Lebenszeichen selbst ein ERROR. */
const ERINNERUNG_AUSGELIEFERT_MS = Date.parse("2026-08-12T00:00:00Z");

/** @param {unknown} wert */
const zahl = (wert) => (typeof wert === "number" && Number.isFinite(wert) ? wert : 0);
/** @param {number} ms */
const alsZeit = (ms) => new Date(ms).toISOString();

/* Jede Pruefung bekommt die Daten des Dokuments (oder null) und gibt die
   faelligen Meldungen zurueck: { seit, error, hinweis, … }. `seit` ist der
   Beginn der Stoerung — eine neue Stoerung meldet auch innerhalb von 24 h. */

/** @param {Waechterdaten} daten
 * @param {number} jetzt
 * @returns {Stoerung[]} */
function pruefeErinnerung(daten, jetzt) {
  /** @type {Stoerung[]} */
  const meldungen = [];
  /* OPS-2026-08-13-44: auf letzterErfolg schauen, nicht letzterLauf — sonst
     hält eine Erinnerung, die NUR läuft aber scheitert (Seite nicht lesbar,
     Datum unlesbar), den Wächter über letzterLauf grün. Rückfall auf
     letzterLauf für Dokumente aus der Zeit vor diesem Feld. */
  const letzterErfolg = daten ? Number(daten.letzterErfolg || daten.letzterLauf) : 0;
  if (!letzterErfolg) {
    /* Noch nie gelaufen: Kurz nach der Auslieferung ist das normal, danach ist
       das Ausbleiben selbst der Befund. */
    if (jetzt - ERINNERUNG_AUSGELIEFERT_MS > LEBENSZEICHEN_MAX_ALTER_MS) {
      meldungen.push({
        seit: ERINNERUNG_AUSGELIEFERT_MS,
        error: "erinnerung-nie-gelaufen",
        ausgeliefert: alsZeit(ERINNERUNG_AUSGELIEFERT_MS),
        hinweis:
          "Die Erinnerung hat seit ihrer Auslieferung KEIN einziges Lebenszeichen geschrieben — " +
          "sie ist vermutlich nie angelaufen (Zeitplan/Function pruefen, RUNBOOK).",
      });
    }
  } else if (jetzt - letzterErfolg > LEBENSZEICHEN_MAX_ALTER_MS) {
    meldungen.push({
      seit: letzterErfolg,
      error: "erinnerung-lebenszeichen-veraltet",
      letzterLauf: alsZeit(letzterErfolg),
      alterTage: Math.floor((jetzt - letzterErfolg) / TAG_MS),
      hinweis:
        "Die Erinnerung konnte seit ueber neun Tagen nicht alle Fristen pruefen: Sie lief nicht, oder eine " +
        "der zwei Seiten auf malzi.me war nicht lesbar. Seite, Zeitplan und Function pruefen (RUNBOOK).",
    });
  }
  const gescheitert = zahl(daten && daten.pushGescheitert);
  if (gescheitert) {
    meldungen.push({
      seit: gescheitert,
      error: "erinnerung-push-nicht-zugestellt",
      hinweis:
        "Eine Frist ist faellig, aber der Push der Erinnerung ging nicht hinaus. Sie versucht es am naechsten " +
        "Morgen erneut. ntfy pruefen; welche Frist, steht im Protokoll des Dienstes erinnerung (RUNBOOK).",
    });
  }
  return meldungen;
}

/** @param {Waechterdaten} daten
 * @param {number} jetzt
 * @param {Verweis} ref
 * @returns {Promise<Stoerung[]>} */
async function pruefeTageswache(daten, jetzt, ref) {
  const stand = zahl(daten && daten.letzterLauf) || zahl(daten && daten.beobachtetSeit);
  if (!stand) {
    /* Noch kein Lebenszeichen: Die Frist beginnt mit dem ersten Blick. So
       alarmiert die Zeit zwischen Auslieferung und dem ersten Morgen nicht,
       ein nie angelaufener Zeitplan aber schon. */
    await mitZeitgrenze(ref.set({ beobachtetSeit: jetzt }, { merge: true }));
    return [];
  }
  if (jetzt - stand <= TAGESWACHE_MAX_ALTER_MS) return [];
  return [
    {
      seit: stand,
      error: "tageswache-lebenszeichen-veraltet",
      letzterLauf: /** @type {Felder} */ (daten).letzterLauf ? alsZeit(stand) : null,
      alterTage: Math.floor((jetzt - stand) / TAG_MS),
      hinweis:
        "Die taegliche Wache (laufzeitWache, 7:20 Uhr) ist seit ueber zwei Tagen nicht zu Ende gelaufen. " +
        "Laufzeit, Einstellungssatz und Warteschlange prueft gerade niemand. Zeitplan und Function pruefen (RUNBOOK).",
    },
  ];
}

/** @param {Waechterdaten} daten
 * @param {number} jetzt
 * @returns {Stoerung[]} */
function pruefeWartungsmodus(daten, jetzt) {
  if (!daten || !daten.enabled) return [];
  /* Ohne Zeitpunkt (von Hand in der Konsole gesetzt) ist die Dauer unbekannt —
     dann lieber melden als schweigen. */
  const seit = zahl(daten.updatedAt);
  if (seit && jetzt - seit <= WARTUNG_MAX_MS) return [];
  return [
    {
      seit,
      error: "wartungsmodus-laenger-an",
      minuten: seit ? Math.floor((jetzt - seit) / 60000) : null,
      hinweis:
        "Der Wartungsmodus ist seit ueber 60 Minuten an — auf malzi.me laeuft keine Analyse. " +
        "Ausschalten: sh scripts/wartungsmodus.sh aus (RUNBOOK).",
    },
  ];
}

/** @type {Beobachtung[]} */
const BEOBACHTET = [
  { pfad: "config/erinnerung", was: "das Lebenszeichen der Erinnerung", pruefe: pruefeErinnerung },
  { pfad: TAGESWACHE_DOC, was: "das Lebenszeichen der taeglichen Wache", pruefe: pruefeTageswache },
  { pfad: "config/maintenance", was: "den Zustand des Wartungsmodus", pruefe: pruefeWartungsmodus },
];

/* Zuletzt gemeldet, je Meldung — Rueckfall, falls `stats/waechter` klemmt. */
/** @type {Map<string, number>} */
const zuletztGemeldet = new Map();

/** @param {Stoerung} stoerung
 * @param {number} jetzt */
async function meldeHoechstensTaeglich({ seit, ...meldung }, jetzt) {
  const ref = datenbank().doc(MARKEN_DOC);
  let marke = 0;
  try {
    const snap = /** @type {Stand<Felder>} */ (await mitZeitgrenze(ref.get()));
    marke = zahl(snap.exists && snap.data()[meldung.error]);
  } catch (_) {
    /* Nicht lesbar: Es gilt, was diese Instanz weiss. */
  }
  const letzte = Math.max(marke, zuletztGemeldet.get(meldung.error) || 0);
  if (letzte >= seit && letzte <= jetzt && jetzt - letzte < TAG_MS) return;
  console.error(JSON.stringify({ severity: "ERROR", step: "reap", ...meldung }));
  zuletztGemeldet.set(meldung.error, jetzt);
  try {
    await mitZeitgrenze(ref.set({ [meldung.error]: jetzt }, { merge: true }));
  } catch (_) {
    /* Dann meldet eine andere Instanz dieselbe Stoerung ein zweites Mal. */
  }
}

/* Laeufe hintereinander, in denen ein Dokument nicht LESBAR war
   (OPS-2026-10-03-25) — gezaehlt je Instanz mit der Schwelle des
   Aufraeumdienstes (er reicht sie herein). Ein einzelner Lauf ist eine
   Warnung; bleibt es dabei, ist der Waechter blind: ein Fehler je Lauf. */
/** @type {Map<string, number>} */
const laeufeUnlesbar = new Map();

/** @param {Beobachtung} b
 * @param {number} laeufeBisAlarm */
async function beobachte({ pfad, was, pruefe }, laeufeBisAlarm) {
  const jetzt = Date.now();
  try {
    const ref = datenbank().doc(pfad);
    const snap = await mitZeitgrenze(ref.get());
    const meldungen = await pruefe((snap.exists && snap.data()) || null, jetzt, ref);
    laeufeUnlesbar.delete(pfad);
    for (const meldung of meldungen) await meldeHoechstensTaeglich(meldung, jetzt);
  } catch (err) {
    const laeufe = (laeufeUnlesbar.get(pfad) || 0) + 1;
    laeufeUnlesbar.set(pfad, laeufe);
    console.warn(
      JSON.stringify({
        severity: "WARNING",
        step: "reap",
        warning: "lebenszeichen-nicht-lesbar",
        dokument: pfad,
        error: /** @type {Fehler} */ (err).message,
      })
    );
    if (laeufe >= laeufeBisAlarm) {
      console.error(
        JSON.stringify({
          severity: "ERROR",
          step: "reap",
          error: "lebenszeichen-wiederholt-nicht-lesbar",
          dokument: pfad,
          laeufeInFolge: laeufe,
          hinweis:
            `Der Aufraeumer kann ${was} (${pfad}) seit mehreren Laeufen nicht lesen oder schreiben — ` +
            "eine Stoerung dort bliebe unbemerkt. Firestore und Rechte pruefen (RUNBOOK).",
        })
      );
    }
  }
}

/** Ein Durchgang ueber ALLE beobachteten Dokumente (der Name stammt aus der
 *  Zeit, als es nur die Erinnerung war). Wirft nie.
 * @param {number} laeufeBisAlarm */
async function pruefeErinnerungsLebenszeichen(laeufeBisAlarm) {
  await Promise.all(BEOBACHTET.map((b) => beobachte(b, laeufeBisAlarm)));
}

/** Lebenszeichen der taeglichen Wache, nach ihrem letzten Schritt. Wirft nie:
 *  Fehlt es, meldet der Waechter das zwei Tage spaeter. */
async function schreibeTageswacheLebenszeichen() {
  try {
    await mitZeitgrenze(datenbank().doc(TAGESWACHE_DOC).set({ letzterLauf: Date.now() }, { merge: true }));
  } catch (err) {
    console.warn(
      JSON.stringify({
        severity: "WARNING",
        warning: "tageswache-lebenszeichen-fehlgeschlagen",
        error: /** @type {Fehler} */ (err).message,
      })
    );
  }
}

module.exports = { pruefeErinnerungsLebenszeichen, schreibeTageswacheLebenszeichen };
