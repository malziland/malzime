"use strict";

/**
 * foto-laden.js — ein Foto mit EINER Anfrage direkt aus dem Bildspeicher holen,
 * mit Pruefsumme und den Wiederholungsregeln der Speicher-Bibliothek.
 *
 * Gerufen nur von queue-storage.js (loadImage). Dort steht, welches Fach es
 * ist, und dort entsteht die Warnzeile, wenn das Laden endgueltig scheitert.
 */

const { istVerbindungsabbruch } = require("./verbindungsfehler");

/* Workshop 01.10.2026 (erster nach 4.13.0): Jede Analyse schrieb
   "MaxListenersExceededWarning ... PassThrough" ins Protokoll. Gemessen: Der
   Download-Weg der Speicher-Bibliothek (Hilfspaket teeny-request, index.js:194)
   haengt dieselben Zuhoerer mehrfach an einen Strom — ab etwa 64 KB, also bei
   jedem echten Foto; mit 7.22 nie. Schwerer wiegt, was die Pruefung dabei
   fand: Antwortet der Speicher mit 429 oder 5xx, wirft derselbe Weg einen
   ungefangenen Fehler (ERR_STREAM_UNABLE_TO_PIPE) und reisst den ganzen
   Prozess mit — auch mit 7.22. Eine reparierte Fassung gibt es nicht.
   Deshalb wird das Foto hier mit EINER Anfrage an dieselbe Adresse geholt,
   die die Bibliothek benutzt, mit ihrer Anmeldung, ihrer Pruefsumme
   (crc32c) und ihren Wiederholungsregeln (`retryOptions`: wiederholt bei
   408/429/5xx, Verbindungsabriss und Pruefsummenfehler; Pause wie in
   retry-request). Den Bildtyp nennt die Antwort selbst, die zweite Anfrage
   nach den Metadaten entfaellt. Datenweg unveraendert: unser Server liest
   unser Fach, sonst niemand. SECURITY-MODEL, 01.10.2026. */
const WIEDERHOLBARE_STATUS = new Set([408, 429, 500, 502, 503, 504]);
/* BLEIBT IM CODE — Schutzgrenze, keine Einstellung (wie LESE_ZEITLIMIT_MS in
   betriebsprofil-lesen.js): Je Versuch hoechstens so lange, sonst haengt ein
   stockender Speicher die Analyse bis an Nodes eigene Grenzen (Minuten). Ein
   Foto ist klein (hoechstens 1280 Pixel, im Browser verkleinert). */
const VERSUCH_ZEITLIMIT_MS = 30 * 1000;
let versuchZeitlimitMs = VERSUCH_ZEITLIMIT_MS;
let warten = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** Dieselbe Pause wie retry-request der Bibliothek: Faktor hoch Versuch
   Sekunden plus Zufall bis 1 s, gedeckelt durch maxRetryDelay.
   @param {number} versuch
   @param {Wiederholregeln} regeln */
function pauseVor(versuch, regeln) {
  const faktor = typeof regeln.retryDelayMultiplier === "number" ? regeln.retryDelayMultiplier : 2;
  const deckel = (typeof regeln.maxRetryDelay === "number" ? regeln.maxRetryDelay : 64) * 1000;
  return Math.min(faktor ** versuch * 1000 + Math.floor(Math.random() * 1000), deckel);
}

/** Prueft die crc32c-Angabe der Antwort mit dem Pruefsummen-Erzeuger der
   Bibliothek. Google sendet sie bei jedem Download (x-goog-hash).
   @param {Speicherdienst} dienst
   @param {Buffer} buffer
   @param {string|null} hashKopf */
function pruefsummeStimmt(dienst, buffer, hashKopf) {
  const angabe = /(?:^|,)\s*crc32c=([^,\s]+)/.exec(String(hashKopf || ""));
  if (!angabe || typeof dienst.crc32cGenerator !== "function") return true;
  const summe = dienst.crc32cGenerator();
  summe.update(buffer);
  return summe.toString() === angabe[1];
}

/* Befunde T-02/T-03: Die Fehlerart nur in fester Form — HTTP-Status,
   eine Grossbuchstaben-Kennung (CONTENT_DOWNLOAD_MISMATCH, ECONNRESET) oder
   ein bekannter Fehlername (TimeoutError statt DOMException-Altcode 23).
   Nie freier Text: Er koennte eine Adresse oder einen Pfad tragen. */
const FEHLERNAMEN = new Set(["TimeoutError", "AbortError", "TypeError"]);
/** @param {Fehler} err */
function fehlerArt(err) {
  const code = err && err.code;
  if (Number.isInteger(code) && code >= 100 && code <= 599) return String(code);
  if (typeof code === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(code)) return code;
  if (err && FEHLERNAMEN.has(err.name)) return err.name;
  return "unbekannt";
}

/** Nimmt dieses Fach den direkten Weg? (Die echte Bibliothek: ja.)
 * @param {Bildablage} b
 * @returns {b is Speicherfach} */
function hatSpeicherDienst(b) {
  return Boolean(b && typeof b.name === "string" && b.storage && b.storage.authClient);
}

/** Die Adresse, die auch die Bibliothek benutzt.
 * @param {Speicherfach} b
 * @param {string} objectPath */
function objektAdresse(b, objectPath) {
  const basis = String(b.storage.apiEndpoint || "https://storage.googleapis.com").replace(/\/+$/, "");
  return `${basis}/storage/v1/b/${encodeURIComponent(b.name)}/o/${encodeURIComponent(objectPath)}?alt=media`;
}

/** @param {Wiederholregeln} regeln */
function wiederholungenNach(regeln) {
  if (regeln.autoRetry === false) return 0;
  return Number.isInteger(regeln.maxRetries) ? regeln.maxRetries : 3;
}

/** GoogleAuth liefert den Zugang als Text, ein OAuth2-Client als { token }.
 * @param {Speicherdienst} dienst */
async function zugangsToken(dienst) {
  const zugang = await dienst.authClient.getAccessToken();
  return typeof zugang === "string" ? zugang : zugang && zugang.token;
}

/** @param {string} text
 * @param {string|number} code
 * @returns {Fehler} */
const mitCode = (text, code) => Object.assign(new Error(text), { code });

/** Liest das Bild aus einer gelungenen Antwort; falsche Bytes sind ein Fehlversuch.
 * @param {Speicherdienst} dienst
 * @param {Response} res */
async function bildAusAntwort(dienst, res) {
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!pruefsummeStimmt(dienst, buffer, res.headers.get("x-goog-hash"))) {
    return { fehler: mitCode("Bildspeicher: Pruefsumme stimmt nicht", "CONTENT_DOWNLOAD_MISMATCH") };
  }
  const typ = String(res.headers.get("content-type") || "")
    .split(";")[0]
    .trim();
  return { bild: { buffer, mimeType: typ || "image/jpeg" } };
}

/** @param {Response} res */
async function verwerfeRumpf(res) {
  try {
    if (res.body && typeof res.body.cancel === "function") await res.body.cancel();
  } catch (_) {
    /* Verwerfen ist best effort. */
  }
}

/** @param {Fehler} err */
const istVoruebergehend = (err) => Boolean(err && err.name === "TimeoutError") || istVerbindungsabbruch(err);

/**
 * Ein Versuch. Liefert `{ bild }` oder `{ fehler }`, wenn ein neuer Versuch
 * lohnt; wirft, wenn keiner lohnt. Der Zugang steht ausserhalb des Fangs:
 * Scheitert die Anmeldung, wird nicht wiederholt.
 * @param {Speicherdienst} dienst
 * @param {string} adresse
 * @returns {Promise<{ bild?: { buffer: Buffer, mimeType: string }, fehler?: unknown }>}
 */
async function einVersuch(dienst, adresse) {
  const token = await zugangsToken(dienst);
  let res;
  try {
    res = await fetch(adresse, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(versuchZeitlimitMs),
    });
    if (res.ok) return await bildAusAntwort(dienst, res);
  } catch (err) {
    if (!istVoruebergehend(/** @type {Fehler} */ (err))) throw err;
    return { fehler: err };
  }
  await verwerfeRumpf(res);
  /* Wie ApiError der Bibliothek: Aufrufer pruefen `code` (404 = schon weg). */
  const fehler = mitCode(`Bildspeicher HTTP ${res.status}`, res.status);
  if (!WIEDERHOLBARE_STATUS.has(res.status)) throw fehler;
  return { fehler };
}

/**
 * Laedt das Foto; wirft den letzten Fehler, wenn kein Versuch gelingt.
 * @param {Speicherfach} b
 * @param {string} objectPath
 * @returns {Promise<{buffer: Buffer, mimeType: string}>}
 */
async function ladeVomSpeicher(b, objectPath) {
  const adresse = objektAdresse(b, objectPath);
  const regeln = b.storage.retryOptions || {};
  const maxWiederholungen = wiederholungenNach(regeln);
  let letzterFehler = null;
  for (let versuch = 0; versuch <= maxWiederholungen; versuch++) {
    if (versuch > 0) await warten(pauseVor(versuch, regeln));
    const { bild, fehler } = await einVersuch(b.storage, adresse);
    if (bild) return bild;
    letzterFehler = fehler;
  }
  throw letzterFehler;
}

module.exports = {
  hatSpeicherDienst,
  ladeVomSpeicher,
  fehlerArt,
  /* Nur fuer Tests: Zeitlimit je Versuch (null = echtes). */
  _setVersuchZeitlimitForTest: (/** @type {number|null} */ ms) => {
    versuchZeitlimitMs = ms || VERSUCH_ZEITLIMIT_MS;
  },
  /* Nur fuer Tests: Pausen der Wiederholungen ersetzen (null = echte). */
  _setWartenForTest: (/** @type {((ms: number) => Promise<unknown>)|null} */ f) => {
    warten = f || ((/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms)));
  },
};
