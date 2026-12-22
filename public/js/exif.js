import { leseUeberHelfer } from "./foto-helfer.js";
import { logTelemetry } from "./telemetry-logger.js";
import exifr from "../lib/exifr/lite.esm.mjs";
import { heicZuCanvas } from "./heic.js";
import { mitFrist } from "./netz-hilfen.js";

/** Anfang der Datei (hexadezimal) und Formatklasse; keine Kennung ist Anfang einer
 * anderen, die Reihenfolge ist also gleichgueltig.
 * @type {Array<[string, string]>} */
const DATEIANFAENGE = [
  ["ffd8", "jpeg"],
  ["89504e47", "png"],
  ["47494638", "gif"],
  ["49492a00", "tiff"],
  ["4d4d002a", "tiff"],
  ["424d", "bmp"],
];

/** ISO-BMFF (HEIC/HEIF/AVIF): Byte 4-7 = "ftyp", danach die Marke.
 * @param {string} marke */
function isoBmffArt(marke) {
  const brand = marke.toLowerCase();
  if (brand.startsWith("hei") || brand.startsWith("mif") || brand.startsWith("msf")) return "heic";
  if (brand.startsWith("avi")) return "avif";
  return "isobmff-" + brand.replace(/[^a-z0-9]/g, "");
}

/** Erkennt die Formatklasse eines Bildes an den ersten Bytes ("Magic Bytes").
   Dient der Diagnose, WAS hochgeladen wurde, wenn der Browser ein Bild nicht
   oeffnen kann (image_decode_failed) — z.B. heic von einem Nicht-Apple-Geraet.
   Arbeitet auf den bereits gelesenen Bytes: kein Dateiname, kein Bildinhalt,
   nur die Format-Art. Exportiert fuer Tests.
   @param {Uint8Array} bytes */
export function sniffFormat(bytes) {
  try {
    const buf = bytes.slice(0, 16);
    if (buf.length < 12) return "leer";
    const hex4 = [...buf.slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const bekannt = DATEIANFAENGE.find(([anfang]) => hex4.startsWith(anfang));
    if (bekannt) return bekannt[1];
    const at4 = String.fromCharCode(buf[4], buf[5], buf[6], buf[7]);
    const at8 = String.fromCharCode(buf[8], buf[9], buf[10], buf[11]);
    if (hex4 === "52494646" && at8 === "WEBP") return "webp";
    return at4 === "ftyp" ? isoBmffArt(at8) : "unbekannt";
  } catch (_) {
    return "lesefehler";
  }
}

/* Kurze Pause zwischen den beiden Leseversuchen — als Konstante, damit Tests
   sie nicht raten muessen. */
export const READ_RETRY_DELAY_MS = 400;

/** Liest die Datei EINMAL komplett in den Speicher — sofort und mit einem
   automatischen zweiten Versuch. Hintergrund (Vorfall 2026-07-06): Manche
   Android-Geraete uebergeben der Seite eine Datei-Referenz, deren Inhalt der
   Browser nicht (mehr) lesen kann — z.B. nach Speicherdruck, bei Cloud-only-
   Fotos oder defekten Galerie-Apps. Frueher scheiterte dann erst der Bild-
   Decoder und die Meldung riet faelschlich zu "JPEG oder PNG". Jetzt schlaegt
   der Lesefehler frueh, eindeutig und mit Diagnose-Daten auf (read_failed),
   und alle weiteren Schritte arbeiten auf der In-Memory-Kopie, die nicht mehr
   kaputtgehen kann.
   @param {File} file
   @param {number|null|undefined} auswahlZeit
   @param {{ aufgegeben?: boolean }} [stand]
   @returns {Promise<ArrayBuffer>} */
async function readFileBytes(file, auswahlZeit, stand = {}) {
  try {
    return await file.arrayBuffer();
  } catch (_) {
    await new Promise((r) => setTimeout(r, READ_RETRY_DELAY_MS));
    try {
      return await file.arrayBuffer();
    } catch (err) {
      /* ZWEITER LESEWEG (08.09.2026): Fuenf Android-Geraete einer Klasse
         lieferten `NotReadableError` — zwei Kinder probierten dieselbe Datei
         zweimal. Ob ein anderer Weg im Browser die Datei doch liest, wusste
         niemand. Jetzt wird es versucht: Klappt es, laeuft die Analyse mit
         diesen Bytes einfach weiter; klappt es nicht, steht das Ergebnis als
         Diagnosefeld im Fehlerbericht, damit der naechste Fall sich selbst
         erklaert. */
      const zweiter = await zweiterLeseweg(file);
      if (zweiter.bytes) return zweiter.bytes;
      /* AUSWEICHWEG (09.11.2026): Chrome verweigert jeden Lesezugriff, wenn
         Android das Foto nach der Auswahl neu angelegt hat — das Hochladen
         kommt aber durch. Die Hilfsdatei faengt dieses Hochladen auf dem
         Geraet ab und gibt die Bytes zurueck; nichts geht ans Netz
         (../foto-helfer-sw.js). Am Pruefgeraet: Chromium 156 6/6, 157 3/3. */
      const ausweich = await leseUeberHelfer(file);
      if (ausweich.bytes) {
        /* Nach der Frist (leseFoto) hat das Kind schon „nicht lesbar“ gelesen. */
        if (!stand.aufgegeben) logTelemetry("foto-ausweichweg-ok", { durationMs: msSeit(auswahlZeit) || 0 });
        return ausweich.bytes;
      }
      /* KOPF-LESETEST (16.09.2026): Im Workshop scheiterte der zweite Leseweg in
         11 von 11 Faellen — er hat die Ursache nicht eingegrenzt. Offen blieb:
         Gibt das Geraet die Datei GAR NICHT heraus, oder nur nicht vollstaendig?
         Die ersten 16 Bytes zu lesen trennt beides. Gemeldet wird nur das
         Stichwort, die Bytes werden verworfen. */
      const kopf = await kopfLesetest(file);
      const wrapped = lesefehler(
        file,
        auswahlZeit,
        /** @type {string} */ (err && /** @type {Error} */ (err).name) || "ReadError"
      );
      wrapped.zweiterLeseweg = zweiter.ergebnis;
      wrapped.ausweichweg = ausweich.ergebnis;
      wrapped.kopfLesetest = kopf;
      throw wrapped;
    }
  }
}

/** @param {File} file
 * @param {number|null|undefined} auswahlZeit
 * @param {string} detail */
function lesefehler(file, auswahlZeit, detail) {
  const err = /** @type {Fotofehler} */ (new Error("read_failed"));
  err.errorDetail = detail;
  /* Browser-deklarierter MIME-Typ statt Magic Bytes — mehr haben wir bei
     einer unlesbaren Datei nicht. */
  err.fileFormat = "decl:" + (file.type || "ohne-mime");
  err.fileSizeKb = Math.round((file.size || 0) / 1024);
  err.dateizeit = dateizeitArt(file, auswahlZeit);
  err.msSeitAuswahl = msSeit(auswahlZeit);
  return err;
}

/** Zeit zwischen Dateiauswahl und Leseversuch — eine der Vermutungen zum
   Lesefehler ist, dass die Berechtigung auf die Datei zwischen Auswahl und
   Lesen verfaellt. Ohne Zeitstempel bleibt das eine Vermutung.
   @param {number|null|undefined} auswahlZeit */
function msSeit(auswahlZeit) {
  return typeof auswahlZeit === "number" && auswahlZeit > 0 ? Math.max(0, Math.round(Date.now() - auswahlZeit)) : null;
}

/* DATEIZEIT (09.10.2026): Welche Art Zeitangabe hat der Browser zu dieser
   Datei? Gemessen am Android-Pruefgeraet mit Chromium 157: Auf Android 15
   oeffnet die Auswahl das Foto-Fenster des Systems; die Datei traegt dann den
   Augenblick ihrer (ersten) Auswahl als Zeit, und Chromium las sie immer. Auf
   Android 10 oeffnet Chromium ein eigenes Foto-Fenster; die Datei traegt ihre
   echte Aenderungszeit, und aendert die sich zwischen Auswahl und Lesen,
   verweigert Chromium die Datei mit `NotReadableError` — dasselbe bei einer
   Galerie-App als Quelle. Das Stichwort sagt, welche Art Zeit vorlag:
   "keine" = die Zeit liegt im Augenblick der Auswahl, "sekunden" oder
   "millisekunden" = eine andere Zeit, so genau. Uebertragen wird nur dieses
   Wort — kein Datum, kein Alter des Fotos. Unschaerfe: Ein Foto, das in den
   zwei Sekunden um die Auswahl gespeichert wurde, zaehlt als "keine"; wird
   dieselbe Datei im Foto-Fenster des Systems erneut gewaehlt, kommt
   "millisekunden". Exportiert fuer Tests. */
const DATEIZEIT_NAEHE_MS = 2000;
/** @param {File|null|undefined} file
 * @param {number|null|undefined} auswahlZeit */
export function dateizeitArt(file, auswahlZeit) {
  const zeit = file ? file.lastModified : null;
  if (typeof zeit !== "number" || !Number.isFinite(zeit)) return "unbekannt";
  if (typeof auswahlZeit !== "number" || !(auswahlZeit > 0)) return "unbekannt";
  if (Math.abs(auswahlZeit - zeit) < DATEIZEIT_NAEHE_MS) return "keine";
  return zeit % 1000 === 0 ? "sekunden" : "millisekunden";
}

/* ZEITSPRUNG (09.10.2026): Wird dieselbe Datei zweimal hintereinander gewaehlt
   — nach einem Lesefehler tun Kinder genau das —, sagt der Vergleich der zwei
   Zeitangaben, ob sich die Zeit der Datei auf diesem Geraet von selbst
   aendert. Das ist die offene Frage hinter dem Lesefehler: Am Pruefgeraet
   blieb die Zeit zwischen zwei Auswahlen gleich. Verglichen wird im Browser
   (Name und Groesse der Datei bleiben hier); uebertragen wird nur das Wort:
   "neu" (andere Datei als zuvor oder erste Auswahl), "gleich", "bis-2s",
   "stunden" (ganze Stunden, wie bei einer verschobenen Zeitzone) oder
   "anders". Exportiert fuer Tests. */
const STUNDE_MS = 3600000;
/** @param {Dateikennung|null} vorige
 * @param {Dateikennung|null} file */
export function zeitsprungArt(vorige, file) {
  if (!vorige || !file || vorige.name !== file.name || vorige.size !== file.size) return "neu";
  const sprung = Math.abs(file.lastModified - vorige.lastModified);
  if (!Number.isFinite(sprung)) return "neu";
  if (sprung === 0) return "gleich";
  if (sprung < DATEIZEIT_NAEHE_MS) return "bis-2s";
  const rest = sprung % STUNDE_MS;
  if (rest < DATEIZEIT_NAEHE_MS || STUNDE_MS - rest < DATEIZEIT_NAEHE_MS) return "stunden";
  return "anders";
}

/** Liest ueber den aelteren FileReader-Weg statt ueber file.arrayBuffer().
   Ergebnis als kurzes Stichwort: "ok:<KB>" oder der Fehlername. Kein
   Dateiname, kein Inhalt.
   @param {File} file
   @returns {Promise<Leseergebnis>} */
function zweiterLeseweg(file) {
  return new Promise((resolve) => {
    try {
      if (typeof FileReader !== "function") return resolve({ bytes: null, ergebnis: "kein-filereader" });
      const leser = new FileReader();
      leser.onload = () =>
        resolve({
          bytes: /** @type {ArrayBuffer|null} */ (leser.result),
          ergebnis:
            "ok:" +
            Math.round(((leser.result && /** @type {ArrayBuffer} */ (leser.result).byteLength) || 0) / 1024) +
            "kb",
        });
      leser.onerror = () => resolve({ bytes: null, ergebnis: (leser.error && leser.error.name) || "ReadError" });
      leser.readAsArrayBuffer(file);
    } catch (err) {
      resolve({ bytes: null, ergebnis: /** @type {string} */ (err && /** @type {Error} */ (err).name) || "ReadError" });
    }
  });
}

/** Liest nur den Anfang der Datei. Ergebnis als Stichwort: "ok", "leer" (null
   Bytes) oder der Fehlername, hoechstens 40 Zeichen. Kein Inhalt verlaesst
   diese Funktion.
   @param {File} file */
async function kopfLesetest(file) {
  try {
    const kopf = await file.slice(0, 16).arrayBuffer();
    return kopf && kopf.byteLength > 0 ? "ok" : "leer";
  } catch (err) {
    return String((err && /** @type {Error} */ (err).name) || "ReadError").slice(0, 40);
  }
}

/** GPS nur, wenn beide Werte echte Koordinaten sind.
   BELEG (Fehlererfassung 05.09.2026, viermal Android): Die EXIF-Bibliothek
   lieferte NaN fuer Breite und Laenge — das Foto trug GPS-Felder, aus denen
   sich keine Zahl machen liess. Die Pruefung "ist nicht null" liess NaN
   durch (NaN ist nicht null), und Leaflet brach mit "Invalid LatLng object:
   (NaN, NaN)" ab: Die Karte fehlte, vier Fehlermeldungen gingen an den
   Server. Jetzt gilt: keine Zahl, unendlich oder ausserhalb des
   Wertebereichs heisst kein GPS — genau wie bei einem Foto ohne Ortsangabe.
   Exportiert fuer Tests.
   @param {Record<string, unknown>|null|undefined} tags
   @returns {Koordinaten|null} */
export function gpsAusTags(tags) {
  if (!tags) return null;
  const { latitude, longitude } = tags;
  if (typeof latitude !== "number" || typeof longitude !== "number") return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

/** Oeffnet die Bytes als Bildquelle fuer den Canvas: ein Image-Element, wenn
   der Browser das Format kennt; sonst bei HEIC ein Canvas aus dem eigenen
   Dekoder. Alles andere bleibt ein Dekodierfehler mit Diagnose.
   @param {Uint8Array<ArrayBuffer>} bytes
   @param {File} file
   @param {number|null|undefined} auswahlZeit
   @returns {Promise<HTMLImageElement|HTMLCanvasElement>} */
async function bildQuelle(bytes, file, auswahlZeit) {
  /** @type {HTMLImageElement|null} */
  const nativ = await new Promise((resolve) => {
    const blob = new Blob([bytes], { type: file.type || "image/jpeg" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.src = url;
  });
  if (nativ) return nativ;
  const format = sniffFormat(bytes);
  if (format === "heic") {
    try {
      return await heicZuCanvas(bytes);
    } catch (err) {
      /** @type {Fotofehler} */ (err).fileFormat = format;
      /** @type {Fotofehler} */ (err).fileSizeKb = Math.round((file.size || 0) / 1024);
      /** @type {Fotofehler} */ (err).msSeitAuswahl = msSeit(auswahlZeit);
      throw err;
    }
  }
  /* Diagnose: festhalten, welche Formatklasse der Browser nicht oeffnen konnte. */
  const err = /** @type {Fotofehler} */ (new Error("image_decode_failed"));
  err.fileFormat = format;
  err.errorDetail = "decode";
  err.fileSizeKb = Math.round((file.size || 0) / 1024);
  err.msSeitAuswahl = msSeit(auswahlZeit);
  throw err;
}

/** Verkleinern und kodieren — unveraendert der Weg, den jedes Foto nimmt.
 * @param {HTMLImageElement|HTMLCanvasElement} quelle */
function verkleinernUndKodieren(quelle) {
  const MAX_DIM = 1280;
  let { width, height } = quelle;
  if (width > MAX_DIM || height > MAX_DIM) {
    const scale = MAX_DIM / Math.max(width, height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    /* BUG-2026-08-20-37: Auch hier die Flaeche freigeben. Der Browser gibt
       keinen Zeichen-Kontext her, wenn der Speicher fuer Zeichenflaechen
       knapp ist — bliebe die eben angelegte Flaeche belegt, scheiterte das
       naechste Foto erst recht (Begruendung der Freigabe: siehe unten,
       BUG-2026-08-19-01 Teil 2). */
    canvas.width = 0;
    canvas.height = 0;
    const err = /** @type {Fotofehler} */ (new Error("image_decode_failed"));
    err.errorDetail = "canvas";
    throw err;
  }
  /* Hochwertiges Resampling beim Verkleinern — sonst verschmiert der Canvas
     feine Details (Hautstruktur, feine Linien), die die KI fuer die
     Altersschaetzung braucht. */
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(quelle, 0, 0, width, height);

  /* BUG-2026-08-19-01, Teil 1 von 2: Wir nehmen, was herauskam.
     Bis hierher wurde das Ergebnis als JPEG AUSGEGEBEN und in api.js auch
     so ANGEKUENDIGT. Am 19.08. lieferte ein iPhone beim zweiten Bild
     derselben Sitzung PNG — die Ankuendigung war damit gelogen, und die
     inhaltliche Pruefung des Servers (SEC-2026-08-12-19) wies zu Recht mit
     400 ab. Fuer den Menschen davor: "die Seite funktioniert nicht".

     `toDataURL` darf laut Norm auf PNG zurueckfallen, wenn der gewuenschte
     Typ nicht geliefert werden kann. Statt zu raten, WARUM ein fremder
     Browser das tut, lesen wir den Typ aus dem Ergebnis ab. Der Server
     erlaubt PNG ohnehin (ALLOWED_MIME) und prueft weiterhin den Inhalt —
     diese Aenderung schwaecht also nichts ab, sie hoert nur auf zu
     behaupten. */
  const datenUrl = canvas.toDataURL("image/jpeg", 0.82);
  const typ = /^data:([^;,]+)/.exec(datenUrl);

  /* BUG-2026-08-19-01, Teil 2 von 2: den Canvas freigeben.
     Der Fehler trat beim ZWEITEN Bild derselben Sitzung auf, nicht beim
     ersten. iOS Safari raeumt Canvas-Speicher nicht sofort ab; ist die
     Obergrenze erreicht, misslingt die JPEG-Kodierung und der Browser
     faellt zurueck. Ein Canvas auf 0x0 zu setzen ist der uebliche Weg, den
     Speicher sofort freizugeben — er kostet nichts und nimmt der Ursache
     die Grundlage, unabhaengig davon, ob sie genau so aussieht. */
  canvas.width = 0;
  canvas.height = 0;

  return {
    base64: datenUrl.split(",")[1] || "",
    mimeType: typ ? typ[1] : "image/jpeg",
  };
}

/* Liest das gewaehlte Foto in den Speicher (mit allen Ersatzwegen, siehe
   readFileBytes). Eigene Ausfuhr, damit app.js gleich bei der Auswahl lesen
   kann — VOR jedem anderen Zugriff auf die Datei (Groesse, Zeit, Vorschau):
   Am Pruefgeraet scheiterte der Ausweichweg 3 von 3, wenn die Seite Groesse
   und Zeit schon vorher abgefragt hatte.
   P1-K03: Ein Foto, das nur in der Cloud liegt, liefert manches Geraet nie, und
   das ohne Fehler. Nach der Frist gilt es als nicht lesbar. Zwei Minuten, weil
   das Laden im Schul-WLAN dauern darf (25 MB bei 2 Mbit/s: gut 100 s). */
const LESE_FRIST_MS = 120000;
/** @param {File} file
 * @param {number|null} auswahlZeit
 * @returns {Promise<ArrayBuffer>} */
export function leseFoto(file, auswahlZeit) {
  const stand = { aufgegeben: false };
  return mitFrist(readFileBytes(file, auswahlZeit, stand), LESE_FRIST_MS, () => {
    stand.aufgegeben = true;
    return lesefehler(file, auswahlZeit, "Zeitgrenze");
  });
}

/** EXIF im Browser parsen — GPS bleibt lokal, nur Kamera-Daten an Server: `exif`
 * traegt hoechstens Hersteller und Modell, Ort und Zeit stehen daneben.
 * @param {ArrayBuffer} buffer
 * @returns {Promise<Pick<Aufbereitung, "exif"|"dateTimeOriginal"|"gps">>} */
async function zusatzdatenLesen(buffer) {
  /** @type {Kameradaten} */
  const exif = {};
  let gps = null;
  let dateTimeOriginal = null;
  try {
    const tags = await exifr.parse(buffer, { gps: true, silentErrors: true });
    if (tags) {
      if (tags.Make) exif.make = String(tags.Make).trim();
      if (tags.Model) exif.model = String(tags.Model).trim();
      /* SEC-002: dateTimeOriginal bleibt im Browser — wird NICHT an den Server gesendet.
         Client injiziert es nach der Analyse selbst in die Response-Daten. */
      if (tags.DateTimeOriginal) {
        dateTimeOriginal =
          tags.DateTimeOriginal instanceof Date ? tags.DateTimeOriginal.toISOString() : String(tags.DateTimeOriginal);
      }
      gps = gpsAusTags(tags);
    }
  } catch (_) {
    /* EXIF parse failed — continue without */
  }
  return { exif, dateTimeOriginal, gps };
}

/** @param {File} file
 * @param {{ bytes?: ArrayBuffer, auswahlZeit?: number|null }} [optionen]
 * @returns {Promise<Aufbereitung>} */
export async function prepareImage(file, optionen = {}) {
  const buffer = optionen.bytes || (await readFileBytes(file, optionen.auswahlZeit));
  const bytes = new Uint8Array(buffer);
  const { exif, dateTimeOriginal, gps } = await zusatzdatenLesen(buffer);

  /* Bild oeffnen — aus der In-Memory-Kopie, nicht aus der Datei-Referenz
     (siehe readFileBytes). Zuerst der Browser selbst; kann er das Format nicht
     und es ist HEIC, uebernimmt der eigene Dekoder (heic.js, 08.09.2026). */
  const quelle = await bildQuelle(bytes, file, optionen.auswahlZeit);
  let bild;
  try {
    bild = verkleinernUndKodieren(quelle);
  } catch (err) {
    /* Dieselben Diagnosefelder wie beim Oeffnen (bildQuelle): Formatklasse,
       Groesse, Zeit seit der Auswahl — nichts aus dem Inhalt. */
    if (err && /** @type {Fotofehler} */ (err).fileFormat === undefined) {
      /** @type {Fotofehler} */ (err).fileFormat = sniffFormat(bytes);
      /** @type {Fotofehler} */ (err).fileSizeKb = Math.round((file.size || 0) / 1024);
      /** @type {Fotofehler} */ (err).msSeitAuswahl = msSeit(optionen.auswahlZeit);
    }
    throw err;
  } finally {
    /* BUG-2026-08-20-37, Erfolgsweg: Kam die Quelle aus dem eigenen
       HEIC-Dekoder, ist sie eine Zeichenflaeche in Originalgroesse (bei einem
       Handyfoto rund 12 Megapixel). Nach dem Verkleinern braucht sie niemand
       mehr — freigeben, ob es geklappt hat oder nicht (Begruendung der
       Freigabe: BUG-2026-08-19-01 Teil 2, oben). Ein Bild, das der Browser
       selbst geoeffnet hat, ist keine Zeichenflaeche und bleibt unberuehrt. */
    if (quelle && typeof (/** @type {HTMLCanvasElement} */ (quelle).getContext) === "function") {
      quelle.width = 0;
      quelle.height = 0;
    }
  }

  /* Der Dateiname folgt dem Typ. Ein PNG "upload.jpg" zu nennen waere dieselbe
     Unwahrheit eine Ebene tiefer — sie faellt nur nicht auf, weil der Server
     den Namen nicht prueft. Kein Grund, ihn falsch zu setzen. */
  const endung = { "image/png": "png", "image/webp": "webp", "image/gif": "gif" }[bild.mimeType] || "jpg";

  return {
    imageBase64: bild.base64,
    mimeType: bild.mimeType,
    dateiname: `upload.${endung}`,
    exif,
    dateTimeOriginal,
    gps,
  };
}
