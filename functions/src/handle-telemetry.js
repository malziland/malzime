"use strict";

/**
 * handle-telemetry.js — Anonyme Performance-/Success-Telemetrie.
 *
 * Gegenstueck zu handle-errors.js, aber INFO-severity (statt ERROR),
 * getrennter Endpoint damit Cloud Logging Success-Events sauber von Fehlern
 * trennt. DSGVO: keine PII, keine IP-Speicherung, keine Cookies, keine
 * persistente Speicherung. Whitelist + Laengenlimits wie beim Error-Endpoint,
 * aber seit 26.09.2026 OHNE Geraeteangaben und ohne Vorgangskennung (siehe
 * STRING_FIELDS).
 */

/* Rumpfpruefung, Wertgrenze und Messwert-Pruefung teilt diese Annahmestelle
   mit handle-errors.js; hier stehen nur ihre eigenen Feldlisten. */
const { rumpfAnnehmen, einfacheFelder, messwerte } = require("./meldungs-annahme");
const { zaehleRealitaetsCheck } = require("./counter");
const { verbraucheRcTicket } = require("./jobs");
const { sha256Hex } = require("./auth");

/* ERFOLGSMELDUNG OHNE GERAET UND OHNE KENNUNG (26.09.2026): Diese Meldung
   kommt Sekunden nach der Kinderschutz-Zeile (geschaetztes Alter) an, beide
   liegen 30 Tage im Diagnose-Speicher. Gemessen 16.–26.09.2026: Bei 390 von
   638 Kinderschutz-Zeilen kam in den 10 s danach genau eine Erfolgsmeldung —
   ueber die Uhrzeit liess sich die Altersschaetzung also dem Geraet
   zuordnen. Deshalb nimmt der Server hier weder Browsertyp noch
   Geraete-/Netzangaben (client) noch die Vorgangskennung an, auch wenn ein
   aelterer Browser sie noch schickt. Geraeteangaben bleiben in den
   FEHLERmeldungen (handle-errors.js) — dort dienen sie der Fehlersuche
   (Lesefehler je Browser und System). Pruefung:
   handle-telemetry-ohne-geraet.test.js. */
/** @type {Record<string, number>} */
const STRING_FIELDS = {
  eventType: 50,
  url: 200,
};
/* versuche (17.12.2026): wie oft das Hochladen versucht wurde, 1 bis 3. */
const NUMBER_FIELDS = ["durationMs", "versuche"];
const BOOLEAN_FIELDS = ["online", "hidden"];

/* Erlaubte Felder im verschachtelten timings-Objekt — Whitelist + Wertgrenzen.
   enqueueMs = Upload-Dauer des Queue-Pfads (Bild rauf bis jobId zurück); der
   Client misst es bereits, es fehlte nur auf dieser Liste und wurde verworfen. */
const TIMING_KEYS = ["prepareImageMs", "fetchMs", "enqueueMs", "parseMs", "renderMs", "totalMs"];

/* wakeLock verraet, was der Browser kann — ebenfalls eine Geraeteangabe. */
/** @type {Record<string, number>} */
const META_STRING_KEYS = { subject: 30, mode: 30, lang: 10, reason: 100 };
const META_BOOL_KEYS = ["maintenanceTriggered"];

/* ── Realitäts-Check (v3.1): anonyme Selbsteinschätzung ──────────────────
   Erlaubt sind AUSSCHLIESSLICH die Kategorie-Stufen — keine traceId, keine
   jobId, nichts Verknüpfbares (Privacy-Zusage der Spezifikation). Alles,
   was nicht exakt dem Schema entspricht, wird verworfen: kein Log, kein
   Zähler-Inkrement. Geschlecht ist optional (die Zeile entfällt im
   Frontend, wenn die KI sich nicht festgelegt hat) und binär (0|1). Alter
   ist seit 17.09.2026 ebenfalls optional: Ließ sich das Alter nicht ablesen,
   fragt das Frontend es nicht ab (meta.alterUnlesbar) — ohne diese Ausnahme
   würde genau diese Bewertung still verworfen. Alle anderen Stufen sind
   Pflicht mit den Werten 0 | 0,5 | 1. */

const RC_PFLICHT_STUFEN = ["interessen", "charakter", "werbung", "manipulation"];
const RC_OPTIONALE_STUFEN = ["alter", "geschlecht"];

/**
 * Validiert das stufen-Objekt strikt: nur die erlaubten Schlüssel, nur die
 * erlaubten Werte, alle Pflicht-Stufen vorhanden. Liefert das bereinigte
 * Objekt oder null (= komplette Eingabe verwerfen).
 * @param {Felder|undefined} raw
 * @returns {Record<string, number>|null}
 */
function validiereRealitaetsCheckStufen(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const erlaubt = new Set([...RC_PFLICHT_STUFEN, ...RC_OPTIONALE_STUFEN]);
  const keys = Object.keys(raw);
  for (const key of keys) {
    if (!erlaubt.has(key)) return null;
  }
  for (const key of RC_PFLICHT_STUFEN) {
    if (!(key in raw)) return null;
  }
  /** @type {Record<string, number>} */
  const out = {};
  for (const key of keys) {
    const wert = /** @type {number} */ (raw[key]);
    const erlaubteWerte = key === "geschlecht" ? [0, 1] : [0, 0.5, 1];
    if (!erlaubteWerte.includes(wert)) return null;
    out[key] = wert;
  }
  return out;
}

/**
 * Berechnet die Trefferquote 0–100 serverseitig aus den Stufen — dem
 * Client wird kein fertiger Score geglaubt.
 * @param {Record<string, number>} stufen
 */
function berechneRealitaetsCheckScore(stufen) {
  const werte = Object.values(stufen);
  const summe = werte.reduce((s, v) => s + v, 0);
  return Math.round((summe / werte.length) * 100);
}

/* KA-02: Ein Ticket ist eine UUID (36 Zeichen) — die Grenze ist nur ein
   zweites Netz gegen absurd lange Strings vor dem Hashen. */
const RC_TICKET_MAX_LAENGE = 100;

/**
 * Behandelt das realitaets-check-Ereignis: strikt validieren, EIN anonymes
 * Log-Ereignis schreiben und das Aggregat in Firestore hochzählen. Bewusst
 * KEINE weiteren Felder aus dem Body (traceId, userAgent, timings, …) —
 * dieses Ereignis bleibt unverknüpfbar. Ungültige Eingaben werden still
 * verworfen; die Antwort ist in jedem Fall 204.
 *
 * KA-02 (Kurzaudit 2026-08-12): Gezählt wird NUR noch gegen ein gültiges
 * Einmal-Ticket aus einer echten Analyse (ausgegeben vom job-status-Handler
 * bei der ersten Auslieferung, entwertet in einer Transaktion). Vorher war
 * der Zähler von außen flutbar: Das IP-Limit lebt je Function-Instanz (bis
 * zu 3 Instanzen), und das Aggregat kennt keinen Rückweg. Reihenfolge
 * bewusst: erst die Stufen prüfen, DANN das Ticket entwerten — eine kaputte
 * Eingabe verbrennt kein gültiges Ticket. Das Ticket selbst wird weder
 * geloggt noch gespeichert; das Log-Ereignis trägt unverändert nur
 * {stufen, score} und bleibt unverknüpfbar.
 * @param {Meldung} body
 * @param {Antwort} res
 */
async function handleRealitaetsCheckEvent(body, res) {
  const stufen = validiereRealitaetsCheckStufen(body.stufen);
  if (stufen) {
    const ticket =
      typeof body.ticket === "string" && body.ticket.length > 0 && body.ticket.length <= RC_TICKET_MAX_LAENGE
        ? body.ticket
        : null;
    /* Ein Firestore-Schluckauf beim Entwerten darf die Antwort nie kippen —
       dann zählt diese Stimme eben nicht (fail-closed: lieber eine echte
       Stimme verlieren als Flutung wieder öffnen). */
    const gueltig = ticket ? await verbraucheRcTicket(sha256Hex(ticket)).catch(() => false) : false;
    if (gueltig) {
      const score = berechneRealitaetsCheckScore(stufen);
      console.log(JSON.stringify({ type: "client-telemetry", eventType: "realitaets-check", stufen, score }));
      /* zaehleRealitaetsCheck schluckt Firestore-Fehler selbst (nur Warnung) —
         Telemetrie darf nie mit einem 5xx antworten. */
      await zaehleRealitaetsCheck(score);
    }
  }
  res.status(204).end();
}

/** @param {Felder|undefined} raw
 * @returns {Felder|null} */
function sanitizeMeta(raw) {
  if (!raw || typeof raw !== "object") return null;
  /** @type {Felder} */
  const out = {};
  for (const [key, maxLen] of Object.entries(META_STRING_KEYS)) {
    if (typeof raw[key] === "string") out[key] = raw[key].slice(0, maxLen);
  }
  for (const key of META_BOOL_KEYS) {
    if (typeof raw[key] === "boolean") out[key] = raw[key];
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** @param {Anfrage} req
 * @param {Antwort} res */
async function handleTelemetry(req, res) {
  try {
    const angenommen = await rumpfAnnehmen(req, res);
    if (!angenommen) return;
    const { body } = angenommen;

    /* Realitäts-Check (v3.1): eigener, minimaler Pfad VOR der allgemeinen
       Feld-Übernahme — für dieses Ereignis darf ausser den Stufen nichts
       verarbeitet oder geloggt werden (keine traceId, kein UserAgent). */
    if (body.eventType === "realitaets-check") {
      await handleRealitaetsCheckEvent(body, res);
      return;
    }

    /** @type {Felder} */
    const sanitized = { type: "client-telemetry" };

    einfacheFelder(body, sanitized, {
      texte: STRING_FIELDS,
      zahlen: NUMBER_FIELDS,
      wahrheitswerte: BOOLEAN_FIELDS,
      kleinsteZahl: 0,
    });

    const timings = messwerte(body.timings, TIMING_KEYS);
    if (timings) sanitized.timings = timings;

    const meta = sanitizeMeta(body.meta);
    if (meta) sanitized.meta = meta;

    /* console.log → severity DEFAULT/INFO in Cloud Logging. */
    console.log(JSON.stringify(sanitized));

    res.status(204).end();
  } catch (err) {
    console.log(JSON.stringify({ warning: "telemetry-handler-failed", error: /** @type {Fehler} */ (err).message }));
    res.status(204).end();
  }
}

/* PRIV-2026-09-10-01 (Ursache): Jedes Feld, das dieser Endpunkt annimmt und
   damit bis zu 30 Tage im Diagnose-Speicher ablegt, als eine flache Liste
   (verschachtelte Felder mit Praefix). Nur fuer die Pruefungen:
   public/__tests__/datenschutz-deckung.test.js verlangt fuer jedes Feld eine
   Stelle im Datenschutztext, diagnose-freigabeliste.test.js belegt am echten
   Handler, dass er kein Feld liest, das hier fehlt. Der Realitaets-Check
   steht mit seinen festen Stufen und dem serverseitig berechneten Score dabei. */
const _freigabeliste = [
  ...Object.keys(STRING_FIELDS),
  ...NUMBER_FIELDS,
  ...BOOLEAN_FIELDS,
  ...TIMING_KEYS.map((k) => `timings.${k}`),
  ...[...Object.keys(META_STRING_KEYS), ...META_BOOL_KEYS].map((k) => `meta.${k}`),
  ...[...RC_PFLICHT_STUFEN, ...RC_OPTIONALE_STUFEN].map((k) => `stufen.${k}`),
  "score",
];

module.exports = { handleTelemetry, _freigabeliste };
