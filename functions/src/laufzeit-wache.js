/**
 * laufzeit-wache.js — Merkt, wenn die Analyse schleichend langsamer wird.
 *
 * WARUM ES DIESE WACHE GIBT (FEATURE-2026-08-29-03):
 *
 * Am 28.08.2026 brachen rund die Haelfte aller Analysen ab. Der Einbruch hatte
 * am 26.08. begonnen — bemerkt wurde er zwei Tage spaeter durch Beschwerden,
 * mitten in einer laufenden Presse-Aussendung. Niemand im System hat es
 * gesehen, obwohl alle Zahlen dafuer vorlagen.
 *
 * `mistral-zeitbudget.test.js` sollte genau das absichern, kann es aber per
 * Konstruktion nicht: Er rechnet zwei Konstanten gegeneinander. Wird der
 * Anbieter langsamer, bleibt er gruen. Eine Pruefung, die rechnerisch nie rot
 * werden kann, ist selbst der Befund (KERN 4).
 *
 * ZWEI ENTSCHEIDUNGEN, die aus dem Vorfall stammen:
 *
 * 1. RELATIVE SCHWELLEN, NIE ABSOLUTE. Der alte Fehler war die Zahl 39,4
 *    Token/s: einmal gemessen, fest verdrahtet, ab dem ersten Tag im Veralten.
 *    Diese Wache vergleicht das System mit sich selbst — die letzten drei Tage
 *    gegen die vierzehn davor. Das stimmt in einem Jahr noch, egal wie schnell
 *    Mistral dann ist.
 *
 * 2. KEIN ALARM AUF EINEN AUSSCHLAG. Am 28.08. lagen zwischen 19 und 66 Token
 *    pro Sekunde ganze drei Stunden. Eine Wache, die auf einzelne Ausschlaege
 *    anspringt, meldet staendig und wird nach zwei Wochen ignoriert. Deshalb:
 *    mindestens zehn Analysen im Zeitraum, und die Abweichung muss an zwei
 *    MESSTAGEN auftreten — Tagen, an denen analysiert wurde (P5-K02). Bis
 *    21.12.2026 zaehlten Kalendertage: Ein einziger langsamer Workshop meldete
 *    ab dem zweiten Ferienmorgen taeglich, ohne eine neue Analyse.
 *
 * Der zweite, wichtigere Indikator ist gar nicht das Tempo, sondern die NAEHE
 * ZUR GRENZE: Wie viele Laeufe brauchen mehr als 80 % der erlaubten Zeit?
 * Normal sind das null. Am 28.08. waere es die Haelfte gewesen. Das misst
 * direkt, was den Nutzern weh tut.
 */

const { datenbank } = require("./db");
const { geltendeWerte } = require("./betriebsprofil");
const { MISTRAL_MODEL, wirksameZeitgrenzeMs } = require("./config");
const { tagesHistorie } = require("./durchsatz");
const { mitZeitgrenze } = require("./wachen-hilfen");

const ZUSTAND_DOKUMENT = "stats/laufzeit-wache";
const JUENGSTE_TAGE = 3;
const VERGLEICH_TAGE = 14;
/* Darunter ist jede Aussage Zufall — malziME hat Tage mit zwei Analysen. */
const MIN_ANALYSEN = 10;
/* Ab dieser Verlangsamung gegenueber dem eigenen Verlauf wird gemeldet. */
const FAKTOR_SCHWELLE = 1.5;
/* Anteil der Laeufe nahe an der Zeitgrenze, ab dem gemeldet wird. */
const NAH_AN_GRENZE_ANTEIL = 0.2;
/* Anteil der Zeitgrenze, ab dem ein Lauf als "nah an der Grenze" gilt. Die
   Grenze selbst kommt aus dem Einstellungssatz — frueher stand hier der
   Code-Wert, und nach einer Umstellung haette die Wache gegen die alte Grenze
   gemessen und die Gefahr uebersehen. */
const NAH_AN_GRENZE_FAKTOR = 0.8;
/* So viele der juengsten Messtage muessen fuer sich langsam sein. */
const ANHALTEND_TAGE = 2;
/* BLEIBT IM CODE — Auswertungsregel: Darunter sagt ein Messtag fuer sich nichts. */
const MIN_JE_MESSTAG = 3;
/* BLEIBT IM CODE — Auswertungsregel: Aeltere Messtage sagen nichts mehr darueber,
   wie schnell es "derzeit" geht. Zugleich der Abstand zweier Nachrichten — so
   kommt nie eine zweite ohne neue Messungen. */
const AKTUELL_TAGE = 7;
const TAG_MS = 86400000;

/** @param {number[]} zahlen
 * @returns {number|null} */
function median(zahlen) {
  if (zahlen.length === 0) return null;
  const s = zahlen.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/**
 * Wertet die Tageshistorie aus.
 *
 * Rueckgabe: { auffaellig, grund, zahlen } — `auffaellig` false heisst
 * ausdruecklich "geprueft und in Ordnung", nicht "nicht geprueft". Fehlt die
 * Datengrundlage, steht das als Grund drin.
 * @param {Messtag[]} tage
 * @param {number} zeitgrenzeMs
 * @param {string} [abDatum]
 */
function bewerte(tage, zeitgrenzeMs, abDatum = "") {
  const nahAnGrenzeMs = zeitgrenzeMs * NAH_AN_GRENZE_FAKTOR;
  const sortiert = tage.slice().sort((a, b) => (a.d < b.d ? -1 : 1));
  const letzte = sortiert.slice(-JUENGSTE_TAGE);
  const juengste = letzte.filter((t) => t.d >= abDatum);
  const davor = sortiert.slice(0, sortiert.length - juengste.length).slice(-VERGLEICH_TAGE);
  /* Wie viele der letzten Messtage sind fuer sich allein langsam? Hier zaehlen
     auch aeltere mit: Bei einem Workshop je Woche laegen sonst nie zwei
     langsame Messtage nebeneinander. */
  const langsameTage = (/** @type {(werte: number[]) => boolean} */ istLangsam) =>
    letzte.filter((t) => t.w.length >= MIN_JE_MESSTAG && istLangsam(t.w)).length;

  const werteJuengst = juengste.flatMap((t) => t.w);
  const werteDavor = davor.flatMap((t) => t.w);

  if (werteJuengst.length < MIN_ANALYSEN) {
    return { auffaellig: false, grund: "zu-wenige-analysen", zahlen: { juengst: werteJuengst.length } };
  }

  /* Indikator 1: Naehe zur Zeitgrenze. Braucht keinen Vergleichszeitraum und
     ist deshalb auch dann aussagekraeftig, wenn das Werkzeug lange ruhte. */
  const anteil = (/** @type {number[]} */ werte) =>
    werte.filter((s) => s * 1000 >= nahAnGrenzeMs).length / werte.length;
  const anteilNah = anteil(werteJuengst);
  if (anteilNah >= NAH_AN_GRENZE_ANTEIL) {
    return {
      auffaellig: true,
      grund: "nah-an-der-zeitgrenze",
      langsameTage: langsameTage((w) => anteil(w) >= NAH_AN_GRENZE_ANTEIL),
      zahlen: {
        anteilProzent: Math.round(anteilNah * 100),
        grenzeSekunden: Math.round(nahAnGrenzeMs / 1000),
        analysen: werteJuengst.length,
      },
    };
  }

  /* Indikator 2: Verlangsamung gegenueber dem eigenen Verlauf. */
  if (werteDavor.length < MIN_ANALYSEN) {
    return { auffaellig: false, grund: "kein-vergleichszeitraum", zahlen: { davor: werteDavor.length } };
  }
  /* Beide Listen sind an dieser Stelle nicht leer (MIN_ANALYSEN). */
  const jetzt = /** @type {number} */ (median(werteJuengst));
  const frueher = /** @type {number} */ (median(werteDavor));
  if (frueher > 0 && jetzt / frueher >= FAKTOR_SCHWELLE) {
    return {
      auffaellig: true,
      grund: "verlangsamung",
      langsameTage: langsameTage((w) => /** @type {number} */ (median(w)) / frueher >= FAKTOR_SCHWELLE),
      zahlen: { jetztSekunden: jetzt, frueherSekunden: frueher, faktor: Math.round((jetzt / frueher) * 10) / 10 },
    };
  }

  return { auffaellig: false, grund: "im-rahmen", zahlen: { jetztSekunden: jetzt, frueherSekunden: frueher } };
}

/** Formuliert die Meldung in klarer Sprache, nicht in Maschinenbegriffen.
 * @param {ReturnType<typeof bewerte>} befund */
function baueMeldung(befund) {
  const z = befund.zahlen;
  if (befund.grund === "nah-an-der-zeitgrenze") {
    return (
      `malziME: ${z.anteilProzent} % der Analysen brauchen mehr als ${z.grenzeSekunden} s ` +
      `(von ${z.analysen} Laeufen). Normal sind 0 %. Die Zeitgrenze wird bald gerissen.`
    );
  }
  return (
    `malziME: Analysen dauern derzeit ${z.jetztSekunden} s statt ${z.frueherSekunden} s ` +
    `im Schnitt der Vorwochen (Faktor ${z.faktor}).`
  );
}

/** Schreibt den Zustand der Wache. Gibt zurueck, ob es gelang, und schweigt bei
   einem Fehlschlag nicht (07.10.2026): Vorher standen hier drei stumme
   Fehlerzweige. Wirft nie — die Wache darf an ihrem eigenen Merkzettel nicht
   scheitern.
   @param {object} daten */
async function schreibeZustand(daten) {
  try {
    await datenbank().doc(ZUSTAND_DOKUMENT).set(daten, { merge: true });
    return true;
  } catch (fehler) {
    console.error(
      JSON.stringify({
        severity: "WARNING",
        step: "laufzeit-wache",
        grund: "zustand-nicht-schreibbar",
        dokument: ZUSTAND_DOKUMENT,
        fehler: /** @type {Fehler} */ (fehler)?.message || String(fehler),
      })
    );
    return false;
  }
}

/** Die Tageshistorie, oder null (mit Fehlerzeile), wenn sie nicht lesbar ist. */
async function leseHistorie() {
  try {
    return await mitZeitgrenze(tagesHistorie());
  } catch (fehler) {
    /* P5-K03: Vorher kam hier still eine leere Liste an, und die Wache meldete
       "zu wenige Analysen" — wie in Ferien. */
    console.error(
      JSON.stringify({
        severity: "ERROR",
        step: "laufzeit-wache",
        grund: "historie-unlesbar",
        fehler: /** @type {Fehler} */ (fehler)?.message || String(fehler),
        hinweis: "Ohne die Tageshistorie (stats/laufzeit-tage) sieht die Wache keine Verlangsamung.",
      })
    );
    return null;
  }
}

/** Liest den Zustand der Wache; `lesbar` false (mit Fehlerzeile), wenn es misslingt.
   @returns {Promise<{ zustand: { auffaelligSeit?: string|null, gemeldetAm?: string|null }, lesbar: boolean }>} */
async function leseZustand() {
  try {
    const snap = await datenbank().doc(ZUSTAND_DOKUMENT).get();
    return { zustand: (snap.exists && snap.data()) || {}, lesbar: true };
  } catch (fehler) {
    /* BEFUND 01.09.2026 (Runde 7, K-10): Hier stand ein stummes catch mit dem
       Kommentar "nur einmalig nicht gemeldet". Das stimmt fuer einen einzelnen
       Fehlgriff. Bleibt das Dokument dauerhaft unlesbar — Rechte, ein
       geloeschtes Dokument, ein Namenswechsel —, faengt der Zaehler JEDEN Tag
       wieder bei 1 an und erreicht ANHALTEND_TAGE nie: Die Wache schweigt
       fuer immer, ohne dass irgendwo etwas rot wird. Genau die Fehlerform, vor
       der diese Wache schuetzen soll. Jetzt wird der Ausfall gemeldet. */
    console.error(
      JSON.stringify({
        severity: "ERROR",
        step: "laufzeit-wache",
        grund: "zustand-unlesbar",
        dokument: ZUSTAND_DOKUMENT,
        fehler: /** @type {Fehler} */ (fehler)?.message || String(fehler),
        hinweis:
          "Ohne Zustand weiss die Wache nicht, ob sie einen Einbruch schon gemeldet hat — " +
          "sie meldet ihn dann taeglich.",
      })
    );
    return { zustand: {}, lesbar: false };
  }
}

/**
 * Prueft die Laufzeit und meldet, wenn die Auffaelligkeit anhaelt.
 *
 * `melder` bekommt den fertigen Text — dieselbe Trennung wie in
 * `handle-erinnerung.js`: Die Wache entscheidet WAS gemeldet wird, nicht WIE.
 * @param {{ melder?: Melder|null, jetzt?: number }} [optionen]
 */
async function pruefeLaufzeit({ melder, jetzt = Date.now() } = {}) {
  const tage = await leseHistorie();
  if (!tage) return { gemeldet: false, grund: "historie-unlesbar" };
  /* Die Zeitgrenze kommt aus dem Einstellungssatz. Ohne Satz kann die Wache
     nicht bewerten — sie meldet das, statt gegen eine erfundene Grenze zu
     messen. */
  const { werte, modell } = await geltendeWerte();
  if (!werte) {
    console.error(JSON.stringify({ step: "laufzeit-wache", grund: "kein Einstellungssatz — nicht bewertbar" }));
    return { gemeldet: false, grund: "kein-einstellungssatz" };
  }
  /* Gemessen wird gegen die Grenze, die WIRKLICH gilt (Abnahme 19.11.2026,
     P2-3): Der Satz traegt 410 s, das Modell kuerzt (Large 3 300 s, Large 4
     200 s) — gegen 410 s waere „nah an der Grenze“ nie erreichbar. */
  const abDatum = new Date(jetzt - (AKTUELL_TAGE - 1) * TAG_MS).toISOString().slice(0, 10);
  const befund = bewerte(tage, wirksameZeitgrenzeMs(werte.singleLargeTimeoutMs, modell || MISTRAL_MODEL), abDatum);
  const heute = new Date(jetzt).toISOString().slice(0, 10);

  const { zustand, lesbar } = await leseZustand();

  if (!befund.auffaellig) {
    /* Erholung: Zaehler zuruecksetzen, damit ein spaeterer Einbruch wieder
       von vorne zaehlt. Ein Zaehler, der sich nie erholt, erzeugt Dauerrot
       (KERN 4). Tage ohne genug Analysen sind keine Erholung. */
    if (zustand.auffaelligSeit && befund.grund !== "zu-wenige-analysen")
      await schreibeZustand({ auffaelligSeit: null, gemeldetAm: null });
    return { gemeldet: false, grund: befund.grund, zahlen: befund.zahlen };
  }

  if (/** @type {number} */ (befund.langsameTage) < ANHALTEND_TAGE) {
    return {
      gemeldet: false,
      grund: "noch-nicht-anhaltend",
      langsameTage: befund.langsameTage,
      zahlen: befund.zahlen,
    };
  }
  /* Je Einbruch eine Nachricht, solange er anhaelt nach einer Woche die naechste. */
  if (zustand.gemeldetAm && Date.parse(heute) - Date.parse(zustand.gemeldetAm) < AKTUELL_TAGE * TAG_MS) {
    return { gemeldet: false, grund: "schon-gemeldet", zahlen: befund.zahlen };
  }

  return meldeEinbruch(befund, { melder, heute, seit: zustand.auffaelligSeit || heute, lesbar });
}

/** Einen anhaltenden Einbruch festhalten, melden und als gemeldet vermerken.
   @param {ReturnType<typeof bewerte>} befund
   @param {{ melder?: Melder|null, heute: string, seit: string, lesbar: boolean }} lage
     lesbar: der Zustand der Wache liess sich lesen */
async function meldeEinbruch(befund, { melder, heute, seit, lesbar }) {
  /* 07.10.2026: Laesst sich der Einbruch nicht FESTHALTEN, gilt das wie ein
     unlesbarer Zustand: gemeldet wird trotzdem, mit dem Ausfall im Grund. */
  const festgehalten = await schreibeZustand({ auffaelligSeit: seit });

  const text = baueMeldung(befund);
  if (!(await zugestellt(melder, text))) {
    /* P5-K04: nicht als gemeldet vermerken — der naechste Morgen versucht es
       wieder. Die Fehlerzeile dazu schreibt notify.js. */
    return { gemeldet: false, grund: "nicht-zugestellt", zahlen: befund.zahlen };
  }
  if (!lesbar || !festgehalten) return { gemeldet: true, grund: "zustand-unlesbar", text, zahlen: befund.zahlen };
  await schreibeZustand({ auffaelligSeit: seit, gemeldetAm: heute });
  return { gemeldet: true, grund: befund.grund, text, zahlen: befund.zahlen };
}

/** Nur ein ausdrueckliches `false` (sendeNtfy) oder ein Wurf heisst: nicht
   hinausgegangen.
   @param {Melder|null|undefined} melder
   @param {string} text */
async function zugestellt(melder, text) {
  if (typeof melder !== "function") return false;
  try {
    return (await melder(text)) !== false;
  } catch (_) {
    return false;
  }
}

module.exports = {
  pruefeLaufzeit,
  /* Fuer Tests */
  _bewerte: bewerte,
  _baueMeldung: baueMeldung,
  _MIN_ANALYSEN: MIN_ANALYSEN,
};
