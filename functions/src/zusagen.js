"use strict";

/**
 * zusagen.js — gemeinsame Logik für datierte oeffentliche Zusagen.
 *
 * Die Datenschutzerklaerung nennt ein Pruefdatum fuer die EU-/Zero-Data-
 * Retention-Zusage und verspricht oeffentlich eine Nachpruefung „spaetestens
 * halbjaehrlich". Zwei Stellen wachen darueber — und beide benutzen bewusst
 * DIESE Datei, damit die Frist nur an einer Stelle definiert ist:
 *
 *  1. `scripts/pruefe-zusagen-frist.mjs` (CI-Job `datumspruefungen`) — harte
 *     Bremse: die CI wird rot, sobald das Datum im Quelltext der Seite zu
 *     alt ist (bis 17.10.2026 ein Test der Server-Suite).
 *  2. `handle-erinnerung.js` — freundliche Vorwarnung: eine Woche vorher
 *     kommt ein ntfy-Push mit der Handlungsanleitung.
 *
 * Die Seite selbst ist die einzige Quelle des Datums (das ist es, was die
 * Oeffentlichkeit liest) — es wird nirgends zusaetzlich gespeichert.
 *
 * Seit 07.10.2026 (DOC-2026-10-03-51) gilt dieselbe Frist fuer die Erklaerung
 * zur Barrierefreiheit: Sie verspricht die ganze Pruefung samt Handpruefung
 * „mindestens halbjaehrlich" und nennt ihr Pruefdatum selbst. Dafuer gibt es
 * NUR die Erinnerung, bewusst keine harte Bremse in der CI: Die Handpruefung
 * braucht eine gemeinsame Sitzung am Geraet; eine rote Pipeline wuerde an dem
 * Tag auch eine dringende Fehlerbehebung aufhalten. Die Erinnerung kommt
 * deshalb frueher (drei Wochen vorher) und wiederholt sich jeden Montag.
 */

/* Oeffentliches Versprechen: „spaetestens halbjaehrlich". */
const FRIST_TAGE = 183;

/* Wie lange vorher der Push kommt. */
const VORWARNUNG_TAGE = 7;

/* BLEIBT IM CODE — keine Stellschraube des Betriebs, sondern die Vorwarnzeit
   einer oeffentlichen Zusage: Die Handpruefung der Barrierefreiheit braucht
   einen Termin, deshalb drei Wochen statt einer. */
const VORWARNUNG_HANDPRUEFUNG_TAGE = 21;

/** @type {Record<string, number>} */
const MONATE = {
  Januar: 0,
  Februar: 1,
  März: 2,
  April: 3,
  Mai: 4,
  Juni: 5,
  Juli: 6,
  August: 7,
  September: 8,
  Oktober: 9,
  November: 10,
  Dezember: 11,
};

/* „11.&nbsp;August&nbsp;2026" oder „11. August 2026" nach „zuletzt am". */
const PRUEFDATUM_MUSTER = /zuletzt am (\d{1,2})\.(?:&nbsp;|\s)([A-Za-zÄÖÜäöü]+)(?:&nbsp;|\s)(\d{4})/;

/* „zuletzt gepr&uuml;ft am 23.&nbsp;August&nbsp;2026" in der Erklaerung zur
   Barrierefreiheit (dieselbe Wendung verlangt e2e/barrierefreiheit-protokoll). */
const BARRIEREFREIHEIT_MUSTER =
  /zuletzt gepr(?:&uuml;|ü)ft am (\d{1,2})\.(?:&nbsp;|\s)([A-Za-zÄÖÜäöü]+)(?:&nbsp;|\s)(\d{4})/;

/**
 * Liest das ZDR-Pruefdatum aus dem HTML der Datenschutzerklaerung.
 * Gibt `null` zurueck, wenn es fehlt oder die Formulierung geaendert wurde —
 * beide Waechter behandeln das als Fehlerfall, nicht als „alles in Ordnung".
 * @param {string} html
 */
function leseZdrPruefdatum(html) {
  return leseDatum(html, PRUEFDATUM_MUSTER);
}

/** Liest das Pruefdatum aus dem HTML der Erklaerung zur Barrierefreiheit.
 * @param {string} html */
function leseBarrierefreiheitsPruefdatum(html) {
  return leseDatum(html, BARRIEREFREIHEIT_MUSTER);
}

/** @param {string} html
 * @param {RegExp} muster */
function leseDatum(html, muster) {
  const treffer = String(html || "").match(muster);
  if (!treffer) return null;
  const [, tag, monat, jahr] = treffer;
  const monatIndex = MONATE[monat];
  if (monatIndex === undefined) return null;
  const datum = new Date(Number(jahr), monatIndex, Number(tag));
  return Number.isNaN(datum.getTime()) ? null : datum;
}

/**
 * Bewertet ein Pruefdatum gegen die Frist.
 * `jetzt` ist injizierbar, damit Tests nicht von der echten Uhr abhaengen.
 * @param {Date} datum
 * @param {number} [jetzt]
 * @param {number} [vorwarnungTage]
 */
function bewerteFrist(datum, jetzt = Date.now(), vorwarnungTage = VORWARNUNG_TAGE) {
  const tageAlt = Math.floor((jetzt - datum.getTime()) / 86400000);
  const tageBisFrist = FRIST_TAGE - tageAlt;
  return {
    tageAlt,
    tageBisFrist,
    /* faellig = Vorwarnzeit erreicht ODER schon ueberschritten */
    faellig: tageBisFrist <= vorwarnungTage,
    ueberfaellig: tageBisFrist < 0,
  };
}

/** Formatiert ein Datum als „11. August 2026" fuer Meldungstexte.
 * @param {Date} datum */
function formatiereDatum(datum) {
  const monat = Object.keys(MONATE).find((m) => MONATE[m] === datum.getMonth());
  return `${datum.getDate()}. ${monat} ${datum.getFullYear()}`;
}

module.exports = {
  FRIST_TAGE,
  VORWARNUNG_TAGE,
  VORWARNUNG_HANDPRUEFUNG_TAGE,
  leseZdrPruefdatum,
  leseBarrierefreiheitsPruefdatum,
  bewerteFrist,
  formatiereDatum,
};
