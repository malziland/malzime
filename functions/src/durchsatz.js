/**
 * durchsatz.js — Wie lange eine Analyse WIRKLICH dauert.
 *
 * WARUM ES DIESES MODUL GIBT (FEATURE-2026-08-29-02):
 *
 * `QUEUE_AVG_JOB_SECONDS = 65` stammt aus einem Lasttest vom 23.05.2026. Am
 * 28.08. lag die reale Dauer bei rund 150 s — die Zahl war drei Monate lang
 * unbemerkt falsch. Sie traegt zwei sichtbare Folgen:
 *
 *   1. Die Wartezeit-Ansage ("noch etwa 8 Minuten") war um mehr als die Haelfte
 *      zu optimistisch.
 *   2. Die Einlassgrenze (damals `MAX_QUEUE_DEPTH`, heute
 *      `warteschlangeTiefe` im Einstellungssatz) wurde aus ihr BERECHNET: Mit
 *      65 s ergaben sich 155 Plaetze, bei real 150 s waren in derselben halben
 *      Stunde nur 67 zu schaffen. Wer dahinter einreihte, wartete garantiert
 *      umsonst und sah am Ende einen Fehler.
 *
 * Die Lehre aus dem Vorfall vom 28.08. lautet: Eine gemessene Eigenschaft der
 * Aussenwelt darf nicht als feste Zahl im Code einfrieren. Also wird sie hier
 * nicht gepflegt, sondern gemessen — jede fertige Analyse schreibt ihre Dauer
 * mit, und die Ansage liest den laufenden Stand.
 *
 * BEWUSST KEIN ZEITFENSTER, SONDERN EINE ANZAHL: malziME ruht wochenlang und
 * hat dann an einem Vormittag tausend Analysen. Ein "letzte 24 Stunden"-Fenster
 * waere nach jedem Wochenende leer. Der Ring haelt die letzten 20 Laeufe, egal
 * wann sie waren; nach drei, vier frischen Analysen ist er wieder aktuell.
 *
 * DREI RIEGEL, alle Pflicht:
 *   - Plausibilitaetsgrenze: Werte ausserhalb 10-400 s sind Messfehler und
 *     werden verworfen, nie angezeigt.
 *   - Untergrenze von 5 Werten: darunter gilt der Code-Wert wie bisher. Der
 *     schlechteste Fall ist damit der heutige Zustand, nie ein schlechterer.
 *   - Abschaltbar ueber das Feature-Flag `useGemesseneDauer`, ohne Deploy.
 *
 * Ausserdem: NICHT der Median, sondern das 80-Perzentil. Wer weniger wartet als
 * angesagt, ist zufrieden; wer laenger wartet, verliert das Vertrauen. Die
 * Ansage soll ueberschaetzen.
 */

const { datenbank } = require("./db");
const { geltendeWerte } = require("./betriebsprofil");
const { MISTRAL_MODEL, modellEinstellungen } = require("./config");

const DOKUMENT = "stats/durchsatz";
/* FEATURE-2026-08-29-03: Tageshistorie fuer die Laufzeit-Wache. Getrennt vom
   Ring oben, weil beide verschiedene Fragen beantworten: Der Ring sagt "wie
   lange dauert es GERADE" (fuer die Ansage), die Historie "wie hat es sich
   ueber Wochen entwickelt" (fuer den Alarm). */
const TAGE_DOKUMENT = "stats/laufzeit-tage";
const TAGE_HISTORIE = 21;
/* Pro Tag genuegt eine Stichprobe — an einem Workshop-Vormittag laufen
   1000 Analysen, fuer einen Median braucht es keine 1000 Zahlen.
   BEWUSST die ersten 50 (entschieden 21.12.2026): Wird es erst spaeter am Tag
   langsam, sieht die Laufzeit-Wache es am naechsten Messtag — sie meldet
   ohnehin erst, was an zwei Messtagen anhaelt. Den laufenden Tag decken der
   Ring oben, die Wartezeit-Wache und der Alarm je gescheiterter Analyse ab. */
const WERTE_JE_TAG = 50;
const RING_GROESSE = 20;
/* Unter dieser Zahl ist jede Aussage Zufall — dann lieber der Code-Wert. */
const MIN_WERTE = 5;
const PLAUSIBEL_MIN_S = 10;
const PLAUSIBEL_MAX_S = 400;
/* Aelter als eine Woche: Die Werte stimmen vielleicht noch, aber niemand kann
   das behaupten. Dann zeigt der Client die Position statt einer Sekundenzahl. */
const HOECHSTALTER_MS = 7 * 24 * 60 * 60 * 1000;
/* jobStatus wird bei einem Workshop mehr als tausendmal am Tag aufgerufen —
   ohne Zwischenspeicher waere das ein Firestore-Lesevorgang je Poll. */
const CACHE_TTL_MS = 60 * 1000;

/** @type {{ data: { sekunden: number, anzahl: number, frisch: boolean }|null, expiresAt: number }} */
let cache = { data: null, expiresAt: 0 };

/** Nur fuer Tests: Zwischenspeicher verwerfen. */
function _cacheLeeren() {
  cache = { data: null, expiresAt: 0 };
}

/** Ein Fehlschlag der Messung steht als Warnung im Protokoll (OPS-2026-10-03-25).
   Vorher schwieg sie; ein anhaltender Ausfall waere unsichtbar geblieben, und
   Wartezeit-Ansage und Einlassgrenze haetten mit stehengebliebenen Werten
   gerechnet. Nur Code und Art des Fehlers: Die Zeile entsteht im selben Aufruf
   wie die Analyse.
   @param {string} name
   @param {Fehler} err */
function meldeFehlschlag(name, err) {
  console.warn(
    JSON.stringify({
      severity: "WARNING",
      step: "durchsatz",
      warning: `${name}-fehlgeschlagen`,
      code: (err && err.code) || null,
      art: (err && err.name) || null,
    })
  );
}

/**
 * Haengt die Dauer einer abgeschlossenen Analyse an den Ring.
 *
 * Wirft nie: Die Messung ist Komfort, nie Pflicht. Ein Firestore-Ausfall darf
 * keine Analyse kosten, die bereits fertig ist. Ein Fehlschlag wird gemeldet
 * (meldeFehlschlag).
 * @param {number} sekunden
 */
async function merkeDauer(sekunden) {
  if (!Number.isFinite(sekunden) || sekunden < PLAUSIBEL_MIN_S || sekunden > PLAUSIBEL_MAX_S) return;
  try {
    const ref = datenbank().doc(DOKUMENT);
    await datenbank().runTransaction(async (t) => {
      const snap = /** @type {Stand<Dauerring>} */ (await t.get(ref));
      const bisher = /** @type {Dauerwert[]} */ (
        snap.exists && Array.isArray(snap.data().werte) ? snap.data().werte : []
      );
      const neu = bisher.concat([{ s: Math.round(sekunden), t: Date.now() }]).slice(-RING_GROESSE);
      t.set(ref, { werte: neu, letzterEintrag: Date.now() }, { merge: true });
    });
    /* Der eigene Zwischenspeicher ist jetzt veraltet. */
    cache = { data: null, expiresAt: 0 };
    await merkeTag(sekunden);
  } catch (err) {
    meldeFehlschlag("merkeDauer", /** @type {Fehler} */ (err));
  }
}

/**
 * Schreibt die Dauer zusaetzlich in die Tageshistorie.
 *
 * FEATURE-2026-08-29-03: Grundlage der Laufzeit-Wache. Ohne diese Historie
 * bliebe nur der Log-Bucket als Quelle — und der Standard-Bucket haelt bloss
 * einen Tag, was die Ursachensuche am 28.08. fast unmoeglich gemacht hat.
 * @param {number} sekunden
 */
async function merkeTag(sekunden) {
  try {
    const heute = new Date().toISOString().slice(0, 10);
    const ref = datenbank().doc(TAGE_DOKUMENT);
    await datenbank().runTransaction(async (t) => {
      const snap = /** @type {Stand<Tageshistorie>} */ (await t.get(ref));
      const bisher = /** @type {Messtag[]} */ (snap.exists && Array.isArray(snap.data().tage) ? snap.data().tage : []);
      const ohneHeute = bisher.filter((x) => x && x.d !== heute);
      const heutigerStand = bisher.find((x) => x && x.d === heute) || { d: heute, w: [] };
      const werte = Array.isArray(heutigerStand.w) ? heutigerStand.w : [];
      if (werte.length < WERTE_JE_TAG) werte.push(Math.round(sekunden));
      const neu = ohneHeute
        .concat([{ d: heute, w: werte }])
        .sort((a, b) => (a.d < b.d ? -1 : 1))
        .slice(-TAGE_HISTORIE);
      t.set(ref, { tage: neu }, { merge: true });
    });
  } catch (err) {
    /* Die Historie ist Diagnose, nie Betrieb — aber ihr Ausfall macht die
       Laufzeit-Wache blind ("zu wenige Analysen" sieht aus wie "unauffaellig"). */
    meldeFehlschlag("merkeTag", /** @type {Fehler} */ (err));
  }
}

/** Liefert die Tageshistorie (aelteste zuerst), leer, wenn es noch keine gibt.
 *  Wirft, wenn sie nicht lesbar ist (P5-K03): Eine leere Liste saehe fuer die
 *  Laufzeit-Wache aus wie Ferien.
 * @returns {Promise<Messtag[]>} */
async function tagesHistorie() {
  const snap = /** @type {Stand<Tageshistorie>} */ (await datenbank().doc(TAGE_DOKUMENT).get());
  const tage = /** @type {Messtag[]} */ (snap.exists && Array.isArray(snap.data().tage) ? snap.data().tage : []);
  return tage.filter((x) => x && typeof x.d === "string" && Array.isArray(x.w));
}

/** 80-Perzentil einer Zahlenliste (aufgerundet, mindestens ein Element).
 * @param {number[]} zahlen */
function perzentil80(zahlen) {
  const sortiert = zahlen.slice().sort((a, b) => a - b);
  const idx = Math.min(sortiert.length - 1, Math.ceil(sortiert.length * 0.8) - 1);
  return sortiert[Math.max(0, idx)];
}

/**
 * Liefert die gemessene Dauer je Analyse.
 *
 * Rueckgabe:
 *   { sekunden, anzahl, frisch }  — `frisch` false, wenn der juengste Wert
 *                                   aelter als eine Woche ist
 *   null                          — zu wenige Werte; der Aufrufer nimmt dann
 *                                   den Code-Wert
 */
async function gemesseneDauer() {
  const jetzt = Date.now();
  if (cache.data !== undefined && jetzt < cache.expiresAt) return cache.data;
  let ergebnis = null;
  try {
    const snap = /** @type {Stand<Dauerring>} */ (await datenbank().doc(DOKUMENT).get());
    const werte = /** @type {Dauerwert[]} */ (snap.exists && Array.isArray(snap.data().werte) ? snap.data().werte : []);
    const brauchbar = werte.filter(
      (w) => w && Number.isFinite(w.s) && w.s >= PLAUSIBEL_MIN_S && w.s <= PLAUSIBEL_MAX_S
    );
    if (brauchbar.length >= MIN_WERTE) {
      const juengster = Math.max(...brauchbar.map((w) => (Number.isFinite(w.t) ? w.t : 0)));
      ergebnis = {
        sekunden: perzentil80(brauchbar.map((w) => w.s)),
        anzahl: brauchbar.length,
        frisch: jetzt - juengster <= HOECHSTALTER_MS,
      };
    }
  } catch (_) {
    /* Firestore nicht erreichbar → Code-Wert. Nie ein Fehler nach aussen. */
    ergebnis = null;
  }
  cache = { data: ergebnis, expiresAt: jetzt + CACHE_TTL_MS };
  return ergebnis;
}

/**
 * Die Dauer, mit der gerechnet wird — gemessen, sonst der Code-Wert.
 * Zweiter Rueckgabewert sagt, ob die Zahl belastbar genug fuer eine
 * Sekundenangabe an den Nutzer ist.
 * @param {boolean} flagAn
 */
async function dauerJeAnalyse(flagAn) {
  /* Die Ausgangsdauer kommt aus dem Einstellungssatz, nicht aus dem Code —
     sonst gaebe es dieselbe Zahl zweimal, und die Wartezeit-Ansage haette sich
     an der falschen orientiert. */
  const { werte, modell } = await geltendeWerte();
  /* Der Satzwert gilt fuer Large 4; je Modell ein Faktor (config.js,
     dauerFaktor), seit 19.11.2026. Ohne Modellangabe gilt config.js. */
  const faktor = modellEinstellungen(modell || MISTRAL_MODEL).dauerFaktor || 1;
  const ausSatz = werte ? Math.max(1, Math.round(werte.durchschnittsdauerSekunden * faktor)) : null;
  if (!flagAn) return { sekunden: ausSatz, gemessen: false, frisch: false };
  const gemessen = await gemesseneDauer();
  if (!gemessen) return { sekunden: ausSatz, gemessen: false, frisch: false };
  return { sekunden: gemessen.sekunden, gemessen: true, frisch: gemessen.frisch };
}

module.exports = {
  merkeDauer,
  tagesHistorie,
  gemesseneDauer,
  dauerJeAnalyse,
  /* Fuer Tests */
  _cacheLeeren,
  _MIN_WERTE: MIN_WERTE,
};
