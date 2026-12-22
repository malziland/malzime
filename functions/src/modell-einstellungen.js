"use strict";

/**
 * modell-einstellungen.js — die Mistral-Modelle, die malziME benutzen darf, und
 * was am Aufruf je Modell anders ist. Aus config.js herausgeloest am
 * 19.12.2026; config.js reicht alles weiter.
 */

/** BLEIBT IM CODE — was je Modell am Aufruf anders ist, an einer Stelle.
   Large 4 denkt vor jeder Antwort nach, und das Nachdenken zaehlt zu den
   Antwort-Token. Die kleinste Stufe ist seit Oktober 2026 "low"; "none" lehnt
   Mistral ab (gemessen 31.10.2026, HTTP 400). Deshalb braucht der kleine
   Werbe-Aufruf dort mehr Platz: Bei 600 Token brach er in 13 von 42 Laeufen ab.
   Ein unbekanntes Modell bekommt nichts dazu: Der Aufruf bleibt wie bisher.

   MODELL UND WERTE SIND VERKNUEPFT (19.11.2026, Vorgabe Christoph: „Da
   vergessen wir wieder irgendetwas“). Was vom Modell abhaengt, steht HIER und
   wechselt mit dem gewaehlten Modell von selbst mit:
     analyseZeitgrenzeMs  wie lange ein Analyse-Aufruf dieses Modells laufen
                          darf (der kleinere Wert aus diesem und
                          singleLargeTimeoutMs im Einstellungssatz gilt)
     mindestAusgabeToken  so viel Text muss der Einstellungssatz diesem Modell
                          mindestens erlauben (singleLargeMaxTokens)
     dauerFaktor          Ersatz-Wartezeit ohne Messung (siehe unten)
     tippAnlaufMs         Anlauf des Tippens in der Live-Anzeige (Browser)
   Nur wo noetig (fehlt es, gilt der Aufruf wie bei Large 3):
     ausgabeToken         eigene Antwortgrenze statt singleLargeMaxTokens
     ohneTemperatur       das Modell lehnt `temperature` ab
     kurzauftrag          eigener Auftrag mit festem Antwortschema
                          (kurzauftrag.js)
     zusageBelegt         fuer dieses Modell ist belegt, dass Mistral nichts
                          speichert; jedes andere rechnet erst nach bestaetigter
                          Zusage (modellHindernis unten)
   Der Einstellungssatz in Firestore haelt Werte, die fuer JEDES Modell hier
   passen; das prueft betriebsprofil-kopplung.test.js am produktiven Satz.
   Beim Lesen aus Firestore prueft betriebsprofil-kopplung.js den Satz gegen
   das gewaehlte Modell und lehnt ihn ab, wenn er nicht passt — dann
   meldet sich die satzWache, statt dass Antworten still abgeschnitten werden.
   Gleichzeitige Analysen und Warteschlangen-Rate bleiben modellunabhaengig:
   Die Bremse ist Mistrals Grenze je Minute (produktiv-satz.js).
   @type {Record<string, ModellEinstellung>} */
const MODELL_EINSTELLUNGEN = {
  /* 300 s und 5000 Token: die Werte, mit denen Large 3 bis 01.11.2026 lief
     (rund 2.800 Ausgabe-Token je Analyse, gemessen 19.11.2026). */
  "mistral-large-2512": {
    zusageBelegt: true,
    aufrufZusatz: {},
    werbeMaxTokens: 600,
    werbeZeitgrenzeMs: 30_000,
    analyseZeitgrenzeMs: 300_000,
    mindestAusgabeToken: 5000,
    /* Satz traegt 80 s (Large 4); Large 3 am 19.11.2026: 37–39 s. Der Faktor
       steht hier, damit derselbe Satz fuer beide Modelle gilt (durchsatz.js). */
    dauerFaktor: 0.5,
    /* Anlauf bis 01.11.2026, abgenommen im Live-Test 11.08.2026. */
    tippAnlaufMs: 25_000,
  },
  /* Braucht seit 21.12.2026 dieselbe Freigabe wie Nano (P4-K01): Ob die Zusage
     fuer Large 4 gilt, ist nicht belegt.
     Lasttest 31.10.2026, 30 zugleich: Fertige Analysen brauchten bis 170 s, zwei
     hingen bis zur Zeitgrenze von 280 s, dieselben Fotos liefen sonst durch.
     Darum 200 s und ein zweiter Versuch statt langem Warten. Die Werbung lief
     unter Last in ihre 30 s; 45 s kosten nur, wenn Mistral haengt. */
  "mistral-large-4": {
    aufrufZusatz: { reasoning_effort: "low" },
    werbeMaxTokens: 8000,
    werbeZeitgrenzeMs: 45_000,
    analyseZeitgrenzeMs: 200_000,
    neuversuchBeiZeitgrenze: true,
    /* Das Nachdenken zaehlt zu den Antwort-Token: 31.10.2026 rund 10.500 je
       Analyse, Spitze 15.500; 19.11.2026 bis 12.100. */
    mindestAusgabeToken: 16000,
    dauerFaktor: 1 /* Satzwert 80 s ist an Large 4 gemessen */,
    tippAnlaufMs: 2000 /* Text kommt erst kurz vor Schluss (01.11.2026) */,
  },
  /* MISTRAL 5 NANO — VORBEREITET, NICHT IN BETRIEB (19.12.2026). Vorgesehener
     Nachfolger von Large 3 (Abschaltung 30.04.2027). Solange Mistral es als
     Vorschau fuehrt, gilt dafuer die Zusage nicht, dass nichts gespeichert
     wird; deshalb ohne zusageBelegt. Messung 19.12.2026 (14 Fotos, je drei
     Laeufe): Median 44 s, laengste 65 s, 42 von 42 vollstaendig, hoechstens
     13.800 Antwort-Token (Nachdenken zaehlt mit). Jede Temperatur ausser 1
     lehnt Mistral ab (HTTP 400). */
  "mistral-5-nano": {
    aufrufZusatz: { reasoning_effort: "low" },
    ohneTemperatur: true,
    kurzauftrag: true,
    ausgabeToken: 24_000,
    werbeMaxTokens: 8000,
    werbeZeitgrenzeMs: 45_000,
    analyseZeitgrenzeMs: 200_000,
    neuversuchBeiZeitgrenze: true,
    mindestAusgabeToken: 16000,
    dauerFaktor: 0.6 /* Satzwert 80 s; gemessen 44 s */,
    tippAnlaufMs: 2000 /* erster Text nach rund 31 s, fertig nach 44 s */,
  },
};
const ERLAUBTE_MODELLE = Object.freeze(Object.keys(MODELL_EINSTELLUNGEN)); /* genau die mit Einstellungen */
/* Mistral haengt einer veroeffentlichten Fassung oft eine vierstellige Nummer an
   (wie mistral-large-2512). Fuer Nano ist auch dieser Name erlaubt, damit die
   Freigabe von Mistral keine neue Auslieferung braucht. */
const NANO_FASSUNG = /^mistral-5-nano-\d{4}$/;
/** @param {string} modell */
const familie = (modell) => (NANO_FASSUNG.test(modell) ? "mistral-5-nano" : modell);
/** @param {string} modell */
const modellEinstellungen = (modell) =>
  (ERLAUBTE_MODELLE.includes(familie(modell)) && MODELL_EINSTELLUNGEN[familie(modell)]) ||
  MODELL_EINSTELLUNGEN["mistral-large-2512"];
/** Die Zeitgrenze, die fuer einen Analyse-Aufruf WIRKLICH gilt — die eine Rechnung.
 * @param {number} satzMs
 * @param {string} m */
const wirksameZeitgrenzeMs = (satzMs, m) => Math.min(satzMs, modellEinstellungen(m).analyseZeitgrenzeMs || satzMs);

/** DARF DIESES MODELL RECHNEN? `null` = ja, sonst der Grund. `freigabe` ist das
   Feld `modellFreigabe` neben `modell` in config/betriebsprofil: der volle Name
   des Modells, fuer das die Datenschutz-Zusage bestaetigt ist. Es wird mit dem
   Umschalten geschrieben (scripts/modell-umschalten.js --zusage-bestaetigt) und
   gilt nur fuer genau diesen Namen. Gesperrt ist die Vorgabe: Ein neues Modell
   braucht die Freigabe, bis jemand den Beleg eintraegt (P4-K01).
   @param {unknown} modell
   @param {unknown} freigabe */
function modellHindernis(modell, freigabe) {
  if (typeof modell !== "string" || !ERLAUBTE_MODELLE.includes(familie(modell))) {
    return `Modell ${JSON.stringify(modell)} ist nicht erlaubt (erlaubt: ${ERLAUBTE_MODELLE.join(", ")})`;
  }
  if (!modellEinstellungen(modell).zusageBelegt && freigabe !== modell) {
    return `Modell ${JSON.stringify(modell)} ist nicht freigegeben (Feld modellFreigabe fehlt oder nennt ein anderes; docs/RUNBOOK.md, Abschnitt 3c)`;
  }
  return null;
}

module.exports = { MODELL_EINSTELLUNGEN, ERLAUBTE_MODELLE, modellEinstellungen, modellHindernis, wirksameZeitgrenzeMs };
