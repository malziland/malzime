"use strict";

/**
 * mistral-ergebnis.js — aus der gelesenen Antwort der KI das Ergebnis bauen.
 *
 * Bestimmt das Alter (lesbar oder nicht), schreibt die verbindlichen Angaben
 * auf die Karten und setzt die beiden Profile zusammen. Reine Funktionen, kein
 * Netz; den Aufruf macht mistral.js. Abgetrennt von dort am 22.12.2026.
 */

const { STRING_BOUND_CATEGORY } = require("./json-repair");
const { ohneWerbeAbsagen } = require("./mistral-antwort");
const {
  hatAltersPlatzhalter,
  istAlterUnlesbar,
  hatLesbaresAlter,
  hatAltersversuch,
  ersterSatz,
  nachAlterssatz,
  ankerZusatz,
  alterNichtLesbarText,
  ohneZiffernKlammern,
} = require("./alters-lesbarkeit");

/* BIZ-001 (Audit 2026-08-10): Der Anker aus hard_facts wird VORANGESTELLT,
   nicht mehr eingesetzt. Vorher ueberschrieb er den ganzen Kartenwert — und
   warf damit den zweiten Satz weg, den der Prompt ausdruecklich verlangt:
   das konkrete, im Workshop vorfuehrbare Merkmal ("Deine Wangen sind noch
   rund und die Zaehne wirken gross fuers Gesicht"). Die v2.9-Messung
   "100 % Antworten mit konkretem Merkmal" wurde an der Modellantwort
   erhoben, nicht am ausgelieferten Ergebnis — auf der Karte kam sie nie an.
   Nebeneffekt vorher: Standard- und Beast-Modus zeigten an dieser Karte
   denselben nackten Anker. */
/* BLEIBT IM CODE — Notbremse gegen ueberlange Angaben der KI, kein Betriebswert. */
const ANKER_MAX = 120;
/** @param {unknown} anker
 * @param {unknown} modellwert */
function mitAnkerVoran(anker, modellwert) {
  const a = String(anker || "")
    .trim()
    .replace(/[.\s]+$/, "");
  if (!a) return String(modellwert || "");
  /* Der erste Satz der Modellantwort SOLL der Anker sein — er wird durch die
     verbindliche Fassung ersetzt, alles DANACH bleibt erhalten.
     Hat die Antwort gar keinen Satzabschluss, gibt es auch keinen zweiten
     Satz: dann bleibt es beim reinen Anker wie bisher, statt den Anker
     doppelt zu schreiben. Wo der Alterssatz endet, sagt dieselbe Regel wie
     bei der Altersauslese (nachAlterssatz) — nicht hinter "ca." oder "etw.". */
  const rest = nachAlterssatz(/** @type {string} */ (modellwert), a);
  /* BUG-2026-08-20-26: Der Anker wird NACH applyBounds vorangestellt und umging
     damit die Laengengrenze der Karte. Ein praepariertes Foto (Prompt-Injection
     ueber Bildinhalt) oder ein durchdrehendes Modell konnte so einen bis zu
     fuenfstellig langen Wert auf die Karte bringen — nachgemessen: 5000 Zeichen
     statt der zugesagten 800. Kein XSS (das Frontend maskiert), aber eine
     Anzeige, die die Seite sprengt, und eine Zusage, die nicht mehr stimmt.
     Der Anker selbst ist von Natur aus kurz ("34, weiblich"); 120 Zeichen sind
     grosszuegig. Danach gilt dieselbe Grenze wie fuer jeden Kartenwert. */
  /* An der Wortgrenze, nie mitten im Wort (P3-K07). */
  const ankerKurz = a.length <= ANKER_MAX ? a : a.slice(0, ANKER_MAX).replace(/[\s,;]+\S*$/, "");
  const zusammen = rest ? `${ankerKurz}. ${rest}` : ankerKurz;
  return zusammen.slice(0, STRING_BOUND_CATEGORY);
}

/** Text der Alterskarte eines Modus, wie ihn die KI geschrieben hat.
 * @param {KiAntwort} parsed
 * @param {"standard"|"beast"} modus */
function rohAlterskarte(parsed, modus) {
  const wert = parsed[modus]?.categories?.alter_geschlecht?.value;
  return typeof wert === "string" ? wert : "";
}

/** Was die Antwort ueber das Alter sagt: `{ ankerRoh, alterUnlesbar, alterAnker }`.

   Nicht lesbares Alter (17.09.2026, siehe alters-lesbarkeit.js): aus den
   ROHWERTEN bestimmt, bevor eine Karte umgeschrieben wird. Unlesbar ist das
   Alter, wenn der Anker ein Alterswort ohne lesbare Zahl enthaelt, oder
   wenn weder der Anker noch der erste Satz einer Karte ein lesbares Alter
   hat und der Anker oder eine Karte irgendwo einen Altersversuch zeigt
   (hatAltersversuch). Nur der ERSTE Satz einer Karte zaehlt als Altersangabe
   — eine Zahl im Beleg-Satz danach ("Trikot mit der Nummer acht") wird nicht
   als Alter gelesen, ist aber ein Altersversuch (SEC-2026-10-03-02).
   @param {KiAntwort} parsed
   @param {unknown} anker */
function bestimmeAlter(parsed, anker) {
  const ankerRoh = typeof anker === "string" ? anker : "";
  const rohKarten = [rohAlterskarte(parsed, "standard"), rohAlterskarte(parsed, "beast")];
  const ersteSaetze = rohKarten.map(ersterSatz);
  const saetze = ersteSaetze.filter(Boolean).join(" ");
  /* Ein Anker, der kein Text ist (Zahl, Liste, Objekt), wird mitgelesen, aber nie gezeigt. */
  const ankerMit = ankerRoh ? "" : ankerZusatz(anker, saetze);
  const ankerGelesen = ankerRoh || ankerMit;
  const irgendeinAlterLesbar = [ankerGelesen, ...ersteSaetze].some(hatLesbaresAlter);
  const alterUnlesbar =
    istAlterUnlesbar(ankerGelesen) || (!irgendeinAlterLesbar && [ankerGelesen, ...rohKarten].some(hatAltersversuch));

  /* Der verbindliche Altersanker aus hard_facts, getrennt von der Karte.
     Der Kinderschutz-Filter liest sein Alter hieraus statt aus dem
     Kartentext — seit BIZ-001 steht dort naemlich auch der Beleg-Satz, und
     eine Zahl darin ("der Kopf passt 7-mal in die Koerperhoehe") wuerde die
     Altersauslese sonst nach unten ziehen. */
  /* Hat der Anker kein lesbares Alter, bekommt der Filter den ersten Satz
     beider unveraenderten Karten — die niedrigste Zahl darin zaehlt; der
     Beleg-Satz bleibt draussen. */
  const alterAnker = hatLesbaresAlter(ankerRoh)
    ? ankerRoh
    : [saetze, ankerMit].filter(Boolean).join(" ") || ankerRoh || null;
  return { ankerRoh, alterUnlesbar, alterAnker };
}

/** Welche Altersangabe vorn auf der Karte steht: der Anker — ausser er nennt
   kein lesbares Alter und der erste Satz der Karte schon.
   @param {string} ankerRoh
   @param {string} wert */
function vorderAngabe(ankerRoh, wert) {
  const satz = ersterSatz(wert);
  return !hatLesbaresAlter(ankerRoh) && hatLesbaresAlter(satz) ? satz : ankerRoh;
}

/** Was die Alterskarte zeigt. Normalfall wie bisher: Anker vorn, Beleg-Satz
   des Modells dahinter. Hat der Anker kein lesbares Alter (etwa nur
   "weiblich"), der erste Satz der Karte aber schon, steht dieser vorn — der
   Anker wuerde das Alter sonst verdraengen. Traegt der Beleg-Satz einen
   Platzhalter, bleibt die Altersangabe allein stehen. Ist das Alter nicht
   lesbar, steht ein fester Satz da — nie ein geflickter Text mit Luecken.
   Dasselbe gilt, wenn ohne den Platzhalter nichts uebrig bleibt (Anker
   fehlt, Alter nur auf der anderen Karte): fester Satz, nie eine Karte
   ohne Text.
   @param {unknown} modellwert
   @param {{ ankerRoh: string, alterUnlesbar: boolean }} alter
   @param {Auftragstexte} prompts */
function alterskarteText(modellwert, { ankerRoh, alterUnlesbar }, prompts) {
  const wert = String(modellwert || "");
  const festerSatz = () => alterNichtLesbarText([ankerRoh, wert], prompts);
  if (alterUnlesbar) return festerSatz();
  const altersSatz = vorderAngabe(ankerRoh, wert);
  let text = mitAnkerVoran(altersSatz, wert);
  if (hatAltersPlatzhalter(text)) {
    text = mitAnkerVoran(altersSatz, "");
    if (!text.trim() || hatAltersPlatzhalter(text)) return festerSatz();
  }
  return ohneZiffernKlammern(text);
}

/** Schreibt die verbindlichen Angaben aus hard_facts auf die Karten. Mistral
   kann die Vorgabe ignorieren; hier garantieren wir Konsistenz in beiden Modi.
   @param {Karten} karten
   @param {unknown} herkunft
   @param {{ ankerRoh: string, alterUnlesbar: boolean }} alter
   @param {Auftragstexte} prompts */
function schreibeAngabenAufKarten(karten, herkunft, alter, prompts) {
  const karteAlter = karten.alter_geschlecht;
  if (karteAlter) karteAlter.value = alterskarteText(karteAlter.value, alter, prompts);
  if (herkunft && karten.herkunft) karten.herkunft.value = mitAnkerVoran(herkunft, karten.herkunft.value);
}

/** @param {unknown} wert
 * @returns {string[]} */
const alsListe = (wert) => (Array.isArray(wert) ? wert : []);

/** v2.7: ad_targeting kommt jetzt PRO MODUS aus dem Modell — Standard zeigt
   den passenden Lebensstil, Beast beutet die benannte Schwachstelle aus.
   Vorher landete eine einzige Liste in beiden Modi, was den Beast-Modus
   didaktisch entwertete (zynischer Text, brave Werbung darunter).
   Rueckfall auf die obere Liste, falls das Modell die alte Form liefert —
   dann ist es wie frueher, statt gar keiner Werbung.

   v2.8: manipulation_triggers ebenfalls pro Modus. Sie stehen im Frontend
   direkt neben der Werbung (public/js/render.js) — identische Trigger neben
   unterschiedlicher Werbung wirken widerspruechlich. Standard bleibt
   sachlich-aufklaerend, Beast beschreibt dieselben Hebel aus Taetersicht.
   Gleicher Rueckfall wie bei der Werbung: liefert das Modell die alte Form,
   gilt die obere Liste fuer beide Modi.
   @param {string[]} eigene
   @param {string[]} obere */
const eigeneOderObere = (eigene, obere) => (eigene.length > 0 ? eigene : obere);

/** @param {KiProfil|undefined} src
 * @param {{ herkunft?: unknown, alter: { ankerRoh: string, alterUnlesbar: boolean }, ads: string[], triggers: string[] }} gemeinsam
 * @param {Auftragstexte} prompts
 * @returns {Profil|null} */
function baueProfil(src, { herkunft, alter, ads, triggers }, prompts) {
  if (!src || !src.categories) return null;
  schreibeAngabenAufKarten(src.categories, herkunft, alter, prompts);
  return {
    categories: src.categories,
    profileText: src.profileText || "",
    ad_targeting: eigeneOderObere(ohneWerbeAbsagen(src.ad_targeting), ads),
    manipulation_triggers: eigeneOderObere(alsListe(src.manipulation_triggers), triggers),
  };
}

/**
 * Das Ergebnis einer Analyse aus der gelesenen (und ergaenzten) Antwort.
 * Schreibt dabei die Karten von `parsed` um. `absage` ist nur von Belang, wenn
 * beide Profile fehlen (job-pipelines.js).
 * @param {KiAntwort} parsed
 * @param {boolean} absage
 * @param {Auftragstexte} prompts
 * @returns {KiErgebnis}
 */
function baueErgebnis(parsed, absage, prompts) {
  const alter = bestimmeAlter(parsed, parsed.hard_facts?.alter_geschlecht);
  const gemeinsam = {
    herkunft: parsed.hard_facts?.herkunft,
    alter,
    ads: ohneWerbeAbsagen(parsed.ad_targeting),
    triggers: alsListe(parsed.manipulation_triggers),
  };
  return {
    normal: baueProfil(parsed.standard, gemeinsam, prompts),
    boost: baueProfil(parsed.beast, gemeinsam, prompts),
    absage,
    /* v2.2.x (Audit PRIV-002): subject + visible_text aus dem KI-JSON mitgeben,
       damit die Datenschutz-Warnung + das Tier-Easter-Egg im Single-Large-Pfad
       wieder funktionieren (server-seitige Verdrahtung in handle-process-job.js). */
    subject: typeof parsed.subject === "string" ? parsed.subject.trim().toUpperCase().slice(0, 20) : "",
    visibleText: typeof parsed.visible_text === "string" ? parsed.visible_text.slice(0, 500) : "",
    alterAnker: alter.alterAnker,
    alterUnlesbar: alter.alterUnlesbar,
  };
}

module.exports = { baueErgebnis };
