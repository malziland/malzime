"use strict";

/**
 * handle-enqueue.js — POST /enqueue (Queue-Architektur v2.0).
 *
 * Annahme-Endpoint der Queue — seit v2.10 der einzige Upload-Weg. Validiert
 * die Anfrage (Method, Maintenance, Rate-Limit, Body-Größe, Honeypot, MIME,
 * Magic-Bytes, Warteschlangen-Tiefe, Stundenlimit), erzeugt ein Job-Dokument,
 * legt das Bild kurz ab und reiht den Job in Cloud Tasks ein. Antwortet SOFORT
 * mit der `jobId` — die eigentliche Mistral-Pipeline läuft asynchron im
 * Worker `processJob`.
 *
 * Public erreichbar. Honeypot und Zeitmessung sind Browser-Heuristiken und
 * halten einen Aufruf per curl nicht auf — die tragenden Bremsen sind das
 * IP-Rate-Limit, die Body-Größe, die Warteschlangen-Tiefe und das Stundenlimit.
 */

const crypto = require("crypto");
const { ALLOWED_MIME, MAX_UPLOAD_BYTES } = require("./config");
const { geltendeWerte } = require("./betriebsprofil");
/* Die Einlassgrenze, die jetzt gilt — gerechnet an der einen gemeinsamen Stelle
   fuer Einlass und Wartezeit-Ansage (warteschlangen-rechnung.js). */
const { einlassgrenzeFuer } = require("./warteschlangen-rechnung");
const aktuelleEinlassgrenze = async () => einlassgrenzeFuer((await geltendeWerte()).werte);
const { getClientIp, checkRateLimit } = require("./middleware");
const { parseMultipart, parseJsonBody } = require("./upload");
const { resolveLanguage } = require("./i18n");
const { checkAndIncrement, limitGemeldet, getMaintenanceStatus } = require("./counter");
const { notifyLimitReached } = require("./notify");
const { ALLOWED_ORIGINS } = require("./domains");
const { createJob, countQueuedJobs, meldeGescheiterteAnalyse } = require("./jobs");
const { neuerBildPfad } = require("./queue-storage");
const { zaehleAbweisung } = require("./statistik");
/* Dasselbe Foto nur einmal, und die zweite Haelfte des Einlasses. */
const { feldAus, festeNummerAus, wiederholungBeantwortet, zweiterVersuchVerloren } = require("./einreichung");
const { einlassAbschliessen, einlassZuruecknehmen, SCHLANGE_VOLL } = require("./einreichung");

/**
 * Magic-Byte-Erkennung — prüft den echten Datei-Inhalt gegen den vom Client
 * behaupteten MIME-Typ. Gibt den erkannten MIME-Typ zurück oder null.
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

/* Whitelist-Sanitisierung der Kamera-Metadaten — nur make/model, je 100 Zeichen.
   GPS und dateTimeOriginal bleiben client-seitig (unverändert zur Architektur). */
function sanitizeExif(raw) {
  const safe = {};
  if (raw && typeof raw === "object") {
    if (typeof raw.make === "string") safe.make = raw.make.slice(0, 100);
    if (typeof raw.model === "string") safe.model = raw.model.slice(0, 100);
  }
  return safe;
}

/* JEDE ABWEISUNG ZAEHLT (16.10.2026, statistik.js), mit festem Grund und VOR
   der Antwort (was danach laeuft, kommt vielleicht nie an); begrenzt
   abgewartet, wirft nie, meist nur gesammelt. Die Antwort bleibt dieselbe. */
async function abweisen(res, grund, status, rumpf) {
  await zaehleAbweisung(grund);
  res.status(status).json(rumpf);
}
const grundNachStatus = (status) => (status >= 500 ? "unerwartet" : "ungueltig"); /* 4xx: Eingabe */

/* Die Zufallsnummer des Browsers, nur in ihrem festen Format — sonst null. */
const gueltigeTraceId = (roh) => (typeof roh === "string" && /^[a-zA-Z0-9_-]{1,50}$/.test(roh) ? roh : null);

async function handleEnqueue(req, res, secrets) {
  /* Die Einlassgrenze wird in der Vorpruefung ermittelt und von der zweiten
     Stufe nach dem Anlegen wieder gebraucht; `null` heisst dort "nicht
     ermittelbar, Stufe ueberspringen". Bewusst GANZ AUSSEN deklariert. */
  let einlassgrenze = null;
  const requestId = Math.random().toString(36).slice(2, 10);
  let traceId = null;
  try {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    /* Kill-Switch: Maintenance-Modus (30s Cache, fail-open) */
    const maintenance = await getMaintenanceStatus();
    if (maintenance.enabled) {
      await abweisen(res, "wartung", 503, { maintenance: true, message: maintenance.message });
      return;
    }

    const ip = getClientIp(req);
    const { werte: grenzwerte } = await geltendeWerte().catch(() => ({ werte: null }));

    /* BEFUND 01.09.2026 (Simulation im Emulator): Ohne Einstellungssatz warf
       `checkRateLimit` eine Zeile weiter unten ("adressLimit fehlt") — und der
       Einlass antwortete mit HTTP 500 "unknown_error". Das Kind sah damit
       wieder die falsche Meldung, obwohl der freundliche 503-Riegel weiter
       unten seit heute genau dafuer da ist: Er kam nie dran.
       Gefunden hat es kein Test, sondern ein Durchgang durch die laufende
       Anwendung — die Tests rufen handle-enqueue direkt auf und ueberspringen
       die Middleware davor.
       Der Riegel steht jetzt VOR jeder Pruefung, die Satzwerte braucht. */
    if (!grenzwerte) {
      console.log(JSON.stringify({ requestId, warning: "kein-einstellungssatz", stelle: "vor-ratenbegrenzung" }));
      await abweisen(res, "satzFehlt", 503, {
        blocked: "configMissing",
        retryAfterSeconds: 300,
      });
      return;
    }

    if (!checkRateLimit(ip, grenzwerte?.adressLimit, grenzwerte?.adressfensterMs)) {
      await abweisen(res, "adresslimit", 429, { error: "Rate limit exceeded" });
      return;
    }

    /* SEC-2026-08-13-B — EHRLICHE FASSUNG (korrigiert SEC-002 vom 2026-08-10):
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
       gedeckelt und in docs/SECURITY-MODEL.md als bewusste Abwägung festgehalten. */
    const gemeldeteLaenge = Number(req.headers["content-length"] || 0);
    const MAX_BODY_BYTES = Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 64 * 1024;
    if (gemeldeteLaenge > MAX_BODY_BYTES) {
      console.log(JSON.stringify({ requestId, warning: "body-too-large", bytes: gemeldeteLaenge }));
      await abweisen(res, "zuGross", 413, { error: "File too large" });
      return;
    }

    /* Bot-Heuristik: Requests ohne Browser-Origin nur observieren, nicht blocken. */
    const origin = req.headers["origin"] || "";
    const referer = req.headers["referer"] || "";
    if (!ALLOWED_ORIGINS.some((o) => origin.startsWith(o) || referer.startsWith(o))) {
      console.log(JSON.stringify({ requestId, warning: "no-browser-origin" }));
    }

    /* ── Body parsen (JSON mit imageBase64 oder Multipart) ── */
    let file = null;
    let exif = {};
    let fields = null;
    const jsonBody = parseJsonBody(req);
    if (jsonBody && jsonBody.imageBase64) {
      const b64 = String(jsonBody.imageBase64);
      if (/[^A-Za-z0-9+/=\s]/.test(b64.slice(0, 256))) {
        await abweisen(res, "ungueltig", 400, { error: "Invalid image data" });
        return;
      }
      if (Math.ceil((b64.length * 3) / 4) > MAX_UPLOAD_BYTES) {
        await abweisen(res, "zuGross", 413, { error: "File too large" });
        return;
      }
      const buffer = Buffer.from(b64, "base64");
      file = { buffer, mimeType: jsonBody.mimeType || "image/jpeg", size: buffer.length };
      exif = sanitizeExif(jsonBody.exif);
    } else if (!jsonBody) {
      const parsed = await parseMultipart(req);
      file = parsed.file;
      fields = parsed.fields;
    }

    /* i18n + Trace-ID. Die Zufallsnummer des Browsers steht in der Antwort-Kopfzeile
       und in den Fehlerzeilen dieses Aufrufs, NICHT im Auftrag (PRIV-2026-10-03-39). */
    const lang = resolveLanguage(feldAus(jsonBody, fields, "lang"));
    traceId = gueltigeTraceId(feldAus(jsonBody, fields, "traceId"));
    if (traceId) res.setHeader("X-Trace-Id", traceId);

    /* Honeypot */
    if (feldAus(jsonBody, fields, "website")) {
      await abweisen(res, "honeypot", 403, { error: "Forbidden" });
      return;
    }

    /* ── Validierung ── */
    if (!file || !file.buffer) {
      await abweisen(res, "ungueltig", 400, { error: "Missing image" });
      return;
    }
    if (!file.mimeType || !ALLOWED_MIME.includes(file.mimeType)) {
      await abweisen(res, "ungueltig", 400, { error: "Invalid file type. Allowed: JPEG, PNG, WEBP, GIF" });
      return;
    }
    /* SEC-2026-08-12-19: Der erkannte Typ wurde bisher nur auf "ueberhaupt ein
       Bild" geprueft und dann weggeworfen. Ein GIF mit der Behauptung
       `image/jpeg` kam durch — die Behauptung des Aufrufers reiste danach
       ungeprueft weiter, bis in die Daten-URL an die KI. Jetzt entscheidet der
       Inhalt, nicht die Behauptung. Fuer das eigene Frontend aendert sich
       nichts: Es erzeugt jedes Bild ueber den Canvas neu und schickt darum immer
       echtes JPEG (public/js/exif.js, toDataURL("image/jpeg")). */
    const erkannterTyp = detectImageType(file.buffer);
    if (!erkannterTyp) {
      await abweisen(res, "ungueltig", 400, { error: "Invalid image data" });
      return;
    }
    if (erkannterTyp !== file.mimeType) {
      console.log(
        JSON.stringify({
          requestId,
          warning: "mime-mismatch",
          behauptet: file.mimeType,
          erkannt: erkannterTyp,
        })
      );
      await abweisen(res, "ungueltig", 400, { error: "Invalid file type. Allowed: JPEG, PNG, WEBP, GIF" });
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      await abweisen(res, "zuGross", 413, { error: "File too large" });
      return;
    }

    const festeNummer = festeNummerAus(jsonBody, fields); /* VOR Einlassgrenze und Stundenlimit */
    /* Fuehrt einen Auftrag zu Ende, den ein frueherer Versuch desselben Fotos
       angelegt, aber nicht eingereiht hat (einreichung.js). Er ist schon gezaehlt. */
    const weiterfuehren = async (job) =>
      einlassAbschliessen(res, {
        jobId: job.id,
        resultToken: job.resultToken,
        imagePath: job.imagePath,
        stempel: job.zaehlerStempel,
        einlassgrenze: await aktuelleEinlassgrenze().catch(() => null),
        file,
        requestId,
        traceId,
      });
    if (await wiederholungBeantwortet(res, festeNummer, requestId, weiterfuehren)) return;

    /* ── Einlassgrenze, erster Blick ──
       Nur die Grenze holen. Die eigentliche Entscheidung faellt weiter unten,
       NACH dem Anlegen — dort ist sie exakt und kostet keine Sperre.

       WARUM NICHT HIER (BUG-2026-08-30-14, zweiter Anlauf):
       Zwischenzeitlich stand hier eine atomare Reservierung ueber ein
       Zaehler-Dokument in einer Transaktion. Sie loeste den Wettlauf sauber —
       und erzeugte ein schlimmeres Problem: Ein einzelnes Firestore-Dokument
       vertraegt etwa einen Schreibvorgang pro Sekunde. Bei 170 gleichzeitigen
       Anfragen entstanden 373 Sperr-Konflikte, einzelne Anfragen hingen
       SECHZIG SEKUNDEN, und 94 von 170 Verbindungen rissen ab.

       Die Positionspruefung unten hat das Problem nicht: Sie zaehlt nur und
       schreibt nichts Gemeinsames. Damit ist sie exakt UND schnell. */
    try {
      einlassgrenze = await aktuelleEinlassgrenze();

      /* VORPRUEFUNG — grob, aber billig und OHNE Sperre.
         Sie faengt den Normalfall ab, BEVOR ein Bild gespeichert oder ein
         Stunden-Platz gezogen wird. Das ist nicht nur schneller, sondern auch
         eine Datenschutzfrage: Ein Foto, das nie analysiert wird, soll auch
         nie auf unserem Speicher liegen.

         Sie ist NICHT exakt — zwischen Zaehlen und Anlegen koennen andere
         dazukommen. Genau dafuer gibt es die Nachpruefung weiter unten, die
         die Grenze exakt haelt. Zusammen: schnell im Normalfall, exakt an der
         Grenze. */
      /* BEFUND 01.09.2026 (Runde 7, K-6): Der 503-Block fuer "kein
         Einstellungssatz" stand UNTER diesem Aufruf und im selben try. Wirft
         countQueuedJobs (Zeitgrenze, Firestore-Stoerung), wird er
         uebersprungen — der Auftrag laeuft weiter, das Bild wird gespeichert
         und eingereiht, obwohl ohne Satz keine Analyse laufen kann. Gemessen:
         HTTP 200, Job angelegt, Bild im Speicher.
         Er braucht die Zaehlung nicht und steht deshalb jetzt davor. */
      if (einlassgrenze === 0) {
        console.log(JSON.stringify({ requestId, warning: "kein-einstellungssatz" }));
        await abweisen(res, "satzFehlt", 503, {
          blocked: "configMissing",
          retryAfterSeconds: 300,
          message: "Bei uns stimmt gerade eine Einstellung nicht — bitte in ein paar Minuten nochmal.",
        });
        return;
      }

      const schonWartend = await countQueuedJobs();
      if (einlassgrenze > 0 && schonWartend >= einlassgrenze) {
        console.log(
          JSON.stringify({ requestId, warning: "queue-too-deep", wartende: schonWartend, grenze: einlassgrenze })
        );
        await abweisen(res, "schlangeVoll", 429, SCHLANGE_VOLL);
        return;
      }
    } catch (err) {
      console.log(JSON.stringify({ requestId, warning: "einlassgrenze-nicht-ermittelbar", error: err.message }));
    }

    /* ── Globales Stundenlimit (Firestore-Zähler) ──
       Erst NACH Honeypot/Validierung zählen, damit ungültige Requests
       das Budget nicht aufbrauchen. */
    const counter = await checkAndIncrement();
    if (counter.justReached) {
      /* Abgewartet, hoechstens 2 s und nur bei der EINEN Anfrage, die sie
         reserviert hat (counter.js, "AM ZUSTAND"): Die Nachricht ist das Signal
         fuer den Boost — neben der Antwort her konnte sie ausbleiben, sobald die
         Antwort draussen war. Erst nach dem Versand gilt sie als gemeldet;
         scheitert er (`false` oder Fehler), versucht es ein spaeterer Upload. */
      const push = Promise.resolve(
        notifyLimitReached({
          ntfyUrl: secrets.ntfyUrl.value(),
          ntfyTopic: secrets.ntfyTopic.value(),
          adminSecret: secrets.adminSecret.value(),
          count: counter.count,
          limit: counter.limit,
        })
      )
        .then((versandt) => (versandt === false ? null : limitGemeldet(counter.limit)))
        .catch((err) => console.log(JSON.stringify({ warning: "ntfy-error", error: err.message })));
      await Promise.race([push, new Promise((fertig) => setTimeout(fertig, 2000).unref())]);
    }
    if (!counter.allowed) {
      /* Der Auftrag kommt nicht zustande; angelegt wurde noch nichts. */
      await abweisen(res, "stundenlimit", 429, {
        blocked: "limit",
        retryAfterSeconds: counter.retryAfterSeconds,
        message: "Stundenlimit erreicht",
      });
      return;
    }

    /* ── Job anlegen → Bild ablegen → in Cloud Tasks einreihen ── */
    /* PRIV-003: Abhol-Ticket fürs Ergebnis — nur dieser Browser bekommt es von
       job-status zurück (zweites Schloss zusätzlich zur unerratbaren jobId). */
    const resultToken = crypto.randomUUID();
    /* PRIV-2026-10-03-28: ERST der Auftrag, DANN das Foto. Der Pfad steht vorab
       fest und im Auftrag. Endet der Einlass zwischen den zwei Schritten, liegt
       hoechstens ein Auftrag ohne Foto da — nie ein Foto, das kein Auftrag
       kennt. Den Auftrag raeumt der Aufraeumdienst nach der Karenz ab (dieser
       Browser hat nie eine Kennung bekommen und fragt nie nach) und loescht
       ueber den Pfad, was dort liegt. */
    const imagePath = neuerBildPfad(file.mimeType);
    let jobId;
    try {
      /* Die Marke des Einlasses reist mit dem Auftrag: fuer den Nachtrag im
         Worker und fuer eine Freigabe, die genau diesen Eintrag trifft
         (counter.js, "GENAU EINMAL IM FENSTER"). */
      jobId = await createJob({
        lang,
        imagePath,
        exif,
        resultToken,
        zaehlerStempel: counter.stempel,
        zaehlerNachtrag: counter.nachtragNoetig === true,
        jobId: festeNummer,
      });
    } catch (err) {
      const lage = { festeNummer, stempel: counter.stempel, requestId, weiterfuehren };
      if (await zweiterVersuchVerloren(res, err, lage)) return; /* dasselbe Foto, schon angelegt */
      /* Der Stunden-Slot ist hier schon gezogen, aber es entsteht nie eine
         Analyse — das Kind sieht "ueberlastet". */
      console.log(JSON.stringify({ requestId, traceId, warning: "store-or-create-failed", error: err.message }));
      await einlassZuruecknehmen({ jobId: null, grund: "store_failed", stempel: counter.stempel, imagePath: null });
      res.status(503).json({ error: "Queue unavailable", code: "store_failed" });
      return;
    }

    /* Foto speichern, zweite Stufe der Einlassgrenze, einreihen, antworten. */
    await einlassAbschliessen(res, {
      jobId,
      resultToken,
      imagePath,
      stempel: counter.stempel,
      einlassgrenze,
      file,
      requestId,
      traceId,
    });
  } catch (err) {
    const status = err.status || 500;
    const code = err.code || "unknown_error";
    /* Der unerwartete Fehlerweg. Er hat nichts zurueckzugeben: Jeder Schritt,
       der etwas anlegt (Stunden-Slot, Bild, Auftrag), raeumt in seinem eigenen
       Fehlerzweig oben hinter sich auf; was danach noch scheitern kann, ist die
       Antwort selbst. Ein Auftrag, der trotzdem liegen bliebe, faellt dem
       Reaper zu (Herzschlag-Frist), weil dieser Browser nie eine jobId erhielt
       und darum nie pollt. */
    console.log(JSON.stringify({ requestId, traceId, status: "error", code, error: err.message }));
    if (status >= 500) meldeGescheiterteAnalyse("enqueue_unerwartet"); /* 4xx = Eingabefehler, keine Nachricht */
    await abweisen(res, grundNachStatus(status), status, { error: "Enqueue failed", code });
  }
}

module.exports = {
  handleEnqueue,
  detectImageType,
  _aktuelleEinlassgrenze: aktuelleEinlassgrenze,
};
