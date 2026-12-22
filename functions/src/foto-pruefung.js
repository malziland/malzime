"use strict";

/**
 * foto-pruefung.js — was in der Anfrage eines Uploads steht: Rumpf lesen (JSON
 * oder Formular) und pruefen, ob ein erlaubtes Foto darin ist.
 *
 * Reine Pruefung der Eingabe, ohne Zaehler, Datenbank oder Antwort: Jede
 * Pruefung liefert die Abweisung als `{ grund, status, rumpf }` oder null;
 * zaehlen und antworten tut der Einlass (handle-enqueue.js), der auch die
 * Reihenfolge bestimmt.
 */

const { ALLOWED_MIME, MAX_UPLOAD_BYTES } = require("./config");
const { parseMultipart, parseJsonBody } = require("./upload");

const ZU_GROSS = { grund: "zuGross", status: 413, rumpf: { error: "File too large" } };
/** @param {string} error
 * @returns {Abweisung} */
const ungueltig = (error) => ({ grund: "ungueltig", status: 400, rumpf: { error } });
const KEIN_BILD = ungueltig("Invalid image data");
const FALSCHE_ART = ungueltig("Invalid file type. Allowed: JPEG, PNG, WEBP, GIF");

/**
 * Magic-Byte-Erkennung — prüft den echten Datei-Inhalt gegen den vom Client
 * behaupteten MIME-Typ. Gibt den erkannten MIME-Typ zurück oder null.
 * @param {Buffer} buffer
 */
function detectImageType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  const hex = buffer.slice(0, 4).toString("hex");
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return "image/jpeg";
  if (hex.startsWith("89504e47")) return "image/png";
  if (hex.startsWith("47494638")) return "image/gif";
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

/** Whitelist-Sanitisierung der Kamera-Metadaten — nur make/model, je 100 Zeichen.
   GPS und dateTimeOriginal bleiben client-seitig (unverändert zur Architektur).
   @param {Felder|undefined} raw
   @returns {Kameradaten} */
function sanitizeExif(raw) {
  const safe = {};
  if (raw && typeof raw === "object") {
    if (typeof raw.make === "string") safe.make = raw.make.slice(0, 100);
    if (typeof raw.model === "string") safe.model = raw.model.slice(0, 100);
  }
  return safe;
}

/** SEC-2026-08-13-B — EHRLICHE FASSUNG (korrigiert SEC-002 vom 2026-08-10):
   Diese Kopfzeilen-Prüfung kann NICHT verhindern, dass der Rumpf im Speicher
   landet. Die Cloud-Functions-Laufzeit liest ihn VORAB vollständig als
   req.rawBody ein (siehe upload.js) — bevor dieser Handler läuft. Der frühere
   Kommentar behauptete "ablehnen, BEVOR irgendetwas mit dem Rumpf passiert";
   das war nachweislich falsch (24-MB-POST wird live gepuffert, dann erst 400).
   Was hier wirklich schützt, ist gestaffelt:
     1. Cloud Run selbst deckelt den Request-Body (~32 MiB) — ein größerer
        Rumpf erreicht die Function gar nicht erst.
     2. Diese Kopfzeilen-Prüfung spart den JSON-Parse bei ehrlich deklarierter
        Übergröße (Angreifer lügt evtl. — dann greift 3).
     3. Die Base64-Längenprüfung unten (vor Buffer.from) verhindert die ZWEITE
        große Allokation (den dekodierten Bild-Buffer).
   Das verbleibende Restrisiko (der rawBody selbst) ist infrastrukturseitig
   gedeckelt und in docs/SECURITY-MODEL.md als bewusste Abwägung festgehalten.
   @param {Anfrage} req
   @param {string} requestId */
function rumpfZuGross(req, requestId) {
  const gemeldeteLaenge = Number(req.headers["content-length"] || 0);
  const MAX_BODY_BYTES = Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 64 * 1024;
  if (!(gemeldeteLaenge > MAX_BODY_BYTES)) return null;
  console.log(JSON.stringify({ requestId, warning: "body-too-large", bytes: gemeldeteLaenge }));
  return ZU_GROSS;
}

/** Das Foto aus dem JSON-Rumpf. Die Laenge wird VOR dem Dekodieren geprueft.
 * @param {Felder} jsonBody
 * @returns {{ file?: Foto, exif?: Kameradaten, abweisung?: Abweisung }} */
function fotoAusJson(jsonBody) {
  const b64 = jsonBody.imageBase64;
  if (typeof b64 !== "string") return { abweisung: KEIN_BILD };
  if (/[^A-Za-z0-9+/=\s]/.test(b64.slice(0, 256))) return { abweisung: KEIN_BILD };
  if (Math.ceil((b64.length * 3) / 4) > MAX_UPLOAD_BYTES) return { abweisung: ZU_GROSS };
  const buffer = Buffer.from(b64, "base64");
  return {
    file: { buffer, mimeType: /** @type {string} */ (jsonBody.mimeType) || "image/jpeg", size: buffer.length },
    exif: sanitizeExif(/** @type {Felder|undefined} */ (jsonBody.exif)),
  };
}

/**
 * Liest den Rumpf: JSON mit imageBase64 oder Multipart. Ohne Foto im JSON ist
 * `file` null — das weist erst pruefeFoto ab, nach dem Honigtopf.
 * @param {Anfrage} req
 * @returns {Promise<{ abweisung?: Abweisung, file?: Foto|null, exif?: Kameradaten, jsonBody?: Felder|null, fields?: Felder|null }>}
 */
async function leseAnfrage(req) {
  const jsonBody = parseJsonBody(req);
  if (!jsonBody) {
    const { file, fields } = await parseMultipart(req);
    return { file, fields, exif: {}, jsonBody: null };
  }
  const foto = jsonBody.imageBase64 ? fotoAusJson(jsonBody) : { file: null, exif: {} };
  return { ...foto, jsonBody, fields: null };
}

/** Ist das ein Foto, das wir annehmen? Liefert die Abweisung oder null.
 * @param {Foto|null|undefined} file
 * @param {string} requestId
 * @returns {Abweisung|null} */
function pruefeFoto(file, requestId) {
  if (!file || !file.buffer) return ungueltig("Missing image");
  if (!file.mimeType || !ALLOWED_MIME.includes(file.mimeType)) return FALSCHE_ART;
  /* SEC-2026-08-12-19: Der erkannte Typ wurde bisher nur auf "ueberhaupt ein
     Bild" geprueft und dann weggeworfen. Ein GIF mit der Behauptung
     `image/jpeg` kam durch — die Behauptung des Aufrufers reiste danach
     ungeprueft weiter, bis in die Daten-URL an die KI. Jetzt entscheidet der
     Inhalt, nicht die Behauptung. Fuer das eigene Frontend aendert sich
     nichts: Es erzeugt jedes Bild ueber den Canvas neu und schickt darum immer
     echtes JPEG (public/js/exif.js, toDataURL("image/jpeg")). */
  const erkannterTyp = detectImageType(file.buffer);
  if (!erkannterTyp) return KEIN_BILD;
  if (erkannterTyp !== file.mimeType) {
    console.log(
      JSON.stringify({ requestId, warning: "mime-mismatch", behauptet: file.mimeType, erkannt: erkannterTyp })
    );
    return FALSCHE_ART;
  }
  return file.size > MAX_UPLOAD_BYTES ? ZU_GROSS : null;
}

module.exports = { detectImageType, rumpfZuGross, leseAnfrage, pruefeFoto };
