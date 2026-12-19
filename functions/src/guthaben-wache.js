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
 * gibt es keine neue Ablehnung, also auch keine Nachricht mehr. Geht der Push
 * nicht hinaus, bleibt die Marke stehen, und der naechste Lauf versucht es
 * wieder: lieber doppelt als keine.
 */

const { datenbank } = require("./db");

const DOKUMENT = "stats/guthaben-wache";

/* BLEIBT IM CODE — Schwelle der Alarmierung, keine Betriebseinstellung (wie
   RUHE_MS der Wartezeit-Wache): so lange nach einer Nachricht zaehlt eine
   weitere Ablehnung als derselbe Ausfall. Genau 60 Minuten meldet wieder. */
const RUHE_MS = 60 * 60 * 1000;
/* BLEIBT IM CODE — Schutzgrenze: Haengt die Datenbank, wartet weder das Kind
   noch das Loeschen laenger auf diese Wache. */
const WARTEN_MS = 5000;
/* BLEIBT IM CODE — wie bei den anderen Wachen: so viele Laeufe ohne Messung
   hintereinander, dann eine Fehlerzeile. */
const FEHLER_BIS_ALARM = 5;

const URSACHEN = {
  2300: "Die Ausgabengrenze bei Mistral ist erreicht.",
  2302: "Eine Zahlung an Mistral ist gescheitert.",
  2303: "Die enthaltene Nutzung bei Mistral ist aufgebraucht.",
  2305: "Das Konto bei Mistral ist inaktiv.",
  2306: "Das Konto bei Mistral hat keinen gueltigen Tarif.",
  2307: "Mistral hat das Konto wegen der Abrechnung angehalten.",
  2308: "Das Guthaben bei Mistral ist leer.",
  2309: "Eine Ausgabengrenze bei Mistral ist erreicht.",
  2310: "Eine Ausgabengrenze bei Mistral ist erreicht.",
  2311: "Eine Ausgabengrenze bei Mistral ist erreicht.",
  2312: "Eine Ausgabengrenze bei Mistral ist erreicht.",
  2313: "Eine Ausgabengrenze bei Mistral ist erreicht.",
};

let fehlerInFolge = 0;

function mitZeitgrenze(versprechen) {
  let uhr;
  const grenze = new Promise((_, ablehnen) => {
    uhr = setTimeout(() => ablehnen(Object.assign(new Error("Zeitgrenze"), { code: "zeitgrenze" })), WARTEN_MS);
  });
  return Promise.race([versprechen, grenze]).finally(() => clearTimeout(uhr));
}

/** Lehnt Mistral wegen der Abrechnung ab? Status und Code entscheiden, nie der Text. */
const istAbrechnungsfehler = (err) =>
  Boolean(err && (err.status === 402 || (err.status === 403 && /^23\d\d$/.test(err.abrechnungsCode || ""))));

/**
 * Vermerkt eine Ablehnung wegen der Abrechnung (Zeitpunkt und der vierstellige
 * Code aus mistral-http.js, nie der Text der Antwort). Jeder andere Fehler ist
 * hier egal. Wirft nie; die Analyse laeuft danach weiter wie bisher.
 */
async function vermerkeAblehnung(err, jetzt = Date.now()) {
  if (!istAbrechnungsfehler(err)) return false;
  try {
    await mitZeitgrenze(
      datenbank()
        .doc(DOKUMENT)
        .set({ letzteAblehnung: jetzt, code: err.abrechnungsCode || null }, { merge: true })
    );
    return true;
  } catch (e) {
    console.error(
      JSON.stringify({
        severity: "ERROR",
        step: "guthaben-wache",
        error: "guthaben-wache-nicht-vermerkt",
        code: (e && e.code) || null,
      })
    );
    return false;
  }
}

/** Ist diese Ablehnung eine Nachricht wert? (reine Rechnung) */
function meldepflichtig(letzteAblehnung, letzteMeldung) {
  if (typeof letzteAblehnung !== "number") return false;
  return typeof letzteMeldung !== "number" || letzteAblehnung - letzteMeldung >= RUHE_MS;
}

/** Text der Nachricht (reine Rechnung). */
function baueMeldung(code) {
  const ursache = URSACHEN[code] || `Mistral lehnt wegen der Abrechnung ab (Code ${code || "unbekannt"}).`;
  return (
    `malziME: ${ursache} Es geht keine Analyse mehr durch. ` +
    "Beheben: admin.mistral.ai, Bereich Billing. Danach laeuft es von selbst weiter."
  );
}

/**
 * Ein Durchgang der Wache. Wirft nie.
 * @param {{melder?: (text: string) => Promise<unknown>, jetzt?: number}} [opts]
 * @returns {Promise<{status: string}>}
 */
async function pruefeGuthaben({ melder = null, jetzt = Date.now() } = {}) {
  try {
    const ref = datenbank().doc(DOKUMENT);
    const snap = await mitZeitgrenze(ref.get());
    fehlerInFolge = 0;
    const { letzteAblehnung, letzteMeldung, code } = (snap.exists && snap.data()) || {};
    if (!meldepflichtig(letzteAblehnung, letzteMeldung)) return { status: "im-rahmen" };

    const zugestellt = melder
      ? await Promise.resolve(melder(baueMeldung(code))).then(
          (r) => r === true,
          () => false
        )
      : false;
    const status = zugestellt ? "gemeldet" : "nicht-zugestellt";
    console.warn(JSON.stringify({ severity: "WARNING", step: "guthaben-wache", status, code: code || null }));
    if (zugestellt) await mitZeitgrenze(ref.set({ letzteMeldung: jetzt }, { merge: true }));
    return { status };
  } catch (err) {
    fehlerInFolge += 1;
    const ernst = fehlerInFolge >= FEHLER_BIS_ALARM;
    (ernst ? console.error : console.warn)(
      JSON.stringify({
        severity: ernst ? "ERROR" : "WARNING",
        step: "guthaben-wache",
        warning: "guthaben-wache-nicht-messbar",
        laeufeInFolge: fehlerInFolge,
        code: (err && err.code) || null,
      })
    );
    return { status: "nicht-messbar" };
  }
}

/** Nur fuer Tests. */
function _zuruecksetzen() {
  fehlerInFolge = 0;
}

module.exports = { vermerkeAblehnung, pruefeGuthaben, meldepflichtig, baueMeldung, _zuruecksetzen, DOKUMENT, RUHE_MS };
