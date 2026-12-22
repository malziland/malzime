"use strict";

/**
 * handle-enqueue.js — POST /enqueue (Queue-Architektur v2.0).
 *
 * Annahme-Endpoint der Queue — seit v2.10 der einzige Upload-Weg. Prueft
 * die Anfrage (Method, Maintenance, Rate-Limit, Body-Größe, Honeypot, MIME,
 * Magic-Bytes, Warteschlangen-Tiefe, Stundenlimit), erzeugt ein Job-Dokument,
 * legt das Bild kurz ab und reiht den Job in Cloud Tasks ein. Antwortet SOFORT
 * mit der `jobId` — die eigentliche Mistral-Pipeline läuft asynchron im
 * Worker `processJob`.
 *
 * Public erreichbar. Honeypot (hier geprueft) und Zeitmessung (nur im Browser,
 * api.js) halten einen Aufruf per curl nicht auf — die tragenden Bremsen sind das
 * IP-Rate-Limit, die Body-Größe, die Warteschlangen-Tiefe und das Stundenlimit.
 *
 * Hier steht der Ablauf (`nimmAn`) und jede Entscheidung, die an Betriebs-
 * werten, Zaehlern oder Auftraegen haengt. Was die Anfrage selbst enthaelt,
 * liest und prueft foto-pruefung.js; das Ende des Einlasses ab dem angelegten
 * Auftrag steht in einreichung.js.
 *
 * `lauf` ist die Kennung EINES Aufrufs: `requestId` (Server-Zufall) und, sobald
 * gelesen, `traceId` des Browsers fuer die Fehlerzeilen.
 */

const crypto = require("crypto");
const { geltendeWerte } = require("./betriebsprofil");
/* Die Einlassgrenze, die jetzt gilt — gerechnet an der einen gemeinsamen Stelle
   fuer Einlass und Wartezeit-Ansage (warteschlangen-rechnung.js). */
const { einlassgrenzeFuer } = require("./warteschlangen-rechnung");
const aktuelleEinlassgrenze = async () => einlassgrenzeFuer((await geltendeWerte()).werte);
const { getClientIp, checkRateLimit } = require("./middleware");
const { rumpfZuGross, leseAnfrage, pruefeFoto, detectImageType } = require("./foto-pruefung");
const { resolveLanguage } = require("./i18n");
const { checkAndIncrement, limitGemeldet, getMaintenanceStatus } = require("./counter");
const { notifyLimitReached } = require("./notify");
const { ALLOWED_ORIGINS } = require("./domains");
const { createJob, getJob, countQueuedJobs, meldeGescheiterteAnalyse } = require("./jobs");
const { neuerBildPfad } = require("./queue-storage");
const { zaehleAbweisung } = require("./statistik");
/* Dasselbe Foto nur einmal, und die zweite Haelfte des Einlasses. */
const { feldAus, festeNummerAus, wiederholungBeantwortet, zweiterVersuchVerloren } = require("./einreichung");
const { einlassAbschliessen, einlassZuruecknehmen, SCHLANGE_VOLL } = require("./einreichung");

/** JEDE ABWEISUNG ZAEHLT (16.10.2026, statistik.js), mit festem Grund und VOR
   der Antwort (was danach laeuft, kommt vielleicht nie an); begrenzt
   abgewartet, wirft nie, meist nur gesammelt. Die Antwort bleibt dieselbe.
   @param {Antwort} res
   @param {Abweisung} abweisung */
async function abweisen(res, { grund, status, rumpf }) {
  await zaehleAbweisung(grund);
  res.status(status).json(rumpf);
}
/** @param {number} status */
const grundNachStatus = (status) => (status >= 500 ? "unerwartet" : "ungueltig"); /* 4xx: Eingabe */

/** Die Zufallsnummer des Browsers, nur in ihrem festen Format — sonst null.
 * @param {unknown} roh */
const gueltigeTraceId = (roh) => (typeof roh === "string" && /^[a-zA-Z0-9_-]{1,50}$/.test(roh) ? roh : null);

const SATZ_FEHLT = {
  blocked: "configMissing",
  retryAfterSeconds: 300,
  message: "Bei uns stimmt gerade eine Einstellung nicht — bitte in ein paar Minuten nochmal.",
};

/** ── Vor dem Rumpf: Wartung, Einstellungssatz, Adresse, Groesse ──
   Liefert die Abweisung oder null. Diese Reihenfolge ist Absicht.
   @param {Anfrage} req
   @param {Einlasslauf} lauf
   @returns {Promise<Abweisung|null>} */
async function vorabAbweisung(req, { requestId }) {
  /* Kill-Switch: Maintenance-Modus (30s Cache, fail-open) */
  const maintenance = await getMaintenanceStatus();
  if (maintenance.enabled) {
    return { grund: "wartung", status: 503, rumpf: { maintenance: true, message: maintenance.message } };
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
    return { grund: "satzFehlt", status: 503, rumpf: { blocked: "configMissing", retryAfterSeconds: 300 } };
  }
  if (!checkRateLimit(ip, grenzwerte.adressLimit, grenzwerte.adressfensterMs)) {
    return { grund: "adresslimit", status: 429, rumpf: { error: "Rate limit exceeded" } };
  }
  return rumpfZuGross(req, requestId);
}

/** Bot-Heuristik: Requests ohne Browser-Origin nur observieren, nicht blocken.
 * @param {Anfrage} req
 * @param {Einlasslauf} lauf */
function vermerkeFremdeHerkunft(req, { requestId }) {
  const origin = req.headers["origin"] || "";
  const referer = req.headers["referer"] || "";
  if (!ALLOWED_ORIGINS.some((o) => origin.startsWith(o) || referer.startsWith(o))) {
    console.log(JSON.stringify({ requestId, warning: "no-browser-origin" }));
  }
}

/** ── Einlassgrenze, erster Blick ──
   VORPRUEFUNG — grob, aber billig und OHNE Sperre.
   Sie faengt den Normalfall ab, BEVOR ein Bild gespeichert oder ein
   Stunden-Platz gezogen wird. Das ist nicht nur schneller, sondern auch
   eine Datenschutzfrage: Ein Foto, das nie analysiert wird, soll auch
   nie auf unserem Speicher liegen.

   Sie ist NICHT exakt — zwischen Zaehlen und Anlegen koennen andere
   dazukommen. Genau dafuer gibt es die Nachpruefung NACH dem Anlegen
   (einreichung.js, standUndPlatz), die die Grenze exakt haelt. Zusammen:
   schnell im Normalfall, exakt an der Grenze.

   WARUM DIE ENTSCHEIDUNG NICHT HIER FAELLT (BUG-2026-08-30-14, zweiter Anlauf):
   Zwischenzeitlich stand hier eine atomare Reservierung ueber ein
   Zaehler-Dokument in einer Transaktion. Sie loeste den Wettlauf sauber —
   und erzeugte ein schlimmeres Problem: Ein einzelnes Firestore-Dokument
   vertraegt etwa einen Schreibvorgang pro Sekunde. Bei 170 gleichzeitigen
   Anfragen entstanden 373 Sperr-Konflikte, einzelne Anfragen hingen
   SECHZIG SEKUNDEN, und 94 von 170 Verbindungen rissen ab.
   Die Nachpruefung hat das Problem nicht: Sie zaehlt nur und schreibt
   nichts Gemeinsames. Damit ist sie exakt UND schnell.

   Nicht ermittelbar heisst durchlassen. War die Grenze selbst lesbar und nur
   das Zaehlen scheiterte, bekommt die Nachpruefung sie trotzdem.
   @param {Antwort} res
   @param {Einlasslauf} lauf
   @returns {Promise<{ abgewiesen: true, einlassgrenze?: undefined }|{ abgewiesen: false, einlassgrenze: number|null }>} */
async function ersterBlick(res, { requestId }) {
  let einlassgrenze = null;
  try {
    einlassgrenze = await aktuelleEinlassgrenze();

    /* BEFUND 01.09.2026 (Runde 7, K-6): Der 503-Block fuer "kein
       Einstellungssatz" stand UNTER diesem Aufruf und im selben try. Wirft
       countQueuedJobs (Zeitgrenze, Firestore-Stoerung), wird er
       uebersprungen — der Auftrag laeuft weiter, das Bild wird gespeichert
       und eingereiht, obwohl ohne Satz keine Analyse laufen kann. Gemessen:
       HTTP 200, Job angelegt, Bild im Speicher.
       Er braucht die Zaehlung nicht und steht deshalb jetzt davor. */
    if (einlassgrenze === 0) {
      console.log(JSON.stringify({ requestId, warning: "kein-einstellungssatz" }));
      await abweisen(res, { grund: "satzFehlt", status: 503, rumpf: SATZ_FEHLT });
      return { abgewiesen: true };
    }

    const schonWartend = await countQueuedJobs();
    if (einlassgrenze > 0 && schonWartend >= einlassgrenze) {
      console.log(
        JSON.stringify({ requestId, warning: "queue-too-deep", wartende: schonWartend, grenze: einlassgrenze })
      );
      await abweisen(res, { grund: "schlangeVoll", status: 429, rumpf: SCHLANGE_VOLL });
      return { abgewiesen: true };
    }
  } catch (err) {
    console.log(
      JSON.stringify({
        requestId,
        warning: "einlassgrenze-nicht-ermittelbar",
        error: /** @type {Fehler} */ (err).message,
      })
    );
  }
  return { abgewiesen: false, einlassgrenze };
}

/** Abgewartet, hoechstens 2 s und nur bei der EINEN Anfrage, die sie
   reserviert hat (counter.js, "AM ZUSTAND"): Die Nachricht ist das Signal
   fuer den Boost — neben der Antwort her konnte sie ausbleiben, sobald die
   Antwort draussen war. Erst nach dem Versand gilt sie als gemeldet;
   scheitert er (`false` oder Fehler), versucht es ein spaeterer Upload.
   Auch die Zugangswerte werden erst in der Kette gelesen: Wuerfe das Lesen,
   fiele nur die Nachricht aus, nicht der Einlass. (Vorsorge: Die Bibliothek
   liefert fuer einen fehlenden Wert heute eine leere Zeichenkette.)
   @param {Einlass} counter
   @param {Meldegeheimnisse} secrets */
async function meldeLimitErreicht(counter, secrets) {
  const push = Promise.resolve()
    .then(() =>
      notifyLimitReached({
        ntfyUrl: secrets.ntfyUrl.value(),
        ntfyTopic: secrets.ntfyTopic.value(),
        adminSecret: secrets.adminSecret.value(),
        count: counter.count,
        limit: counter.limit,
      })
    )
    .then((versandt) => (versandt === false ? null : limitGemeldet(/** @type {number} */ (counter.limit))))
    .catch((err) => console.log(JSON.stringify({ warning: "ntfy-error", error: err.message })));
  await Promise.race([push, new Promise((fertig) => setTimeout(fertig, 2000).unref())]);
}

/** ── Globales Stundenlimit (Firestore-Zähler) ──
   Erst NACH Honeypot/Validierung zählen, damit ungültige Requests
   das Budget nicht aufbrauchen.
   @param {Meldegeheimnisse} secrets */
async function zieheStundenplatz(secrets) {
  const counter = await checkAndIncrement();
  if (counter.justReached) await meldeLimitErreicht(counter, secrets);
  if (counter.allowed) return { counter };
  /* Der Auftrag kommt nicht zustande; angelegt wurde noch nichts. */
  const rumpf = {
    blocked: "limit",
    retryAfterSeconds: counter.retryAfterSeconds,
    message: "Stundenlimit erreicht",
  };
  return { abweisung: { grund: "stundenlimit", status: 429, rumpf } };
}

/** Die feste Nummer, wenn darunter der Auftrag DIESES Versuchs liegt (das
   Abhol-Ticket ist je Versuch neu), sonst null.
   @param {string|null} festeNummer
   @param {string} resultToken */
async function eigenerAuftrag(festeNummer, resultToken) {
  if (!festeNummer) return null;
  const lesen = () => getJob(festeNummer).catch(() => undefined);
  const job = (await lesen()) ?? (await lesen());
  return job && job.resultToken === resultToken ? festeNummer : null;
}

/** ── Job anlegen → Bild ablegen → in Cloud Tasks einreihen ──
 * @param {Antwort} res
 * @param {{ upload: Upload, counter: Einlass, einlassgrenze: number|null, festeNummer: string|null, weiterfuehren: Weiterfuehren, lauf: Einlasslauf }} angaben */
async function legeAnUndSchliesseAb(res, { upload, counter, einlassgrenze, festeNummer, weiterfuehren, lauf }) {
  const { requestId, traceId } = lauf;
  const { file, exif, lang } = upload;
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
    if (await zweiterVersuchVerloren(res, /** @type {Fehler} */ (err), lage))
      return; /* dasselbe Foto, schon angelegt */
    /* Der Stunden-Slot ist hier schon gezogen, aber es entsteht nie eine
       Analyse — das Kind sieht "ueberlastet". */
    console.log(
      JSON.stringify({
        requestId,
        traceId,
        warning: "store-or-create-failed",
        error: /** @type {Fehler} */ (err).message,
      })
    );
    /* Mit Fehler gemeldet und trotzdem geschrieben? Dann diesen Auftrag beenden,
       sonst fuehrte ihn eine Wiederholung ungezaehlt zu Ende (S2-K04). */
    const angelegt = await eigenerAuftrag(festeNummer, resultToken);
    await einlassZuruecknehmen({ jobId: angelegt, grund: "store_failed", stempel: counter.stempel, imagePath: null });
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
}

/* Fuehrt einen Auftrag zu Ende, den ein frueherer Versuch desselben Fotos
   angelegt, aber nicht eingereiht hat (einreichung.js). Er ist schon gezaehlt. */
const weiterfuehrenMit =
  (/** @type {Antwort} */ res, /** @type {Foto} */ file, /** @type {Einlasslauf} */ { requestId, traceId }) =>
  async (/** @type {Auftrag} */ job) =>
    einlassAbschliessen(res, {
      jobId: job.id,
      resultToken: job.resultToken,
      imagePath: /** @type {string} */ (job.imagePath),
      stempel: job.zaehlerStempel,
      einlassgrenze: await aktuelleEinlassgrenze().catch(() => null),
      file,
      requestId,
      traceId,
    });

/** Den Rumpf lesen und pruefen, was darin steht: Sprache und Zufallsnummer,
   Honigtopf, Foto. Liefert `{ abweisung }` oder `{ upload }`.
   @param {Anfrage} req
   @param {Antwort} res
   @param {Einlasslauf} lauf
   @returns {Promise<{ abweisung: Abweisung, upload?: undefined }|{ abweisung?: undefined, upload: Upload }>} */
async function nimmUploadEntgegen(req, res, lauf) {
  const { abweisung, file, exif, jsonBody, fields } = await leseAnfrage(req);
  if (abweisung) return { abweisung };

  /* i18n + Trace-ID. Die Zufallsnummer des Browsers steht in der Antwort-Kopfzeile
     und in den Fehlerzeilen dieses Aufrufs, NICHT im Auftrag (PRIV-2026-10-03-39). */
  const lang = resolveLanguage(feldAus(jsonBody, fields, "lang"));
  lauf.traceId = gueltigeTraceId(feldAus(jsonBody, fields, "traceId"));
  if (lauf.traceId) res.setHeader("X-Trace-Id", lauf.traceId);

  /* Honeypot */
  if (feldAus(jsonBody, fields, "website")) {
    return { abweisung: { grund: "honeypot", status: 403, rumpf: { error: "Forbidden" } } };
  }
  const mangel = pruefeFoto(file, lauf.requestId);
  if (mangel) return { abweisung: mangel };
  /* Ohne Abweisung ist das Foto da: pruefeFoto hat es bestaetigt. */
  return {
    upload: /** @type {Upload} */ ({ file, exif, lang, festeNummer: festeNummerAus(jsonBody, fields) }),
  };
}

/** DER ABLAUF DES EINLASSES. Die Reihenfolge traegt Zusagen: Eine Wiederholung
   desselben Fotos wird VOR Einlassgrenze und Stundenlimit erkannt (sonst
   zaehlte sie doppelt), der Stundenplatz erst NACH jeder Pruefung gezogen.
   @param {Anfrage} req
   @param {Antwort} res
   @param {Meldegeheimnisse} secrets
   @param {Einlasslauf} lauf */
async function nimmAn(req, res, secrets, lauf) {
  const vorab = await vorabAbweisung(req, lauf);
  if (vorab) return abweisen(res, vorab);
  vermerkeFremdeHerkunft(req, lauf);

  const { abweisung, upload } = await nimmUploadEntgegen(req, res, lauf);
  if (abweisung) return abweisen(res, abweisung);

  const { file, festeNummer } = upload;
  const weiterfuehren = weiterfuehrenMit(res, file, lauf);
  if (await wiederholungBeantwortet(res, festeNummer, lauf.requestId, weiterfuehren)) return;

  /* `einlassgrenze` braucht die zweite Stufe nach dem Anlegen wieder; `null`
     heisst dort "nicht ermittelbar, Stufe ueberspringen". */
  const { abgewiesen, einlassgrenze } = await ersterBlick(res, lauf);
  if (abgewiesen) return;

  const { abweisung: limitVoll, counter } = await zieheStundenplatz(secrets);
  if (limitVoll) return abweisen(res, limitVoll);

  await legeAnUndSchliesseAb(res, { upload, counter, einlassgrenze, festeNummer, weiterfuehren, lauf });
}

/** Der unerwartete Fehlerweg. Er hat nichts zurueckzugeben: Jeder Schritt,
   der etwas anlegt (Stunden-Slot, Bild, Auftrag), raeumt in seinem eigenen
   Fehlerzweig oben hinter sich auf; was danach noch scheitern kann, ist die
   Antwort selbst. Ein Auftrag, der trotzdem liegen bliebe, faellt dem
   Reaper zu (Herzschlag-Frist), weil dieser Browser nie eine jobId erhielt
   und darum nie pollt.
   @param {Antwort} res
   @param {Fehler} err
   @param {Einlasslauf} lauf */
async function unerwarteterFehler(res, err, { requestId, traceId }) {
  const status = err.status || 500;
  const code = err.code || "unknown_error";
  console.log(JSON.stringify({ requestId, traceId, status: "error", code, error: err.message }));
  if (status >= 500) meldeGescheiterteAnalyse("enqueue_unerwartet"); /* 4xx = Eingabefehler, keine Nachricht */
  await abweisen(res, { grund: grundNachStatus(status), status, rumpf: { error: "Enqueue failed", code } });
}

/** @param {Anfrage} req
 * @param {Antwort} res
 * @param {Meldegeheimnisse} secrets */
async function handleEnqueue(req, res, secrets) {
  /** @type {Einlasslauf} */
  const lauf = { requestId: Math.random().toString(36).slice(2, 10), traceId: null };
  try {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }
    await nimmAn(req, res, secrets, lauf);
  } catch (err) {
    await unerwarteterFehler(res, /** @type {Fehler} */ (err), lauf);
  }
}

module.exports = {
  handleEnqueue,
  detectImageType,
  _aktuelleEinlassgrenze: aktuelleEinlassgrenze,
};
