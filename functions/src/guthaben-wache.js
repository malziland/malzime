"use strict";

/**
 * guthaben-wache.js — Push, wenn Mistral wegen der Abrechnung ablehnt.
 *
 * WARUM (Auftrag vom 19.12.2026): Ab 04.01.2027 rechnet Mistral nur noch ueber
 * Vorauszahlung ab. Ist das Guthaben leer, antwortet jede Anfrage mit HTTP
 * 402, und keine Analyse geht mehr durch, bis jemand auflaedt. Der Alarm
 * "Analyse gescheitert" kommt dann zwar, nennt aber die Ursache nicht.
 *
 * WAS ALS ABLEHNUNG GILT: jeder Status 402, dazu 403 mit einem Code ab 2300
 * (Konto inaktiv oder wegen der Abrechnung angehalten). Die Codes stehen in
 * Mistrals Error glossary (docs.mistral.ai, gelesen 19.12.2026), die
 * wichtigsten unten in URSACHEN. Ein unbekannter Code meldet ebenfalls.
 *
 * ZWEI HAELFTEN: Der Arbeiter vermerkt die Ablehnung (Zeitpunkt, Code) in
 * `stats/guthaben-wache`; der Aufraeumdienst liest sie jede Minute und schickt
 * die Nachricht. Der Arbeiter braucht so keinen Zugang zu ntfy. Kein Inhalt,
 * keine Kennung.
 *
 * WIE OFT: sofort bei der ersten Ablehnung; erneut erst bei einer Ablehnung,
 * die mindestens 60 Minuten nach der letzten Nachricht kam. Nach dem Aufladen
 * gibt es keine neue Ablehnung, also auch keine Nachricht mehr.
 *
 * ZUSTELLUNG, wie bei der Werbe-Wache: Vor dem Versand wird die Nachricht fuer
 * fuenf Minuten reserviert, als gemeldet gilt sie erst nach bestaetigtem
 * Versand. Laesst sich die Reservierung nicht schreiben, geht nichts hinaus
 * und der Lauf zaehlt als ohne Messung — sonst kaeme bei gestoerter Datenbank
 * jede Minute dieselbe Nachricht (Abnahme 19.12.2026).
 */

const { randomUUID } = require("crypto");
const { datenbank } = require("./db");
const { mitZeitgrenze, wienerZeit } = require("./wachen-hilfen");

const DOKUMENT = "stats/guthaben-wache";

/* BLEIBT IM CODE — Schwelle der Alarmierung, keine Betriebseinstellung (wie
   RUHE_MS der Wartezeit-Wache): so lange nach einer Nachricht zaehlt eine
   weitere Ablehnung als derselbe Ausfall. Genau 60 Minuten meldet wieder. */
const RUHE_MS = 60 * 60 * 1000;
/* BLEIBT IM CODE — so lange haelt eine Reservierung, wie bei der Werbe-Wache. */
const RESERVIERUNG_MS = 5 * 60 * 1000;
/* BLEIBT IM CODE — Hoechstalter der letzten Ablehnung (P5-K12), genau 24 Stunden
   meldet noch: Kam der Push so lange nicht hinaus und lehnt Mistral nicht mehr
   ab, ist laengst aufgeladen, und "keine Analyse geht durch" waere falsch. */
const VERALTET_MS = 24 * 60 * 60 * 1000;
/* BLEIBT IM CODE — wie bei den anderen Wachen: so viele Laeufe ohne Messung
   hintereinander, dann eine Fehlerzeile. */
const FEHLER_BIS_ALARM = 5;

/** @type {Record<string, string>} */
const URSACHEN = {
  2300: "Die Ausgabengrenze bei Mistral ist erreicht.",
  2302: "Eine Zahlung an Mistral ist gescheitert.",
  2303: "Die enthaltene Nutzung bei Mistral ist aufgebraucht.",
  2305: "Das Konto bei Mistral ist inaktiv.",
  2306: "Der Zugang bei Mistral ist nicht freigeschaltet oder ohne Tarif.",
  2307: "Mistral hat das Konto wegen der Abrechnung angehalten.",
  2308: "Das Guthaben bei Mistral ist leer.",
  2309: "Eine Ausgabengrenze bei Mistral ist erreicht.",
  2310: "Eine Ausgabengrenze bei Mistral ist erreicht.",
  2311: "Eine Ausgabengrenze bei Mistral ist erreicht.",
  2312: "Eine Ausgabengrenze bei Mistral ist erreicht.",
  2313: "Eine Ausgabengrenze bei Mistral ist erreicht.",
  2314: "Der Tarif bei Mistral enthaelt keine Schnittstellen-Nutzung.",
};

let fehlerInFolge = 0;

/** Lehnt Mistral wegen der Abrechnung ab? Status und Code entscheiden, nie der Text.
 * @param {Fehler|null|undefined} err */
const istAbrechnungsfehler = (err) =>
  Boolean(err && (err.status === 402 || (err.status === 403 && /^23\d\d$/.test(err.abrechnungsCode || ""))));

/**
 * Vermerkt eine Ablehnung wegen der Abrechnung (Zeitpunkt und der vierstellige
 * Code aus mistral-http.js, nie der Text der Antwort). Jeder andere Fehler ist
 * hier egal. Wirft nie; die Analyse laeuft danach weiter wie bisher.
 * @param {unknown} err
 * @param {number} [jetzt]
 */
async function vermerkeAblehnung(err, jetzt = Date.now()) {
  if (!istAbrechnungsfehler(/** @type {Fehler} */ (err))) return false;
  try {
    await mitZeitgrenze(
      datenbank()
        .doc(DOKUMENT)
        .set({ letzteAblehnung: jetzt, code: /** @type {Fehler} */ (err).abrechnungsCode || null }, { merge: true })
    );
    return true;
  } catch (e) {
    console.error(
      JSON.stringify({
        severity: "ERROR",
        step: "guthaben-wache",
        error: "guthaben-wache-nicht-vermerkt",
        code: (e && /** @type {Fehler} */ (e).code) || null,
      })
    );
    return false;
  }
}

/** Ist diese Ablehnung eine Nachricht wert? (reine Rechnung)
 * @param {unknown} letzteAblehnung
 * @param {unknown} letzteMeldung
 * @param {number} [jetzt] */
function meldepflichtig(letzteAblehnung, letzteMeldung, jetzt = /** @type {number} */ (letzteAblehnung)) {
  if (typeof letzteAblehnung !== "number" || jetzt - letzteAblehnung > VERALTET_MS) return false;
  return typeof letzteMeldung !== "number" || letzteAblehnung - letzteMeldung >= RUHE_MS;
}

/** Text der Nachricht (reine Rechnung).
 * @param {unknown} code
 * @param {number|null} [letzteAblehnung] */
function baueMeldung(code, letzteAblehnung = null) {
  const ursache =
    URSACHEN[/** @type {string} */ (code)] || `Mistral lehnt wegen der Abrechnung ab (Code ${code || "unbekannt"}).`;
  const zuletzt = letzteAblehnung === null ? "" : `Letzte Ablehnung: ${wienerZeit(letzteAblehnung)} (Wiener Zeit). `;
  return (
    `malziME: ${ursache} Es geht keine Analyse mehr durch. ${zuletzt}` +
    "Beheben: admin.mistral.ai, Bereich Billing. Danach laeuft es von selbst weiter."
  );
}

/** Reserviert die Nachricht, falls eine faellig ist — in einer Transaktion,
   damit zwei Laeufe nicht zugleich senden. Rueckgabe: { status, code, abgelehntUm }.
   @param {Verweis} ref
   @param {number} jetzt
   @returns {Promise<{ status: string, code?: unknown, abgelehntUm?: number }>} */
function reservieren(ref, jetzt) {
  /* Zufallszahl je Aufruf: Geht nur die Bestaetigung der Datenbank verloren,
     trifft die Wiederholung auf die EIGENE Reservierung (Bauart von P2-K02). */
  const lauf = randomUUID();
  /** @type {{ status: string, code: unknown, abgelehntUm: number }|null} */
  let reserviert = null;
  return datenbank().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const daten = (snap.exists && snap.data()) || {};
    if (reserviert && daten.lauf === lauf) return reserviert;
    const { letzteAblehnung, letzteMeldung, reserviertBis, code = null } = daten;
    if (!meldepflichtig(letzteAblehnung, letzteMeldung, jetzt)) return { status: "im-rahmen" };
    if (typeof reserviertBis === "number" && jetzt < reserviertBis) return { status: "reserviert" };
    tx.set(ref, { reserviertBis: jetzt + RESERVIERUNG_MS, lauf }, { merge: true });
    reserviert = { status: "faellig", code, abgelehntUm: letzteAblehnung };
    return reserviert;
  });
}

/** Zugestellt heisst: der Versandweg meldet Erfolg (sendeNtfy: true).
 * @param {Melder|null} melder
 * @param {string} text */
async function zugestellt(melder, text) {
  if (!melder) return false;
  try {
    return (await melder(text)) === true;
  } catch {
    return false; /* auch ein Versandweg, der sofort wirft */
  }
}

/** Ein Lauf ohne Messung: Warnung, ab dem FEHLER_BIS_ALARM-ten in Folge ERROR.
 * @param {unknown} err */
function nichtMessbar(err) {
  fehlerInFolge += 1;
  const ernst = fehlerInFolge >= FEHLER_BIS_ALARM;
  (ernst ? console.error : console.warn)(
    JSON.stringify({
      severity: ernst ? "ERROR" : "WARNING",
      step: "guthaben-wache",
      warning: "guthaben-wache-nicht-messbar",
      laeufeInFolge: fehlerInFolge,
      code: (err && /** @type {Fehler} */ (err).code) || null,
    })
  );
  return { status: "nicht-messbar" };
}

/**
 * Ein Durchgang der Wache. Wirft nie.
 * @param {{ melder?: Melder|null, jetzt?: number }} [optionen]
 * @returns {Promise<{status: string}>}
 */
async function pruefeGuthaben({ melder = null, jetzt = Date.now() } = {}) {
  try {
    const ref = datenbank().doc(DOKUMENT);
    /* Erst nur lesen: Im Normalfall ist nichts zu melden, und der
       Aufraeumdienst oeffnet nicht jede Minute eine Transaktion. */
    const snap = await mitZeitgrenze(ref.get());
    const { letzteAblehnung, letzteMeldung } = (snap.exists && snap.data()) || {};
    const {
      status: lage,
      code,
      abgelehntUm,
    } = meldepflichtig(letzteAblehnung, letzteMeldung, jetzt)
      ? await mitZeitgrenze(reservieren(ref, jetzt))
      : { status: "im-rahmen" };
    /* "reserviert" ist kein Erfolg: Scheitert nur die Marke nach dem Versand,
       soll die Zaehlung ueber die Wartezeit hinweg bis zur Fehlerzeile kommen. */
    if (lage === "im-rahmen") fehlerInFolge = 0;
    if (lage !== "faellig") return { status: lage };
    const angekommen = await zugestellt(melder, baueMeldung(code, abgelehntUm));
    const status = angekommen ? "gemeldet" : "nicht-zugestellt";
    console.warn(JSON.stringify({ severity: "WARNING", step: "guthaben-wache", status, code }));
    if (angekommen) await mitZeitgrenze(ref.set({ letzteMeldung: jetzt }, { merge: true }));
    fehlerInFolge = 0;
    return { status };
  } catch (err) {
    return nichtMessbar(err);
  }
}

/** Nur fuer Tests. */
function _zuruecksetzen() {
  fehlerInFolge = 0;
}

module.exports = { vermerkeAblehnung, pruefeGuthaben, meldepflichtig, baueMeldung, _zuruecksetzen, DOKUMENT, RUHE_MS };
