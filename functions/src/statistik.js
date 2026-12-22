"use strict";

/**
 * statistik.js — dauerhafte, anonyme Zaehler in der Sammlung `statistik`.
 *
 * WARUM (Auftrag vom 16.10.2026): Was im Betrieb hakt, steht bisher
 * nur im technischen Protokoll — und das war nach einem Tag weg. Gezaehlt wird
 * jetzt ohne Ablaufdatum, aber nur als SUMME:
 *
 *   - je 10-Minuten-Fenster (`statistik/fenster-<UTC>`): eingereiht,
 *     abgewiesen je Grund, in der Schlange verworfen, fertig, gescheitert je
 *     Grund, abgeholt, nie abgeholt; Wartezeit, Gesamtzeit und KI-Dauer in
 *     Klassen; Zahl der KI-Wiederholungen.
 *   - je Tag (`statistik/tag-<Wiener Datum>`): Browser-Fehler nach Phase und
 *     Geraetefamilie, Textmenge der KI (Eingabe, davon Zwischenspeicher,
 *     Ausgabe).
 *
 * BEWUSST NICHT (Vorgabe): keine Zeile je Analyse, keine Kennung, kein Alter,
 * keine Werte des Kinderschutzes. Ein Fenster mit einer einzigen Analyse
 * verraet deren Klassen — mehr nicht, und keine Nummer fuehrt zu ihr.
 *
 * WARUM DAS FENSTER IN UTC HEISST, DER TAG ABER NACH WIENER DATUM:
 * Ein 10-Minuten-Fenster in Wiener Ortszeit waere in der Nacht der
 * Zeitumstellung im Oktober doppelt da (02:00 bis 03:00 gibt es zweimal) —
 * zwei Fenster mit demselben Namen wuerden still zusammengezaehlt. UTC hat
 * keine Luecke und keine Doppelung; das Auswertungswerkzeug zeigt Wiener Zeit.
 * Der Tag ist dagegen ein menschlicher Begriff ("der Workshop am 16.10."):
 * Er laeuft von Wiener Mitternacht bis Wiener Mitternacht. Weil Wien immer um
 * ganze Stunden von UTC abweicht, liegt jedes 10-Minuten-Fenster vollstaendig
 * in genau einem Wiener Tag.
 *
 * ZU WELCHEM FENSTER EIN AUFTRAG GEHOERT: zu dem seines Einreihens
 * (`createdAt`) — auch wenn er erst zwei Stunden spaeter gezaehlt wird. So
 * gehoeren "eingereiht" und sein Ausgang immer zum selben Fenster. Folge: Die
 * juengsten zwei Stunden sind noch unvollstaendig (Hinweis im Werkzeug).
 *
 * WER ZAEHLT:
 *   - Auftraege zaehlt der Aufraeumdienst (handle-reap.js), unmittelbar bevor
 *     er sie loescht (zaehleVorDemLoeschen) — keine Last im Analyseweg.
 *   - Abweisungen zaehlt die Annahmestelle (handle-enqueue.js), Browser-Fehler
 *     die Fehler-Annahme (handle-errors.js), beide ueber den Sammler unten.
 */

const { FieldValue } = require("firebase-admin/firestore");
const { datenbank } = require("./db");
const { fehlerGrund } = require("./analyse-ausgang");

const SAMMLUNG = "statistik";

/* BLEIBT IM CODE — Zaehlformat, keine Betriebseinstellung: Wer die
   Fensterbreite aendert, macht alle bisherigen Fenster unvergleichbar. Vorgabe
   vom 16.10.2026: 10 Minuten. */
const FENSTER_MS = 10 * 60 * 1000;

/* BLEIBT IM CODE — Zaehlformat (Vorgabe 16.10.2026): die Obergrenzen der
   Dauer-Klassen, jeweils AUSSCHLIESSLICH ("unter 30 s": 29,999 s ja, genau
   30 s nicht — die zaehlen zur naechsten Klasse). Alles ab 8 Minuten ist
   "laenger". Geaendert werden darf das nur mit neuen Feldnamen. */
/** @type {ReadonlyArray<readonly [string, number]>} */
const KLASSEN = Object.freeze([
  ["unter30s", 30 * 1000],
  ["unter1min", 60 * 1000],
  ["unter2min", 2 * 60 * 1000],
  ["unter4min", 4 * 60 * 1000],
  ["unter8min", 8 * 60 * 1000],
]);
const KLASSE_LAENGER = "laenger";

/* BLEIBT IM CODE — Schutzgrenze, keine Betriebseinstellung: So oft schreibt
   eine Instanz Abweisungen und Browser-Fehler hoechstens. Beide kommen von
   oeffentlichen Schnittstellen; wer sie flutet, soll uns nicht je Anfrage
   einen bezahlten Schreibvorgang kosten (Abwaegung: docs/SECURITY-MODEL.md,
   "Dauerhafte Zaehler"). Dazwischen wird im Speicher gesammelt. */
const SAMMEL_ABSTAND_MS = 2000;
/* BLEIBT IM CODE — Schutzgrenze: So lange wartet eine Antwort hoechstens auf
   ihren Zaehler. Ein Schreibvorgang dauert sonst Millisekunden; haengt die
   Datenbank, geht die Antwort trotzdem hinaus. */
const SAMMEL_WARTEN_MS = 1000;
/* BLEIBT IM CODE — Schutzgrenze: So lange wartet der Aufraeumdienst je
   Fenster hoechstens auf das Zaehlen, dann loescht er trotzdem (die
   Loeschfrist geht vor). Weit unter seiner Zeitgrenze von 120 s. */
const ZAEHLEN_WARTEN_MS = 10 * 1000;
/* BLEIBT IM CODE — Schutzgrenze (Abnahme-Befund P3, 16.10.2026): So lange
   zaehlt ein Lauf des Aufraeumdienstes INSGESAMT hoechstens, ueber alle
   Fenster und beide Loeschzweige. Haengt die Datenbank und liegen viele
   Fenster an, haette die Grenze je Fenster allein das Loeschen um Minuten
   verzoegert. Danach wird nicht mehr gezaehlt, sondern nur geloescht. */
const ZAEHLEN_GESAMT_MS = 30 * 1000;
/* BLEIBT IM CODE — Grenze von Firestore: hoechstens 500 Schreibvorgaenge je
   Transaktion. Ein Fenster mit mehr Auftraegen in einem Lauf wird geteilt. */
const AUFTRAEGE_JE_TRANSAKTION = 400;
/* BLEIBT IM CODE — Schutzgrenze der Alarmierung wie LAEUFE_BIS_ALARM im
   Aufraeumdienst: Scheitert das Zaehlen so viele Laeufe in Folge, ist es kein
   Ausrutscher mehr, sondern ein Ausfall, den sonst niemand bemerkt. */
const ZAEHL_FEHLER_BIS_ALARM = 5;

/* Die Phasen, die der Browser bei Fehlern meldet (public/js). Jede andere
   zaehlt als "andere": Die Phase kommt von einer oeffentlichen Schnittstelle
   und wird hier zum Feldnamen — freie Werte koennten das Tagesdokument
   beliebig aufblaehen. Eine neue Phase im Browser-Code braucht hier eine
   Zeile; statistik-phasen.test.js haelt beide Listen gleich. */
const PHASEN = Object.freeze([
  "ablage-kein-foto",
  "absturz-schleife",
  "analyse-blockiert",
  "auftrag-verworfen",
  "auswahl-leer",
  "auswahl-leer-nach-foto",
  "datei-fehlt",
  "datei-zu-gross",
  "demo-image-load",
  "druck-abbruch-seite-leer",
  "einreihen-ohne-auftrag",
  "ergebnis-leer",
  "gps-karte-aufbau",
  "image-decode",
  "image-read",
  "offline",
  "queue-enqueue",
  "queue-network",
  "queue-poll",
  "queue-resume",
  "resume-aufgegeben",
  "resume-aus-hintergrund",
  "resume-nach-abriss",
  "resume-verbindung",
  "sprachdatei",
  "uebergabe-pause",
  "zustellfrist",
  "unknown",
]);

/* Die Gruende, mit denen die Annahmestelle ein Foto abweist (handle-enqueue.js).
   Ein Grund, der hier fehlt, zaehlt als "unbekannt" — so faellt ein
   Tippfehler in der Auswertung auf, statt ein neues Feld anzulegen. */
const ABWEISUNGSGRUENDE = Object.freeze([
  "wartung",
  "satzFehlt",
  "adresslimit",
  "zuGross",
  "ungueltig",
  "honeypot",
  "schlangeVoll",
  "stundenlimit",
  "anlegenGescheitert",
  "unerwartet",
]);

/* ── Reine Rechnung ─────────────────────────────────────────────────────── */

/** Beginn des 10-Minuten-Fensters (UTC, ms), in dem `ms` liegt.
 * @param {number} ms */
function fensterBeginn(ms) {
  return Math.floor(ms / FENSTER_MS) * FENSTER_MS;
}

/** Dokumentname des Fensters, z. B. "fenster-2026-10-16T06-20Z" (UTC).
 * @param {number} ms */
function fensterId(ms) {
  const iso = new Date(fensterBeginn(ms)).toISOString(); // 2026-10-16T06:20:00.000Z
  return `fenster-${iso.slice(0, 13)}-${iso.slice(14, 16)}Z`;
}

const WIEN = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Vienna",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Wiener Datum als "JJJJ-MM-TT".
 * @param {number} ms */
function wienerDatum(ms) {
  return WIEN.format(new Date(ms));
}

/** Dokumentname des Tages, z. B. "tag-2026-10-16" (Wiener Datum).
 * @param {number} ms */
function tagId(ms) {
  return `tag-${wienerDatum(ms)}`;
}

/** Klasse einer Dauer in ms; null bei ungueltigem Wert.
 * @param {number} ms */
function dauerKlasse(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  for (const [name, grenze] of KLASSEN) {
    if (ms < grenze) return name;
  }
  return KLASSE_LAENGER;
}

/** Feldname eines Fehlgrunds: "blocked.overloaded" -> "overloaded".
 * @param {unknown} grund */
function grundFeld(grund) {
  const kurz = String(grund || "").replace(/^blocked\./, "");
  return /^[A-Za-z0-9_-]{1,40}$/.test(kurz) ? kurz : "unbekannt";
}

/** Geraetefamilie aus den groben Angaben einer Fehlermeldung.
 * @param {unknown} userAgent
 * @param {unknown} bildschirm */
function geraetefamilie(userAgent, bildschirm) {
  const ua = typeof userAgent === "string" ? userAgent : "";
  const system = ua.includes(" / ") ? ua.slice(ua.lastIndexOf(" / ") + 3).trim() : "";
  if (system === "iOS") {
    /* Ein iPad meldet sich meist als Mac; meldet es sich als iOS, verraet es
       der Bildschirm (iPhones liegen unter 1000 Punkten, client-context.js). */
    return bildschirm === "medium" || bildschirm === "large" ? "appleTabletOderMac" : "appleTelefon";
  }
  if (system === "macOS") return "appleTabletOderMac";
  if (system === "Android") return "android";
  if (system === "Windows" || system === "Linux") return "computer";
  return "unbekannt";
}

/** Feldname einer Phase: bekannte Phase oder "andere".
 * @param {unknown} phase */
function phaseFeld(phase) {
  return PHASEN.includes(/** @type {string} */ (phase)) ? /** @type {string} */ (phase) : "andere";
}

/** @param {unknown} wert */
function zahl(wert) {
  return typeof wert === "number" && Number.isFinite(wert) && wert > 0 ? Math.round(wert) : 0;
}

/** Addiert `n` an der Stelle `pfad` in einem verschachtelten Objekt.
 * @param {Summen} ziel
 * @param {string[]} pfad
 * @param {number} n */
function addiere(ziel, pfad, n) {
  if (!n) return;
  let stelle = ziel;
  for (let i = 0; i < pfad.length - 1; i += 1) {
    stelle[pfad[i]] = stelle[pfad[i]] || {};
    stelle = /** @type {Summen} */ (stelle[pfad[i]]);
  }
  const letzter = pfad[pfad.length - 1];
  stelle[letzter] = /** @type {number} */ (stelle[letzter] || 0) + n;
}

/** Wie der Auftrag ausging: verworfen, fertig, gescheitert oder ohne Abschluss.
 * @param {Summen} felder
 * @param {AuftragsDaten} job */
function addiereAusgang(felder, job) {
  if (job.status === "abandoned") {
    addiere(felder, ["verworfen"], 1);
  } else if (job.status === "done" || job.status === "failed") {
    addiereAbschluss(felder, job);
  } else {
    /* Noch wartend oder laufend, als die Loeschfrist kam — kein Ausgang. */
    addiere(felder, ["gescheitert", "ohneAbschluss"], 1);
  }
}

/** Ein abgeschlossener Auftrag (done oder failed).
 * @param {Summen} felder
 * @param {AuftragsDaten} job */
function addiereAbschluss(felder, job) {
  const grund = fehlerGrund(job);
  if (grund) addiere(felder, ["gescheitert", grundFeld(grund)], 1);
  else addiere(felder, ["fertig"], 1);
  if (job.status === "done") addiere(felder, [job.deliveredAt ? "abgeholt" : "nieAbgeholt"], 1);
  /* Gesamtzeit nur fuer fertige Analysen: Die Summe ihrer Klassen ist dann
     genau "fertig". */
  if (!grund && typeof job.finishedAt === "number") {
    const k = dauerKlasse(job.finishedAt - job.createdAt);
    if (k) addiere(felder, ["gesamtzeit", k], 1);
  }
}

/** Dauer, Wiederholungen und Textmenge der KI.
 * @param {Summen} felder
 * @param {Summen} tagFelder
 * @param {Kennzahlen} kz */
function addiereKennzahlen(felder, tagFelder, kz) {
  const k = dauerKlasse(kz.kiMs);
  if (k) addiere(felder, ["kiDauer", k], 1);
  addiere(felder, ["kiWiederholungen"], zahl(kz.kiWiederholungen));
  addiere(tagFelder, ["kiText", "eingabe"], zahl(kz.tokenEingabe));
  addiere(tagFelder, ["kiText", "zwischenspeicher"], zahl(kz.tokenZwischenspeicher));
  addiere(tagFelder, ["kiText", "ausgabe"], zahl(kz.tokenAusgabe));
}

/**
 * Was EIN Auftrag zu den Zaehlern beitraegt — reine Rechnung auf seinem
 * Dokument. `null`, wenn er nicht gezaehlt wird: Ein Auftrag, den die
 * Annahmestelle gleich wieder zurueckgenommen hat (`abbruchArt: "einlass"`),
 * ist dort schon als Abweisung gezaehlt.
 *
 * @param {AuftragsDaten} job
 * @returns {{ fenster: string, beginn: number, tag: string, felder: Summen, tagFelder: Summen }|null}
 */
function beitragEinesAuftrags(job) {
  if (!job || typeof job.createdAt !== "number") return null;
  if (job.abbruchArt === "einlass") return null;
  /** @type {Summen} */
  const felder = {};
  /** @type {Summen} */
  const tagFelder = {};
  addiere(felder, ["eingereiht"], 1);

  addiereAusgang(felder, job);

  if (typeof job.startedAt === "number") {
    const k = dauerKlasse(job.startedAt - job.createdAt);
    if (k) addiere(felder, ["wartezeit", k], 1);
  }

  if (job.kennzahlen && typeof job.kennzahlen === "object") addiereKennzahlen(felder, tagFelder, job.kennzahlen);

  return {
    fenster: fensterId(job.createdAt),
    beginn: fensterBeginn(job.createdAt),
    tag: tagId(job.createdAt),
    felder,
    tagFelder,
  };
}

/** Addiert ein verschachteltes Zahlenobjekt in ein anderes.
 * @param {Summen} ziel
 * @param {Summen} quelle */
function summiereIn(ziel, quelle) {
  for (const [k, v] of Object.entries(quelle || {})) {
    if (typeof v === "number") addiere(ziel, [k], v);
    else if (v && typeof v === "object") {
      ziel[k] = ziel[k] && typeof ziel[k] === "object" ? ziel[k] : {};
      summiereIn(ziel[k], v);
    }
  }
  return ziel;
}

/** Wandelt ein verschachteltes Zahlenobjekt in Firestore-Inkremente.
 * @param {Summen} summe
 * @returns {Inkremente} */
function alsInkremente(summe) {
  /** @type {Inkremente} */
  const aus = {};
  for (const [k, v] of Object.entries(summe || {})) {
    if (typeof v === "number") aus[k] = FieldValue.increment(v);
    else if (v && typeof v === "object") aus[k] = alsInkremente(v);
  }
  return aus;
}

/** @param {Summen|undefined} objekt
 * @returns {boolean} */
function hatWerte(objekt) {
  return Object.values(objekt || {}).some((v) => (typeof v === "number" ? v !== 0 : hatWerte(v)));
}

/* ── Hilfen fuer Zeitgrenzen und Protokoll ──────────────────────────────── */

const ZU_LANGE = Symbol("zu-lange");

/** Wartet hoechstens `ms` auf `vorgang`; danach kommt ZU_LANGE zurueck. Wirft, wenn der Vorgang wirft.
 * @param {Promise<unknown>} vorgang
 * @param {number} ms */
async function hoechstens(vorgang, ms) {
  let uhr = null;
  const zuLange = new Promise((fertig) => {
    uhr = setTimeout(() => fertig(ZU_LANGE), ms);
    if (typeof uhr.unref === "function") uhr.unref();
  });
  try {
    return await Promise.race([vorgang, zuLange]);
  } finally {
    clearTimeout(uhr);
  }
}

/** Nur Code und Art (wie im Aufraeumdienst): Ein Firestore-Fehlertext kann den
   Dokumentpfad samt jobId enthalten.
   @param {string} warnung
   @param {Fehler|null} err
   @param {object} [zusatz] */
function warne(warnung, err, zusatz = {}) {
  console.warn(
    JSON.stringify({
      severity: "WARNING",
      step: "statistik",
      warning: warnung,
      code: (err && err.code) || null,
      art: (err && err.name) || null,
      ...zusatz,
    })
  );
}

/* ── Zaehlen vor dem Loeschen (Aufraeumdienst) ──────────────────────────── */

let zaehlFehlerInFolge = 0;

/** Eine Transaktion fuer einen Teil der Auftraege EINES Fensters. Sie liest
   die Auftraege frisch, zaehlt nur die, die es noch gibt und die noch nicht
   gezaehlt sind, und markiert genau diese (`gezaehlt: true`) — im selben
   Schritt wie die Erhoehung. Laeuft ein zweiter Lauf parallel, sieht seine
   Transaktion die Marke und zaehlt nichts doppelt.
   @param {AuftragsVerweis[]} refs
   @param {string} fensterName
   @param {number} beginn */
async function zaehleTeil(refs, fensterName, beginn) {
  const db = datenbank();
  return db.runTransaction(async (tx) => {
    const snaps = await tx.getAll(...refs);
    /** @type {Summen} */
    const fenster = {};
    /** @type {Record<string, Summen>} */
    const tage = {};
    const zuMarkieren = [];
    for (const snap of snaps) {
      if (!snap.exists) continue;
      const daten = /** @type {AuftragsDaten} */ (snap.data() || {});
      if (daten.gezaehlt === true) continue;
      zuMarkieren.push(snap.ref);
      const beitrag = beitragEinesAuftrags(daten);
      if (!beitrag) continue;
      summiereIn(fenster, beitrag.felder);
      if (hatWerte(beitrag.tagFelder)) {
        tage[beitrag.tag] = summiereIn(tage[beitrag.tag] || {}, beitrag.tagFelder);
      }
    }
    if (hatWerte(fenster)) {
      tx.set(
        db.collection(SAMMLUNG).doc(fensterName),
        { art: "fenster", beginn, ...alsInkremente(fenster) },
        { merge: true }
      );
    }
    for (const [tag, summe] of Object.entries(tage)) {
      tx.set(
        db.collection(SAMMLUNG).doc(tag),
        { art: "tag", tag: tag.slice(4), ...alsInkremente(summe) },
        { merge: true }
      );
    }
    for (const ref of zuMarkieren) tx.update(ref, { gezaehlt: true });
    return zuMarkieren.length;
  });
}

/**
 * Zaehlt Auftraege, unmittelbar bevor der Aufraeumdienst sie loescht.
 *
 * Gesammelt: EINE Transaktion je Fenster und Lauf (bei mehr als
 * AUFTRAEGE_JE_TRANSAKTION Auftraegen eines Fensters mehrere). Wirft NIE und
 * wartet je Fenster hoechstens ZAEHLEN_WARTEN_MS: Die Loeschfrist ist eine
 * Datenschutzzusage, das Zaehlen nur Statistik. Scheitert es, steht eine
 * Warnzeile im Protokoll, und der Auftrag fehlt in der Zaehlung (nie doppelt:
 * Die Marke entsteht nur zusammen mit der Erhoehung).
 *
 * Insgesamt je Lauf hoechstens ZAEHLEN_GESAMT_MS: `lauf` ist das gemeinsame
 * Objekt des Aufraeumlaufs (beide Loeschzweige), die erste Nutzung setzt die
 * Frist. Was danach noch kaeme, wird nicht gezaehlt (Warnzeile).
 *
 * @param {Auftrag[]} auftraege
 *   die Liste aus der Loeschabfrage
 * @param {Omit<Aufraeumlauf, "ende">} [lauf] gemeinsame Frist des Laufs
 * @returns {Promise<{gezaehlt: number, gescheitert: number}>}
 */
async function zaehleVorDemLoeschen(auftraege, lauf = {}) {
  const ergebnis = { gezaehlt: 0, gescheitert: 0 };
  const offen = (auftraege || []).filter(
    (j) => j && typeof j.id === "string" && j.gezaehlt !== true && typeof j.createdAt === "number"
  );
  if (offen.length === 0) return ergebnis;
  /** @type {Map<string, { beginn: number, ids: string[] }>} */
  const gruppen = new Map();
  for (const job of offen) {
    const name = fensterId(job.createdAt);
    if (!gruppen.has(name)) gruppen.set(name, { beginn: fensterBeginn(job.createdAt), ids: [] });
    /** @type {{ ids: string[] }} */ (gruppen.get(name)).ids.push(job.id);
  }
  let db;
  try {
    db = datenbank();
  } catch (err) {
    warne("statistik-zaehlen-fehlgeschlagen", /** @type {Fehler} */ (err));
    ergebnis.gescheitert = offen.length;
    return zaehlLaufAbschliessen(ergebnis);
  }
  if (typeof lauf.zaehlenBis !== "number") lauf.zaehlenBis = Date.now() + ZAEHLEN_GESAMT_MS;
  let ausgelassen = 0;
  for (const [name, gruppe] of gruppen) {
    for (let i = 0; i < gruppe.ids.length; i += AUFTRAEGE_JE_TRANSAKTION) {
      const teil = gruppe.ids.slice(i, i + AUFTRAEGE_JE_TRANSAKTION);
      const rest = lauf.zaehlenBis - Date.now();
      if (rest <= 0) {
        ausgelassen += teil.length;
        continue;
      }
      try {
        const refs = teil.map((id) => db.collection("jobs").doc(id));
        const n = await hoechstens(
          zaehleTeil(/** @type {AuftragsVerweis[]} */ (refs), name, gruppe.beginn),
          Math.min(ZAEHLEN_WARTEN_MS, rest)
        );
        if (n === ZU_LANGE) {
          /* Die Transaktion laeuft vielleicht noch und zaehlt dann richtig —
             oder sie scheitert am inzwischen geloeschten Auftrag. Doppelt
             zaehlt sie in keinem Fall. */
          warne("statistik-zaehlen-nicht-abgewartet", null, { auftraege: teil.length });
          ergebnis.gescheitert += teil.length;
        } else {
          ergebnis.gezaehlt += n;
        }
      } catch (err) {
        warne("statistik-zaehlen-fehlgeschlagen", /** @type {Fehler} */ (err), { auftraege: teil.length });
        ergebnis.gescheitert += teil.length;
      }
    }
  }
  if (ausgelassen > 0) {
    warne("statistik-zaehlen-zeit-um", null, { auftraege: ausgelassen });
    ergebnis.gescheitert += ausgelassen;
  }
  return zaehlLaufAbschliessen(ergebnis);
}

/** Ein Lauf mit gescheitertem Zaehlen ist eine Warnung; ZAEHL_FEHLER_BIS_ALARM
   solche Laeufe in Folge sind ein Ausfall (severity ERROR, Alarm). Ein Lauf
   ohne Fehler setzt zurueck. Lebt in der Instanz, wie im Aufraeumdienst.
   @param {{ gezaehlt: number, gescheitert: number }} ergebnis */
function zaehlLaufAbschliessen(ergebnis) {
  if (ergebnis.gescheitert > 0) {
    zaehlFehlerInFolge += 1;
    if (zaehlFehlerInFolge >= ZAEHL_FEHLER_BIS_ALARM) {
      console.error(
        JSON.stringify({
          severity: "ERROR",
          step: "statistik",
          error: "statistik-zaehlen-wiederholt-gescheitert",
          laeufeInFolge: zaehlFehlerInFolge,
          hinweis: "Die dauerhaften Zaehler bekommen seit mehreren Laeufen nichts mehr. Geloescht wird trotzdem.",
        })
      );
    }
  } else {
    zaehlFehlerInFolge = 0;
  }
  return ergebnis;
}

/* ── Sammler fuer oeffentliche Schnittstellen ───────────────────────────── */

/** Vorgemerkte Erhoehungen dieser Instanz: Dokumentname -> { kopf, summe }.
 * @type {Map<string, { kopf: object, summe: Summen }>} */
let vorgemerkt = new Map();
let letzterSchreibversuch = 0;

/** @param {string} dokument
 * @param {object} kopf
 * @param {string[]} pfad
 * @param {number} [n] */
function vormerken(dokument, kopf, pfad, n = 1) {
  if (!vorgemerkt.has(dokument)) vorgemerkt.set(dokument, { kopf, summe: {} });
  addiere(/** @type {{ summe: Summen }} */ (vorgemerkt.get(dokument)).summe, pfad, n);
}

/* Schreibt alles Vorgemerkte: ein Schreibvorgang je Dokument. Was dabei
   scheitert oder nicht abgewartet wird, wird NICHT wieder vorgemerkt — es
   koennte ja doch angekommen sein; lieber eins zu wenig als doppelt. */
async function schreibeVorgemerktes() {
  const jetzt = vorgemerkt;
  vorgemerkt = new Map();
  if (jetzt.size === 0) return;
  const db = datenbank();
  const vorgaenge = [...jetzt.entries()].map(([name, { kopf, summe }]) =>
    db
      .collection(SAMMLUNG)
      .doc(name)
      .set({ ...kopf, ...alsInkremente(summe) }, { merge: true })
  );
  const ergebnis = await hoechstens(Promise.all(vorgaenge), SAMMEL_WARTEN_MS);
  if (ergebnis === ZU_LANGE) warne("statistik-sammler-nicht-abgewartet", null, { dokumente: jetzt.size });
}

/** Merkt vor und schreibt, wenn der letzte Schreibversuch dieser Instanz
   mindestens SAMMEL_ABSTAND_MS zurueckliegt. Wirft nie.
   @param {string} dokument
   @param {object} kopf
   @param {string[]} pfad
   @param {number} jetzt */
async function zaehleBestmoeglich(dokument, kopf, pfad, jetzt) {
  try {
    vormerken(dokument, kopf, pfad);
    if (jetzt - letzterSchreibversuch < SAMMEL_ABSTAND_MS) return;
    letzterSchreibversuch = jetzt;
    await schreibeVorgemerktes();
  } catch (err) {
    warne("statistik-sammler-fehlgeschlagen", /** @type {Fehler} */ (err));
  }
}

/**
 * Zaehlt eine Abweisung der Annahmestelle im Fenster von `jetzt`. Wirft nie,
 * wartet hoechstens SAMMEL_WARTEN_MS (meist gar nicht: siehe Sammler).
 * @param {string} grund einer aus ABWEISUNGSGRUENDE
 * @param {number} [jetzt]
 */
async function zaehleAbweisung(grund, jetzt = Date.now()) {
  const feld = ABWEISUNGSGRUENDE.includes(grund) ? grund : "unbekannt";
  await zaehleBestmoeglich(
    fensterId(jetzt),
    { art: "fenster", beginn: fensterBeginn(jetzt) },
    ["abgewiesen", feld],
    jetzt
  );
}

/**
 * Zaehlt eine Fehlermeldung des Browsers im Tag von `jetzt`, nach Phase und
 * Geraetefamilie. Wirft nie, wartet hoechstens SAMMEL_WARTEN_MS.
 * @param {{ phase?: unknown, userAgent?: unknown, bildschirm?: unknown }} meldung
 * @param {number} [jetzt]
 */
async function zaehleBrowserFehler({ phase, userAgent, bildschirm }, jetzt = Date.now()) {
  await zaehleBestmoeglich(
    tagId(jetzt),
    { art: "tag", tag: wienerDatum(jetzt) },
    ["browserFehler", phaseFeld(phase), geraetefamilie(userAgent, bildschirm)],
    jetzt
  );
}

/** Nur fuer Tests: Sammler und Fehlerfolge zuruecksetzen. */
function _zuruecksetzen() {
  vorgemerkt = new Map();
  letzterSchreibversuch = 0;
  zaehlFehlerInFolge = 0;
}

module.exports = {
  SAMMLUNG,
  FENSTER_MS,
  KLASSEN,
  PHASEN,
  ABWEISUNGSGRUENDE,
  fensterBeginn,
  fensterId,
  wienerDatum,
  tagId,
  dauerKlasse,
  grundFeld,
  geraetefamilie,
  phaseFeld,
  beitragEinesAuftrags,
  summiereIn,
  zaehleVorDemLoeschen,
  zaehleAbweisung,
  zaehleBrowserFehler,
  _zuruecksetzen,
  _SAMMEL_ABSTAND_MS: SAMMEL_ABSTAND_MS,
};
