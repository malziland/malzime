"use strict";

/**
 * betriebsprofil.js — Betriebswerte aus Firestore, als benannte Saetze.
 *
 * Die Werte haengen zusammen (Parallelitaet, Zeitgrenzen, Textmengen); deshalb
 * gibt es VOLLSTAENDIGE Saetze statt einzelner Schalter, und umgestellt wird
 * ein Feld: der Name des aktiven Satzes. Jeder Satz durchlaeuft beim Laden
 * die Kopplungspruefungen unten (pruefe); ein Satz, der sie nicht besteht,
 * wird abgelehnt.
 *
 * KEINE RUECKFALLWERTE IM CODE (Entscheidung des Nutzers, 30.08.2026): Ohne
 * gueltigen Satz laeuft keine Analyse. Der Satz muss in der Datenbank liegen,
 * BEVOR eine Fassung ausgeliefert wird, die ihn braucht. Ein Notanker im Code
 * wurde bewusst wieder entfernt — jeder Auftrag liegt selbst in Firestore;
 * faellt die Datenbank aus, laeuft ohnehin keine Analyse.
 *
 * VIER OBERGRENZEN IN FELDER SIND ZUSAGEN, keine Plausibilitaetsgrenzen:
 * jobAufbewahrungMs (2 h), zustellfensterMs (15 min), adressfensterMs
 * (10 min), stundenfensterMinuten (60) stehen so auf oeffentlichen Seiten
 * (Wortlaut je Feld: docs/BETRIEBSPROFILE.md). Der Satz kann sie nur
 * verkuerzen; wer sie anheben will, aendert zuerst die Seite.
 *
 * DAS MODELL (seit 19.11.2026, Vorgabe Christoph): Das Feld `modell` im
 * Dokument (neben `aktiv`) waehlt, welches Mistral-Modell rechnet — nur eines
 * aus ERLAUBTE_MODELLE (modell-einstellungen.js), sonst wird der Satz abgelehnt. Fehlt es,
 * gilt MISTRAL_MODEL aus config.js. Der aktive Satz muss zum Modell passen
 * (betriebsprofil-kopplung.js); Zeitgrenze und Textmenge je Modell stehen in
 * config.js und wechseln mit. Umschalten: docs/RUNBOOK.md, Abschnitt 3c.
 *
 * Was bewusst KEINE Einstellung ist (Upload-Grenze, Feldlaengen der
 * Fehlererfassung, EU-Endpunkt, Function-Zeitlimit, gemessenes
 * Mistral-Tempo) und warum: docs/BETRIEBSPROFILE.md, Abschnitt "Was
 * ausdruecklich nicht einstellbar ist". Die Vorgeschichte (gestrichener
 * Einzelschalter-Vorschlag vom 18.08.2026, HOURLY_LIMIT, Warteschlange bei
 * Google) steht dort ebenfalls — hier nur einmal, nicht zweimal.
 */

const { leseEinstellungsdokument, naechsterLesevorgangIstDerErste } = require("./betriebsprofil-lesen");
const { MISTRAL_MODEL, modellHindernis } = require("./config");
/* Welche Werte zusammenpassen muessen, und die festen Groessen dazu. */
const kopplung = require("./betriebsprofil-kopplung");

/* Wie die Feature-Flags: kurz genug, dass eine Umstellung in Sekunden wirkt,
   lang genug, dass nicht jeder Aufruf Firestore liest. */
const CACHE_MS = 30 * 1000;
/* WELCHE WERTE EIN EINSTELLUNGSSATZ TRAEGT.
   Alle sind PFLICHT. Es gibt keine Kann-Felder und keine Rueckfallwerte mehr:
   Ein halber Satz ist ein kaputter Satz, und ein Wert, der an zwei Orten
   steht, laeuft frueher oder spaeter auseinander.

   Vorgabe des Nutzers (30.08.2026): "Jeder Wert darf nur einmal vorkommen,
   und dieser muss aus dem Store geliefert werden. Weitere Konstanten oder
   Uebergabewerte darf es so nicht geben."

   Was hier NICHT steht, ist bewusst keine Einstellung — siehe Kopf der Datei. */
const FELDER = {
  /* --- 1. Die KI-Aufrufe: wie lange, wie viel Text --- */
  mistralTimeoutMs: { min: 5000, max: 540000 },
  singleLargeTimeoutMs: { min: 5000, max: 540000 },
  singleLargeMaxTokens: { min: 100, max: 100000 },
  requestBudgetMs: { min: 5000, max: 540000 },

  /* --- 2. Andrang: wie viele wir gleichzeitig und pro Stunde einlassen --- */
  parallelitaet: { min: 1, max: 100 },
  /* Die Rate, mit der die Warteschlange Auftraege LOSSCHICKT (Auftraege pro
     Sekunde). Sie steht hier, weil sie die eigentliche Bremse gegen das
     Mistral-Limit ist — und weil sie sonst nur per gcloud-Befehl aenderbar
     waere, also nicht im laufenden Betrieb.

     Der Wert wird von der `satzWache` in die echte Cloud-Tasks-Queue
     uebertragen; er beschreibt also nicht bloss, er STELLT.

     Rechnung: Mistral-Limit (Aufrufe/s) geteilt durch 2, weil jede Analyse
     zwei Aufrufe macht (Analyse + Beast-Werbung), dazu Abstand zur Grenze.
     Heutiger Wert und Begruendung: produktiv-satz.js.

     OBERGRENZE 5: Darueber liegt keine Mistral-Stufe, die wir haben koennten;
     ein Tippfehler wuerde sonst Kosten und Fehler erzeugen, bevor jemand
     hinsieht. */
  queueRatePerSekunde: { min: 0.01, max: 5 },
  warteschlangeTiefe: { min: 1, max: 10000 },
  durchschnittsdauerSekunden: { min: 1, max: 3600 },
  stundenlimit: { min: 1, max: 100000 },
  /* OBERGRENZE = ZUSAGE: Die Statistik-Seite zeigt "Analysen in der letzten
     Stunde". Ein groesseres Fenster hiesse: laenger aufbewahrte Zeitstempel,
     als zugesagt. */
  stundenfensterMinuten: { min: 1, max: 60 },
  adressLimit: { min: 1, max: 100000 },
  /* OBERGRENZE = ZUSAGE: Die Datenschutzerklaerung sagt zur IP-Adresse "Rund
     10 Minuten, nur im Arbeitsspeicher, nie auf einer Festplatte". Ein
     laengeres Fenster waere eine laengere Speicherung — der Satz kann das
     Fenster nur verkuerzen. */
  adressfensterMs: { min: 1000, max: 10 * 60 * 1000 },

  /* --- 3. Der Notaufschlag fuer einen ueberfuellten Workshop --- */
  boostFaktor: { min: 1, max: 20 },
  boostFristMs: { min: 60 * 1000, max: 24 * 60 * 60 * 1000 },

  /* --- 4. Ruecksicht auf Mistral: nicht mehr schicken, als die dort erlauben --- */
  drosselMaxParallel: { min: 1, max: 100 },
  drosselWartelimitMs: { min: 1000, max: 30 * 60 * 1000 },
  tokenAbstandGrossMs: { min: 1, max: 60 * 1000 },
  /* WENN MISTRAL ABLEHNT (429) ODER KURZ WEG IST (502/503/504): Wartezeit vor
     der ersten Wiederholung; jede weitere wartet doppelt so lang. Die Reihe
     10, 20, 40, 80 s ist am Vorfall vom 08.09.2026 nachgerechnet (siehe
     produktiv-satz.js). Die Summe aller Wartezeiten muss zusammen mit dem
     Hauptaufruf ins Gesamtbudget passen — Kopplungsregel in pruefe(). */
  ueberlastWarteMs: { min: 1000, max: 120 * 1000 },
  ueberlastVersuche: { min: 1, max: 10 },

  /* --- 5. Fristen: wie lange etwas liegen bleibt, bis aufgeraeumt wird ---

     ACHTUNG, HIER IST DIE OBERGRENZE SELBST EINE ZUSAGE:
     Die Datenschutzerklaerung sagt zu Foto und Profil: "Wird es nie
     abgeholt: nach rund 2 Stunden." Waere hier eine
     hoehere Grenze erlaubt, liesse sich diese Zusage mit einem einzigen
     Datenbankeintrag brechen — ohne Commit, ohne Spur im Quelltext.

     Die Grenze ist deshalb die Zusage: Der Einstellungssatz kann die Frist
     nur VERKUERZEN, nie verlaengern. (Befund aus dem eigenen Review,
     30.08.2026 — die Frist war zuvor bis 7 Tage einstellbar.) */
  jobAufbewahrungMs: { min: 60 * 1000, max: 2 * 60 * 60 * 1000 },
  /* OBERGRENZE = ZUSAGE: "Rund 15 Minuten, nachdem dein Browser es abgeholt
     hat." Fuenfzehn Minuten sind der heutige Wert und zugleich die Zahl,
     die der Text nennt. Wer mehr braucht, aendert ZUERST die
     Datenschutzerklaerung — nicht diesen Wert. */
  zustellfensterMs: { min: 60 * 1000, max: 15 * 60 * 1000 },
  livenessGnadenfristMs: { min: 30 * 1000, max: 60 * 60 * 1000 },
  verarbeitungsZeitlimitMs: { min: 60 * 1000, max: 60 * 60 * 1000 },
  wartendesHoechstalterMs: { min: 60 * 1000, max: 24 * 60 * 60 * 1000 },
  aufraeumStapel: { min: 1, max: 5000 },
  ticketGueltigkeitMs: { min: 60 * 1000, max: 24 * 60 * 60 * 1000 },
};

const PFLICHTFELDER = /** @type {Array<keyof typeof FELDER>} */ (Object.keys(FELDER));

/* DIE ZWEI LOESCHFRISTEN DER ZUSAGE (PRIV-2026-10-03-26). Keine zweiten Zahlen,
   sondern die Obergrenzen von oben unter eigenem Namen. Der Aufraeumdienst
   nimmt sie, wenn kein gueltiger Satz vorliegt: Geloescht wird dann nach der
   Zusage selbst, statt gar nicht. Das sind keine Rueckfallwerte fuer den
   Betrieb — ohne gueltigen Satz laeuft weiterhin keine Analyse. */
const ZUSAGE_LOESCHFRISTEN = Object.freeze({
  jobAufbewahrungMs: FELDER.jobAufbewahrungMs.max,
  zustellfensterMs: FELDER.zustellfensterMs.max,
});

/** @type {GeltenderSatz} */
let cache = { zeit: 0, werte: null, quelle: "code" };
/** DER ZULETZT GUELTIG GELESENE SATZ (BUG-2026-10-03-32). Kann der Satz gerade
   nicht GELESEN werden (Zeitlimit, Verbindung), gilt dieser Stand weiter — er
   stammt aus der Datenbank, nicht aus dem Code, ist also kein Rueckfallwert im
   Sinn der Regel oben. Ein fehlendes oder abgelehntes Dokument verwirft ihn
   sofort: Dann ist der Satz wirklich ungueltig.
   Vorher bekamen bei einem einzelnen traegen Zugriff alle, die im selben
   Augenblick hochluden, "Einstellung stimmt nicht, in ein paar Minuten
   nochmal" — obwohl der naechste Versuch sofort gelang.
   @type {Lesestand|null} */
let letzterGueltiger = null;
/* Scheiterte der juengste Leseversuch? Fuer den Aufraeumdienst, der Laeufe ohne
   frisch gelesene Betriebswerte zaehlt (handle-reap.js). */
let leseversuchGescheitert = false;
/* BLEIBT IM CODE — Schutzgrenze, keine Einstellung: Nach einem gescheiterten
   Leseversuch wird der letzte gueltige Stand so lange ohne neuen Zugriff
   ausgegeben. Kurz, damit sich eine Stoerung in Sekunden heilt; lang genug,
   dass eine Anfrage, die den Satz an mehreren Stellen braucht (der Einlass an
   drei), nicht an jeder wieder bis zum Zeitlimit wartet. */
const NEUVERSUCH_NACH_LESEFEHLER_MS = 5000;
/** Laeuft gerade ein Lesevorgang? Dann warten alle weiteren darauf, statt
   selbst zu lesen.

   BEFUND aus dem Lasttest (30.08.2026): Ohne das erzeugten 50 gleichzeitige
   Analysen 50 Datenbankzugriffe statt einem. Der Zwischenspeicher greift erst,
   wenn der erste Lesevorgang FERTIG ist — bei einer Klasse, die zeitgleich
   hochlaedt, ist er das noch nicht. Sichtbar nur unter Last.
   @type {Promise<GeltenderSatz>|null} */
let laufenderLesevorgang = null;
/** Zuletzt protokollierter Zustand — verhindert tausende gleiche Eintraege.
 * @type {string | null} */
let letzterZustand = null;

/**
 * Prueft einen Satz Werte auf Widerspruchsfreiheit.
 * Reine Rechnung, ohne Firestore — damit ohne Netzwerk pruefbar.
 *
 * Gibt `null` zurueck, wenn alles stimmt, sonst den Grund im Klartext.
 * @param {Partial<Record<string, unknown>>} werte
 * @param {string} [modell]
 */
function pruefe(werte, modell = MISTRAL_MODEL) {
  /* Vollstaendigkeit zuerst: Ohne diese Werte kann keine Analyse laufen. */
  for (const name of PFLICHTFELDER) {
    if (werte[name] === undefined) return `${name} fehlt — ohne diesen Wert laeuft keine Analyse`;
  }
  for (const [name, wert] of Object.entries(werte)) {
    if (typeof wert !== "number" || !Number.isFinite(wert) || wert <= 0) {
      return `${name} ist keine positive Zahl (${JSON.stringify(wert)})`;
    }
  }
  /* Plausibilitaetsgrenzen — fangen Tippfehler und Unfug ab. */
  for (const [name, g] of Object.entries(FELDER)) {
    if (werte[name] === undefined) continue;
    if (/** @type {number} */ (werte[name]) < g.min || /** @type {number} */ (werte[name]) > g.max) {
      return `${name} (${werte[name]}) liegt ausserhalb des plausiblen Bereichs ${g.min}–${g.max}`;
    }
  }
  /* Was zusammenpassen muss: betriebsprofil-kopplung.js. */
  return kopplung.pruefeKopplungen(/** @type {Betriebswerte} */ (werte), modell);
}

/**
 * Liest die Felder eines Satzes heraus. Unbekannte Felder werden ignoriert —
 * ein Tippfehler im Dokument darf nichts einschleusen.
 *
 * Fehlende PFLICHTFELDER werden NICHT ersetzt: Seit die Werte ausschliesslich
 * aus Firestore kommen (30.08.2026), gibt es nichts, womit man sie ersetzen
 * koennte. Ein unvollstaendiger Satz wird abgelehnt.
 * @param {Felder|null|undefined} satz
 * @returns {Partial<Betriebswerte>}
 */
function felderLesen(satz) {
  /** @type {Partial<Betriebswerte>} */
  const werte = {};
  if (!satz || typeof satz !== "object") return werte;
  for (const name of PFLICHTFELDER) {
    if (typeof satz[name] === "number") werte[name] = satz[name];
  }
  return werte;
}

/**
 * Liest die geltenden Betriebswerte.
 *
 * Ohne Werte endet: kein Dokument · kein aktives Profil · Profil unbekannt ·
 * Pruefung fehlgeschlagen · Firestore nicht lesbar und noch nie gueltig gelesen.
 * Ist Firestore nur GERADE nicht lesbar, gilt der zuletzt gueltig gelesene Satz
 * weiter (`letzterStand: true` in der Antwort, siehe letzterGueltiger).
 */
/** Eine Kopie herausgeben, nie den zwischengespeicherten Satz selbst.

   BEFUND (Grenzfall-Pruefung 30.08.2026): Ohne das konnte ein Aufrufer die
   Werte veraendern — und traf damit ALLE, die denselben Satz halten. In einem
   Workshop haette ein einziger Fehlgriff die Werte aller laufenden Analysen
   verbogen, ohne Spur im Protokoll.
   @param {GeltenderSatz} stand
   @returns {GeltenderSatz} */
function alsKopie(stand) {
  return { ...stand, werte: stand.werte ? { ...stand.werte } : null };
}

/** @returns {Promise<GeltenderSatz>} */
async function geltendeWerte() {
  const jetzt = Date.now();
  if (cache.werte && jetzt - /** @type {number} */ (cache.zeit) < CACHE_MS) return alsKopie(cache);
  /* Ein zweiter Aufrufer waehrend des Lesens haengt sich an, statt selbst zu
     lesen (siehe laufenderLesevorgang). */
  if (laufenderLesevorgang) return laufenderLesevorgang.then(alsKopie);
  laufenderLesevorgang = leseFrisch(jetzt).finally(() => {
    laufenderLesevorgang = null;
  });
  return laufenderLesevorgang;
}

const OHNE_WERTE = Object.freeze({ werte: null, quelle: "fehlt", grund: null, profil: null, modell: null });
/** @param {string} grund
 * @returns {GeltenderSatz} */
const abgelehnt = (grund) => ({ ...OHNE_WERTE, grund });

/** Was im Dokument steht: der gueltige aktive Satz — oder der Grund, warum es keinen gibt.
 * @param {import("firebase-admin/firestore").DocumentSnapshot} snap
 * @returns {GeltenderSatz} */
function satzAusDokument(snap) {
  if (!snap.exists) return abgelehnt("kein Dokument");
  const daten = snap.data() || {};
  const aktiv = typeof daten.aktiv === "string" ? daten.aktiv : null;
  const profile = daten.profile && typeof daten.profile === "object" ? daten.profile : {};
  const modell = daten.modell === undefined ? MISTRAL_MODEL : daten.modell;
  const hindernis = modellHindernis(modell, daten.modellFreigabe);
  if (hindernis) return abgelehnt(hindernis);
  if (!aktiv) return abgelehnt("kein aktives Profil benannt");
  if (!profile[aktiv]) return abgelehnt(`Profil "${aktiv}" ist nicht hinterlegt`);
  const werte = felderLesen(profile[aktiv]);
  const fehler = pruefe(werte, modell);
  if (fehler) return abgelehnt(`Profil "${aktiv}" abgelehnt: ${fehler}`);
  return /** @type {GeltenderSatz} */ ({ werte, quelle: "firestore", grund: null, profil: aktiv, modell });
}

/** Merkt den gueltigen Stand. Nur GERADE nicht lesbar: Der letzte gueltige gilt
   weiter, falls es einen gibt. Alles andere ohne Werte (kein Dokument, kein
   aktives Profil, abgelehnt) macht ihn ungueltig.
   @param {GeltenderSatz} ergebnis
   @param {boolean} nichtLesbar
   @param {number} jetzt */
function merkeStand(ergebnis, nichtLesbar, jetzt) {
  leseversuchGescheitert = nichtLesbar;
  if (ergebnis.werte)
    letzterGueltiger = { werte: ergebnis.werte, profil: ergebnis.profil, modell: ergebnis.modell, gelesen: jetzt };
  else if (!nichtLesbar) letzterGueltiger = null;
}

/** PROTOKOLL — nur bei ZUSTANDSWECHSEL.
   Ohne diese Zeilen waere ein abgelehnter Satz unsichtbar: Es liefe einfach
   keine Analyse mehr, und niemand koennte sagen warum. Bei jedem Aufruf zu
   protokollieren waere aber genauso wertlos — bei einem Workshop entstuenden
   tausende gleiche Eintraege, in denen der eine wichtige untergeht.

   DATENSCHUTZ: Hier stehen ausschliesslich der Name des Einstellungssatzes,
   die Herkunft und der Ablehnungsgrund. Keine Nutzerdaten, keine Adressen,
   keine Bildinhalte — der Satz enthaelt nur Zahlen und einen selbstgewaehlten
   Namen.
   @param {GeltenderSatz} ergebnis
   @param {boolean} nichtLesbar */
function protokolliereWechsel(ergebnis, nichtLesbar) {
  const { werte, quelle, profil, modell, grund } = ergebnis;
  const zustand = `${quelle}|${profil}|${modell}|${grund}`;
  if (letzterZustand === zustand) return;
  letzterZustand = zustand;
  const zeile = {
    step: "betriebsprofil",
    quelle,
    profil: profil || null,
    modell: modell || null,
    grund: grund || null,
  };
  if (werte) {
    /* Die geltenden Zahlen mitschreiben — bei einem Vorfall ist die erste
       Frage, mit welchen Werten gearbeitet wurde. */
    const zahlen = { zeitgrenzeMs: werte.singleLargeTimeoutMs, maxTokens: werte.singleLargeMaxTokens };
    console.log(JSON.stringify({ ...zeile, ...zahlen }));
  } else if (nichtLesbar) {
    warneNichtLesbar(zeile);
  } else {
    console.error(JSON.stringify(zeile));
  }
}

/** Kein gueltiger Satz = keine Analyse. Nur GERADE nicht lesbar heilt sich beim
   naechsten Aufruf und ist eine Warnung; alles andere alarmiert (SECURITY-MODEL, 07.09.2026).
   Die Warnung sagt, ob der letzte gueltige Stand weiter gilt und wie alt er
   ist — eine Zahl, sonst nichts.
   @param {object} zeile */
function warneNichtLesbar(zeile) {
  const letzterStand = letzterGueltiger !== null;
  const alter = letzterStand ? { standAlterMs: Date.now() - /** @type {Lesestand} */ (letzterGueltiger).gelesen } : {};
  console.warn(JSON.stringify({ ...zeile, severity: "WARNING", letzterStand, ...alter }));
}

/* Der letzte gueltige Stand als Zwischenspeicher: kurz festhalten, dann neu
   lesen (NEUVERSUCH_NACH_LESEFEHLER_MS). */
function weiterMitLetztem() {
  const { werte, profil, modell } = /** @type {Lesestand} */ (letzterGueltiger);
  const zeit = Date.now() - CACHE_MS + NEUVERSUCH_NACH_LESEFEHLER_MS;
  return { zeit, werte, quelle: "firestore", grund: null, profil, modell, letzterStand: true };
}

/** @param {number} jetzt */
async function leseFrisch(jetzt) {
  let ergebnis;
  try {
    ergebnis = satzAusDokument(await leseEinstellungsdokument());
  } catch (fehler) {
    ergebnis = abgelehnt(`nicht lesbar: ${String(/** @type {Fehler} */ (fehler).message)}`);
  }
  const nichtLesbar = !ergebnis.werte && String(ergebnis.grund).startsWith("nicht lesbar");
  merkeStand(ergebnis, nichtLesbar, jetzt);
  protokolliereWechsel(ergebnis, nichtLesbar);

  cache = nichtLesbar && letzterGueltiger !== null ? weiterMitLetztem() : { zeit: jetzt, ...ergebnis };
  return alsKopie(cache);
}

/* Fuer den Aufraeumdienst: true, wenn der juengste Leseversuch dieser Instanz
   scheiterte — die Werte stammen dann aus dem letzten gueltigen Stand oder
   fehlen. Liest nicht selbst. */
function letzterLeseversuchGescheitert() {
  return leseversuchGescheitert;
}

/* Fuer Tests: Cache leeren, damit jede Pruefung frisch liest. Der Warmlauf
   wird MITZURUECKGESETZT — sonst hiesse "frisch" hier etwas anderes als nach
   einem echten Instanzstart, und der Unterschied zwischen erstem und
   spaeterem Lesevorgang waere nicht pruefbar. */
function _cacheLeeren({ warmBleiben = false } = {}) {
  letzterZustand = null;
  cache = { zeit: 0, werte: null, quelle: "code" };
  /* Auch der letzte gueltige Stand wird vergessen: Wer hier leert (die Wache am
     Dokument, die Tests), will wissen, was JETZT in der Datenbank steht. */
  letzterGueltiger = null;
  leseversuchGescheitert = false;
  /* warmBleiben=true simuliert eine Instanz, die schon einmal gelesen hat:
     Der Cache ist abgelaufen, die Verbindung steht aber. Nur so laesst sich
     pruefen, dass im LAUFENDEN Betrieb weiterhin 2000 ms gelten. */
  if (!warmBleiben) naechsterLesevorgangIstDerErste();
}

module.exports = {
  geltendeWerte,
  letzterLeseversuchGescheitert,
  PFLICHTFELDER,
  ZUSAGE_LOESCHFRISTEN,
  _pruefe: pruefe,
  _felderLesen: felderLesen,
  _cacheLeeren,
  _FELDER: FELDER,
  _WERBE_AUFRUF_HOECHSTENS_MS: kopplung.WERBE_AUFRUF_HOECHSTENS_MS,
  _RESERVE_NACH_ANALYSE_MS: kopplung.RESERVE_NACH_ANALYSE_MS,
  _KARENZ_MINDESTENS_MS: kopplung.KARENZ_MINDESTENS_MS,
};
