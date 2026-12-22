/**
 * verbindungsfehler.js — Behandlung eines Verbindungsabrisses beim Aufruf
 * eines fremden Dienstes: erkennen, markieren, einmal neu versuchen, den
 * schon gelesenen Text retten und den Grund protokollieren — OHNE Adressen.
 *
 * ANLASS (Workshop 01.10.2026, 11:01 und 11:03): Zwei Analysen scheiterten mit
 * `terminated`. So meldet Node.js (undici) einen Strom, der mitten in der
 * Antwort abreisst; mit `fetch failed` einen Abbruch, bevor die Antwort
 * begann. Den eigentlichen Grund ("other side closed", "Zeitlimit", ...)
 * liefert Node.js nur in `err.cause` — protokolliert wurde bisher allein
 * `err.message`, und damit war nicht feststellbar, wer abgebrochen hatte.
 *
 * Was hier steht: istVerbindungsabbruch (Abriss oder nicht), markiereAbbruch
 * (fuer mistral-http.js), mitEinemNeuversuchBeiAbbruch und
 * hatRettbarenTeiltext (fuer mistral.js), ursacheVon und
 * meldeAbbruchMitNeuversuch (Protokoll). Nutzen auch
 * queue-storage.js und foto-laden.js.
 *
 * DATENSCHUTZ (Vorgabe, nicht Funktion): Das technische Protokoll traegt laut
 * Datenschutzerklaerung Schritt, Erfolg, Dauer, Textmenge und die
 * Zufallsnummer — "keine IP-Adresse". An `err.cause` haengen bei Node.js die
 * Verbindungsdaten beider Seiten (Adressen, Ports, Bytezahlen). Herausgegeben
 * werden deshalb NUR zwei Angaben: der Fehlercode (feste Grossbuchstaben-Kennung
 * wie `UND_ERR_SOCKET`) und — nur wenn er woertlich einer bekannten, festen
 * Meldung entspricht (Positivliste unten) — der Kurztext; jeder andere Text
 * wird verworfen. Beides beschreibt, OB und WARUM der Schritt scheiterte —
 * nichts ueber den Menschen, der das Foto hochgeladen hat.
 */

const { meldungOhneInhalt } = require("./protokoll-ohne-inhalt");

/* Fehlercodes von Node.js/undici, die einen Abriss oder Ausfall der
   Verbindung bedeuten — nicht eine Antwort des Dienstes. */
const VERBINDUNGS_CODES = new Set([
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "EPIPE",
  "ETIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
]);

/** Ist das ein Abriss der Verbindung (und nicht unser Zeitlimit, nicht eine
 *  Antwort des Dienstes)?
 * @param {Fehler|null|undefined} err */
function istVerbindungsabbruch(err) {
  if (!err || err.name === "AbortError") return false;
  if (err instanceof TypeError && (err.message === "terminated" || err.message === "fetch failed")) return true;
  const code = err.cause && /** @type {Fehler} */ (err.cause).code;
  return typeof code === "string" && VERBINDUNGS_CODES.has(code);
}

/* POSITIVLISTE statt Maskierung (Befund R-03, 01.10.2026): Eine Maskierung
   nach Mustern erwischte nicht jede Schreibweise (IPv4 in IPv6, Rechnernamen
   ohne Port, "::1:45871"). Deshalb kommt ein Text nur dann ins Protokoll, wenn
   er WOERTLICH einer dieser festen Meldungen von Node.js/undici entspricht —
   keine davon enthaelt eine Adresse. Jeder andere Text wird verworfen; der
   Code allein sagt dann, was passiert ist. */
const BEKANNTE_TEXTE = new Set([
  "other side closed",
  "closed",
  "reset",
  "socket hang up",
  "terminated",
  "aborted",
  "Request aborted",
  "Response aborted",
  "Headers Timeout Error",
  "Body Timeout Error",
  "Connect Timeout Error",
  "read ECONNRESET",
  "write ECONNRESET",
  "write EPIPE",
]);

/**
 * Grund eines Fehlers als { code, text } — oder null, wenn es keinen gibt.
 * `code` nur als feste Grossbuchstaben-Kennung, `text` nur aus der
 * Positivliste (sonst null). Nie Adressen, Ports oder freier Text.
 * @param {Fehler|null|undefined} err
 */
function ursacheVon(err) {
  const grund = err && /** @type {Fehler|undefined} */ (err.cause);
  if (!grund || typeof grund !== "object") return null;
  const code = typeof grund.code === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(grund.code) ? grund.code : null;
  const roh = typeof grund.message === "string" ? grund.message.trim() : "";
  const text = BEKANNTE_TEXTE.has(roh) ? roh : null;
  if (!code && !text) return null;
  return { code, text };
}

/**
 * Markiert einen Abriss fuer mistral.js (Rettung des Teiltexts, sonst ein
 * Neuversuch) und gibt den Fehler zurueck — `throw markiereAbbruch(err, text)`.
 * Alles andere bleibt unveraendert.
 * @param {Fehler} err
 * @param {string|undefined} teiltext
 */
function markiereAbbruch(err, teiltext) {
  if (istVerbindungsabbruch(err)) {
    err.verbindungsabbruch = true;
    err.teiltext = teiltext || "";
  }
  return err;
}

/**
 * Warnung fuer den ersten Abriss eines Analyse-Aufrufs: Es folgt ein
 * Neuversuch. Scheitert die Analyse am Ende, meldet das ihr Ausgang (jobs.js,
 * ein Alarm je gescheiterter Analyse). Felder wie die Warnung des
 * gescheiterten Aufrufs in mistral.js, der Grund nur ueber ursacheVon.
 * @param {Abbruchangaben} angaben
 */
function meldeAbbruchMitNeuversuch({ profil, attempt, err }) {
  console.warn(
    JSON.stringify({
      severity: "WARNING",
      step: "mistral-single-large-details",
      profil: profil || null,
      attempt,
      status: "abbruch-neuversuch",
      error: meldungOhneInhalt(err),
      ursache: ursacheVon(err),
    })
  );
}

/**
 * Fuehrt `erster()` aus; scheitert er an einem markierten Abriss (und NUR
 * dann), einmal `neuversuch()`. Alles andere wird unveraendert geworfen.
 * @param {() => Promise<KiAntwort|null>} erster
 * @param {() => Promise<KiAntwort|null>} neuversuch
 */
async function mitEinemNeuversuchBeiAbbruch(erster, neuversuch) {
  try {
    return await erster();
  } catch (err) {
    if (!(err && /** @type {Fehler} */ (err).verbindungsabbruch)) throw err;
    return neuversuch();
  }
}

/* BLEIBT IM CODE — Rechengrenze des Neuversuchs, kein Betriebswert.
   Mindestens so viel Budget muss bleiben, sonst lohnt ein zweiter Versuch nicht. */
const MIN_REST_FUER_NEUVERSUCH_MS = 60_000;

/** Lief ein Aufruf in die Zeitgrenze, und erlaubt das Modell einen zweiten
 *  Versuch, fuer den noch genug Budget da ist?
 * @param {Fehler|null} err
 * @param {ModellEinstellung|null} modell
 * @param {Restbudget|undefined} restBudget */
function neuversuchNachZeitgrenze(err, modell, restBudget) {
  if (!err || err.code !== "timeout" || !modell || !modell.neuversuchBeiZeitgrenze) return false;
  const rest = typeof restBudget === "function" ? restBudget() : 0;
  return rest >= MIN_REST_FUER_NEUVERSUCH_MS;
}

/** Kam keine lesbare Antwort zurueck (leer, Text statt Profil, an der
 *  Token-Grenze unrettbar abgebrochen), und reicht das Budget fuer einen
 *  zweiten Versuch? Gilt fuer jedes Modell (P3-K05, 21.12.2026): Bis dahin
 *  hing er am Schalter fuer die Zeitgrenze und fiel mit der Rueckkehr zu
 *  Large 3 still weg.
 * @param {KiAntwort|null} parsed
 * @param {Restbudget|undefined} restBudget */
function neuversuchNachLeererAntwort(parsed, restBudget) {
  if (parsed) return false;
  const rest = typeof restBudget === "function" ? restBudget() : 0;
  return rest >= MIN_REST_FUER_NEUVERSUCH_MS;
}

/** Liegt ein gelesener Teiltext vor, der gerettet werden kann (Zeitlimit
 *  oder Abriss mitten im Strom)?
 * @param {Fehler|null} err
 * @returns {err is Fehler & { teiltext: string }} */
function hatRettbarenTeiltext(err) {
  return Boolean(
    err &&
    (err.code === "timeout" || err.verbindungsabbruch) &&
    typeof err.teiltext === "string" &&
    err.teiltext.length > 0
  );
}

module.exports = {
  istVerbindungsabbruch,
  ursacheVon,
  markiereAbbruch,
  meldeAbbruchMitNeuversuch,
  mitEinemNeuversuchBeiAbbruch,
  neuversuchNachZeitgrenze,
  neuversuchNachLeererAntwort,
  hatRettbarenTeiltext,
};
