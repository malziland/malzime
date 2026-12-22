const Busboy = require("busboy");
const { MAX_UPLOAD_BYTES } = require("./config");

/** @param {Anfrage} req
 * @returns {Promise<{ fields: Record<string, string>, file: Foto|null }>} */
function parseMultipart(req) {
  return new Promise((resolve, reject) => {
    const contentType = req.headers["content-type"] || "";
    if (!contentType.includes("multipart/form-data")) {
      /** @type {Fehler} */
      const error = new Error("Expected multipart/form-data");
      error.status = 400;
      error.code = "unsupported_content_type";
      reject(error);
      return;
    }

    /** @type {NodeJS.WritableStream} */
    let busboy;
    try {
      busboy = Busboy({
        headers: req.headers,
        limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 10 },
      });
    } catch (err) {
      /* Kopfzeile unbrauchbar (etwa ohne `boundary`): ein Eingabefehler, kein
         Ausfall — als 500 loeste er den Alarm "Analyse gescheitert" aus. */
      /** @type {Fehler} */
      const error = new Error(/** @type {Fehler} */ (err).message);
      error.status = 400;
      error.code = "bad_multipart";
      reject(error);
      return;
    }

    /** @type {Record<string, string>} */
    const fields = {};
    /** @type {Buffer|null} */
    let fileBuffer = null;
    /** @type {string|null} */
    let fileMime = null;
    /** @type {string|null} */
    let fileName = null;
    let fileSize = 0;
    let fileTruncated = false;

    /** Fassung 1 der Bibliothek liefert an dritter Stelle ein Objekt, Fassung 0 Einzelwerte.
       @param {string} fieldname
       @param {import("stream").Readable} file
       @param {string|import("busboy").FileInfo} filename
       @param {string} encoding
       @param {string} mimetype */
    busboy.on("file", (fieldname, file, filename, encoding, mimetype) => {
      if (typeof filename === "object" && filename !== null) {
        fileName = filename.filename;
        fileMime = filename.mimeType;
      } else {
        fileName = filename;
        fileMime = mimetype;
      }
      /** @type {Buffer[]} */
      const chunks = [];
      file.on("data", (/** @type {Buffer} */ data) => {
        fileSize += data.length;
        chunks.push(data);
      });
      file.on("limit", () => {
        fileTruncated = true;
      });
      file.on("end", () => {
        fileBuffer = Buffer.concat(chunks);
      });
      /* Reisst das Formular mitten in der Datei ab, meldet die Bibliothek den
         Fehler auch am Datei-Strom. Ohne Abnehmer hier waere das eine
         ungefangene Ausnahme, und die Laufzeit beendete die ganze Instanz —
         samt allen Uploads, die gerade ueber sie laufen. Abgelehnt wird wie
         beim Formular-Fehler unten. */
      file.on("error", (/** @type {Error} */ err) => {
        /** @type {Fehler} */
        const error = new Error((err && err.message) || "Multipart error");
        error.status = 400;
        error.code = "bad_multipart";
        reject(error);
      });
    });

    busboy.on("field", (/** @type {string} */ name, /** @type {string} */ val) => {
      fields[name] = val;
    });

    busboy.on("error", (/** @type {Error} */ err) => {
      /** @type {Fehler} */
      const error = new Error(err.message || "Multipart error");
      error.status = 400;
      error.code = "bad_multipart";
      reject(error);
    });

    busboy.on("finish", () => {
      if (fileTruncated) {
        /** @type {Fehler} */
        const error = new Error("File too large");
        error.status = 413;
        error.code = "file_too_large";
        reject(error);
        return;
      }
      if (!fileBuffer) {
        /** @type {Fehler} */
        const error = new Error("Missing image");
        error.status = 400;
        error.code = "missing_image";
        reject(error);
        return;
      }
      resolve({
        fields,
        file: {
          buffer: fileBuffer,
          mimeType: /** @type {string} */ (fileMime),
          filename: /** @type {string} */ (fileName),
          size: fileSize,
        },
      });
    });

    req.on("aborted", () => {
      /** @type {Fehler} */
      const error = new Error("Request aborted");
      error.status = 400;
      error.code = "bad_multipart";
      reject(error);
    });
    req.on("error", (err) => {
      /** @type {Fehler} */
      const error = new Error(err.message || "Request error");
      error.status = 400;
      error.code = "bad_multipart";
      reject(error);
    });

    /* WICHTIG — zwei Wege, und der erste ist in der Produktion der einzig
       funktionierende:

       Die Firebase-/Cloud-Functions-Laufzeit liest den Request-Body VORAB
       vollstaendig aus und legt ihn als `req.rawBody` ab. Der Stream ist danach
       leer. Ein `req.pipe(busboy)` bekommt dort nichts mehr und scheitert
       zuverlaessig mit "Unexpected end of form" (Fehlercode `bad_multipart`) —
       der multipart-Weg auf `POST /api/enqueue` war dadurch
       in der Produktion faktisch tot, obwohl er zugesagt ist. Der
       Functions-Emulator verhaelt sich identisch.

       Deshalb: liegt `rawBody` vor, wird busboy direkt damit gefuettert.
       Der `pipe`-Zweig bleibt fuer Umgebungen ohne `rawBody` (blankes Express,
       Tests, Selbst-Hosting hinter einem eigenen Server). */
    if (req.rawBody) {
      busboy.end(req.rawBody);
    } else {
      req.pipe(busboy);
    }
  });
}

/** @param {Anfrage} req
 * @returns {Felder|null} */
function parseJsonBody(req) {
  const contentType = req.headers["content-type"] || "";
  if (!contentType.includes("application/json")) return null;
  if (!req.body || typeof req.body !== "object") {
    /** @type {Fehler} */
    const error = new Error("Invalid JSON body");
    error.status = 400;
    error.code = "bad_json";
    throw error;
  }
  return req.body;
}

module.exports = { parseMultipart, parseJsonBody };
