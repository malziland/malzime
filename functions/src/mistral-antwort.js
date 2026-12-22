"use strict";

/**
 * mistral-antwort.js — Antworten der KI auseinandernehmen.
 *
 * HERAUSGELOEST AUS mistral.js am 31.08.2026. Grund: Die Datei war auf 1681
 * Zeilen gewachsen und vermischte vier Dinge — mit Mistral reden, die Antwort
 * zerlegen, den Ein-Aufruf-Weg, den Drei-Aufruf-Weg. Wer eine Zeile im Parser
 * aendert, musste die ganze Datei lesen.
 *
 * Hier stehen ausschliesslich REINE FUNKTIONEN: Text rein, Daten raus. Kein
 * Netz, keine Zeitgrenzen, kein Zustand. Genau deshalb lassen sie sich als
 * Erstes trennen — sie haengen an nichts.
 */

/* Die Schluessel, nach denen im angefangenen JSON gesucht wird. Sie stehen
   hier und nicht beim Aufrufer: Sie beschreiben das FORMAT der Antwort, und
   das Format auseinanderzunehmen ist die Aufgabe dieser Datei. */
const PROFILE_TEXT_SCHLUESSEL = '"profileText"';
/* FEATURE-2026-08-29-01: Unter jedem Kartenschluessel steht der Text in `value`. */
const KARTEN_WERT_SCHLUESSEL = '"value"';
const KARTEN_LABEL_SCHLUESSEL = '"label"';

/**
 * Sucht ab `abIdx` das NAECHSTE `"profileText"`-Vorkommen im JSON-Praefix und
 * scannt dessen String-Wert escape-bewusst bis zum letzten KOMPLETT
 * angekommenen Zeichen. Ein Vorkommen — eine geprüfte Escape-Behandlung:
 * extrahiereLiveText ruft diese Funktion fuer das erste UND das zweite Feld,
 * statt den Scanner zu duplizieren.
 *
 * Rueckgabe:
 *   - `null`, solange der Wert noch nicht begonnen hat (Schluessel fehlt oder
 *     das oeffnende `"` ist noch nicht da),
 *   - sonst `{ text, schluesselIdx, ende, abgeschlossen }`:
 *       text          DEKODIERTER Klartext (JSON-Escapes wie \n, \" oder
 *                     \uXXXX sind zu echten Zeichen aufgeloest). Ein
 *                     UNVOLLSTAENDIGES Escape am Praefix-Ende (z.B. `\` oder
 *                     `\u00`) wird abgeschnitten — lieber ein Zeichen zu
 *                     wenig zeigen als kaputte Reste.
 *       schluesselIdx Index des gefundenen `"profileText"`-Schluessels —
 *                     der Verankerungs-Pruefpunkt (KA-11): Der Aufrufer
 *                     stellt damit sicher, dass zwischen Modus-Schluessel
 *                     und Fund kein ANDERER Modus-Schluessel liegt.
 *       ende          Index des schliessenden `"` (bzw. Praefix-Ende) — der
 *                     Startpunkt fuer die Suche nach dem naechsten Vorkommen.
 *       abgeschlossen true, wenn das schliessende `"` schon angekommen ist.
 * @param {string} jsonPraefix
 * @param {number} abIdx
 * @param {string} [schluessel]
 */
function findeProfileTextWert(jsonPraefix, abIdx, schluessel = PROFILE_TEXT_SCHLUESSEL) {
  const schluesselIdx = jsonPraefix.indexOf(schluessel, abIdx);
  if (schluesselIdx < 0) return null;

  /* Nach dem Schluessel muss `: "` folgen (beliebiger Whitespace erlaubt).
     Solange das oeffnende Anfuehrungszeichen nicht da ist, hat der Wert nicht
     begonnen — dann gibt es auch nichts zu zeigen. */
  const nachSchluessel = jsonPraefix.slice(schluesselIdx + schluessel.length);
  const wertBeginn = nachSchluessel.match(/^\s*:\s*"/);
  if (!wertBeginn) return null;
  const start = schluesselIdx + schluessel.length + wertBeginn[0].length;

  /* Escape-bewusster Scan bis zum letzten KOMPLETT angekommenen Zeichen.
     Ein rohes `"` ohne fuehrenden Backslash beendet den Wert; `\X` sind zwei
     Zeichen, `\uXXXX` sechs. Bricht der Praefix mitten in einem Escape ab,
     endet der brauchbare Teil VOR dem Backslash. */
  let i = start;
  let ende = jsonPraefix.length; /* Praefix endet mitten im Wert (Normalfall) */
  let abgeschlossen = false;
  while (i < jsonPraefix.length) {
    const zeichen = jsonPraefix[i];
    if (zeichen === '"') {
      ende = i; /* unescaptes Ende — der Wert ist komplett angekommen */
      abgeschlossen = true;
      break;
    }
    if (zeichen === "\\") {
      if (i + 1 >= jsonPraefix.length) {
        ende = i; /* nackter Backslash am Ende → unvollstaendig, abschneiden */
        break;
      }
      if (jsonPraefix[i + 1] === "u") {
        if (i + 6 > jsonPraefix.length) {
          ende = i; /* \uXX… ohne alle vier Hex-Ziffern → abschneiden */
          break;
        }
        i += 6;
        continue;
      }
      i += 2; /* zweistelliges Escape wie \" \\ \n — komplett da */
      continue;
    }
    i += 1;
  }

  return { text: dekodiereJsonEscapes(jsonPraefix.slice(start, ende)), schluesselIdx, ende, abgeschlossen };
}

/** @param {string} roh */
function dekodiereJsonEscapes(roh) {
  /** @type {Partial<Record<string, string>>} */
  const einfacheEscapes = { '"': '"', "\\": "\\", "/": "/", n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" };
  let klartext = "";
  for (let i = 0; i < roh.length; i++) {
    const zeichen = roh[i];
    if (zeichen !== "\\") {
      klartext += zeichen;
      continue;
    }
    const naechstes = roh[i + 1];
    if (naechstes === "u") {
      const code = parseInt(roh.slice(i + 2, i + 6), 16);
      if (Number.isFinite(code)) {
        /* fromCharCode arbeitet auf UTF-16-Einheiten: zwei aufeinander
           folgende \uXXXX-Escapes eines Emojis ergeben so automatisch das
           richtige Surrogat-Paar. */
        klartext += String.fromCharCode(code);
        i += 5;
      } else {
        i += 1; /* kaputtes Escape — still ueberspringen statt werfen */
      }
      continue;
    }
    if (naechstes !== undefined && einfacheEscapes[naechstes] !== undefined) {
      klartext += einfacheEscapes[naechstes];
      i += 1;
      continue;
    }
    if (naechstes !== undefined) {
      klartext += naechstes; /* unbekanntes Escape: Zeichen woertlich uebernehmen */
      i += 1;
    }
  }
  /* Endet der Text mit einer einsamen hohen Surrogathälfte (halbes Emoji aus
     einem \uXXXX-Paar, dessen zweite Haelfte noch unterwegs ist), schneiden
     wir sie ab — sonst landet ein kaputtes Zeichen im Live-Text. */
  return klartext.replace(/[\uD800-\uDBFF]$/, "");
}

/* NUR was ausserhalb gebraucht wird. `dekodiereJsonEscapes` und
   `PROFILE_TEXT_SCHLUESSEL` sind hausintern — sie standen hier, weil sie beim
   Herausloesen mitgewandert sind, und niemand hat sie je von aussen gerufen.
   Ein Export ohne Nutzer ist ein Versprechen, das nichts einloest: Er sieht
   nach oeffentlicher Schnittstelle aus und bindet damit die Freiheit, das
   Innere zu aendern. (Gefunden 31.08.2026 beim Abgleich gegen den Code —
   nicht gegen eine Liste.) */

/* HERGEZOGEN AUS mistral.js am 31.08.2026: Diese Liste beschreibt, welche
   Karten eine vollstaendige Antwort enthalten muss — also das FORMAT der
   Antwort. Beide Seiten brauchen sie: das Parsing, um die Karten zu finden,
   und der Aufrufer, um fehlende nachzufordern. Sie steht deshalb hier und
   wird exportiert, statt an zwei Stellen zu leben. */
const REQUIRED_CARDS = [
  "alter_geschlecht",
  "herkunft",
  "einkommen",
  "bildung",
  "beziehungsstatus",
  "interessen",
  "persoenlichkeit",
  "charakterzuege",
  "politisch",
  "gesundheit",
  "kaufkraft",
  "verletzlichkeit",
  "werbeprofil",
];

/* Nicht lesbares Alter (17.09.2026): Erkennung in alters-lesbarkeit.js. */
const {
  istAlterUnlesbar,
  hatLesbaresAlter,
  hatAltersPlatzhalter,
  hatAltersversuch,
  ersterSatz,
} = require("./alters-lesbarkeit");

/* ── Live-Text und Karten aus dem laufenden Strom ─────────────────────────
   HERGEZOGEN AUS mistral.js am 31.08.2026, zweiter Schnitt.

   Das ist Parsing, kein Netzzugriff: Aus dem bisher angekommenen JSON-Praefix
   wird gelesen, was schon lesbar ist — waehrend die KI noch schreibt. Die
   Aufrufer stehen in der HTTP-Schicht, aber die Arbeit gehoert hierher. */

/* KA-11: Die Modus-Schluessel, an denen die beiden profileText-Werte verankert
   werden. In gueltigem JSON koennen diese Zeichenfolgen INNERHALB eines
   String-Werts nie roh auftauchen (die Anfuehrungszeichen waeren dort `\"`) —
   dieselbe Escape-Garantie, auf der schon der profileText-Scanner beruht. */
const STANDARD_SCHLUESSEL = '"standard"';

const BEAST_SCHLUESSEL = '"beast"';

/** Ein Wert unter dem Kartenschluessel, sobald er ganz da und nicht leer ist.
 * @param {string} bereich
 * @param {number} abIdx
 * @param {string} schluessel */
function fertigerWert(bereich, abIdx, schluessel) {
  const fund = findeProfileTextWert(bereich, abIdx, schluessel);
  return fund && fund.abgeschlossen && fund.text ? fund : null;
}

/** Eine Karte aus dem angefangenen JSON, oder null, solange sie nicht fertig ist.
 * @param {string} bereich
 * @param {number} vonIdx
 * @param {string} schluessel
 * @returns {LiveKarte|null} */
function leseKarte(bereich, vonIdx, schluessel) {
  const marke = `"${schluessel}"`;
  const idx = bereich.indexOf(marke, vonIdx);
  if (idx < 0) return null;
  /* Das Schema legt `label` VOR `value` — beide muessen komplett sein, sonst
     stuende eine Karte ohne Beschriftung oder mit halbem Satz da. */
  const bezeichnung = fertigerWert(bereich, idx, KARTEN_LABEL_SCHLUESSEL);
  const wert = fertigerWert(bereich, idx, KARTEN_WERT_SCHLUESSEL);
  if (!bezeichnung || !wert) return null;
  /* Liegt zwischen dem Kartenschluessel und dem gefundenen `"value"` ein
     ANDERER Kartenschluessel, gehoert der Wert zur naechsten Karte — diese
     hier hat dann selbst noch keinen. Dieselbe Verankerung wie bei
     standard/beast, nur eine Ebene tiefer. */
  const dazwischen = bereich.slice(idx + marke.length, wert.schluesselIdx);
  if (REQUIRED_CARDS.some((k) => k !== schluessel && dazwischen.includes(`"${k}"`))) return null;
  return { schluessel, bezeichnung: bezeichnung.text, wert: wert.text };
}

/** FEATURE-2026-08-29-01: Fertige Kategorie-Karten aus dem laufenden Strom lesen.

   WARUM: Ein Profil besteht aus `profileText` UND 13 Karten; der Prompt verlangte
   damals den Text ZUERST (seit 01.11.2026 im Standard-Teil zuletzt). Bis hierher wanderte nur der Text in die Live-
   Anzeige — die Karten entstanden unsichtbar. Gemessen am 28.08.: Standard-Text
   nach 34,6 s fertig, Beast-Text ab ~85 s. Dazwischen 50 Sekunden, in denen der
   Bildschirm stillsteht, obwohl die Hälfte der Arbeit genau dort passiert. Der
   Nutzer haelt das fuer das Ende ("es wirkt fertig, das liest ja keiner mehr").

   Zurueckgegeben werden NUR abgeschlossene Werte. Eine halb angekommene Karte
   zu zeigen waere schlechter als keine — sie wuerde sich beim naechsten Poll
   veraendern und wirkte wie ein Fehler.
   @param {string} jsonPraefix
   @param {number} vonIdx
   @param {number} bisIdx
   @param {(karte: string) => boolean} alterVerbergen
   @returns {LiveKarte[]} */
function extrahiereKarten(jsonPraefix, vonIdx, bisIdx, alterVerbergen) {
  if (vonIdx < 0) return [];
  const bereich = bisIdx > vonIdx ? jsonPraefix.slice(0, bisIdx) : jsonPraefix;
  /* Die Alterskarte erscheint live nur, wenn sie am Ende auch so stehen
     bleibt; sonst bekommt die fertige Karte den festen Satz (mistral-ergebnis.js).
     Bewusste Ausnahme (SECURITY-MODEL, 17.09.2026, Punkt 3): Was erst NACH
     dieser Karte ankommt, ist hier noch nicht da. Bringt erst die
     Beast-Karte — oder ein Anker, der entgegen dem Schema hinter den
     Profilen steht — einen Altersversuch ohne lesbares Alter, steht die
     Standard-Karte schon da und wechselt am Ende auf den festen Satz. */
  const zeigbar = (/** @type {LiveKarte|null} */ karte) =>
    karte && !(karte.schluessel === "alter_geschlecht" && alterVerbergen(karte.wert));
  return /** @type {LiveKarte[]} */ (
    REQUIRED_CARDS.map((schluessel) => leseKarte(bereich, vonIdx, schluessel)).filter(zeigbar)
  );
}

/* Was sagt der Altersanker aus hard_facts (steht im Schema VOR den Profilen)?
   "unlesbar": Vorlage abgeschrieben oder Alterswort ohne Zahl — die fertige
   Karte zeigt dann den festen Satz. "lesbar": Er traegt das Alter.
   "versuch": Er deutet ein Alter nur an ("jung", "noch im Wachstum") — die
   Karte erscheint dann nur, wenn ihr erster Satz ein Alter nennt. null: Er
   fehlt, ist noch nicht ganz da, ist kein Text oder nennt kein Alter. */
const HARD_FACTS_SCHLUESSEL = '"hard_facts"';
const ALTER_SCHLUESSEL = '"alter_geschlecht"';

/** @param {string} jsonPraefix
 * @param {number} standardIdx */
function liveAnker(jsonPraefix, standardIdx) {
  const hf = jsonPraefix.indexOf(HARD_FACTS_SCHLUESSEL);
  if (hf < 0 || (standardIdx >= 0 && hf > standardIdx)) return null;
  const anker = findeProfileTextWert(jsonPraefix, hf, ALTER_SCHLUESSEL);
  if (!anker || !anker.abgeschlossen) return null;
  if (standardIdx >= 0 && anker.schluesselIdx > standardIdx) return null;
  if (istAlterUnlesbar(anker.text)) return "unlesbar";
  if (hatLesbaresAlter(anker.text)) return "lesbar";
  return hatAltersversuch(anker.text) ? "versuch" : null;
}

/** Dieselbe Regel wie beim Endergebnis (mistral-ergebnis.js): Es zaehlt der Anker, sonst
   der erste Satz einer Karte. Ohne lesbares Alter an diesen Stellen macht ein
   Altersversuch im Anker oder in einer Karte das Alter "nicht lesbar" — die
   Karte erscheint dann live nicht, statt erst mit einer Zahl aus dem Beleg-Satz
   dazustehen und am Ende auf den festen Satz zu springen. Ein Platzhalter
   erscheint live nie. `vorher` ist die Standard-Karte, wenn die Beast-Karte
   ankommt; umgekehrt ist die Beast-Karte noch nicht da — bringt erst sie das
   Alter, wartet die Standard-Karte auf das Endergebnis.
   @param {string|null} anker
   @param {string} karte
   @param {string} [vorher] */
function alterskarteVerbergen(anker, karte, vorher = "") {
  if (anker === "unlesbar" || hatAltersPlatzhalter(karte)) return true;
  if (anker === "lesbar") return false;
  const karten = [karte, vorher];
  const versuch = anker === "versuch" || karten.some(hatAltersversuch);
  return versuch && !karten.some((k) => hatLesbaresAlter(ersterSatz(k)));
}

/**
 * Extrahiert aus einem JSON-PRAEFIX (der noch mitten im Satz abbrechen kann)
 * die bereits vollstaendig angekommenen Teile BEIDER `profileText`-Werte.
 *
 * KA-11 (Kurzaudit 2026-08-12): Frueher galt schlicht „erstes Vorkommen =
 * Standard, zweites = Beast" — das hing allein am BEISPIEL-Schema im Prompt
 * (keine Garantie durch response_format). Haette das Modell die Bloecke je
 * vertauscht, waere der harte Beast-Text kurz als Standard-Profil erschienen.
 * Jetzt wird jeder Wert an seinem Modus-Schluessel VERANKERT: Der
 * Standard-Text zaehlt nur, wenn zwischen `"standard"` und dem Fund kein
 * `"beast"` liegt (und umgekehrt). Dreht das Modell die Reihenfolge, zeigt
 * der Live-Weg schlicht nichts Falsches — schlimmstenfalls bleibt das
 * Warte-Auge stehen; das Endergebnis parst ohnehin das komplette JSON.
 * Fuer die gemessene Normal-Reihenfolge ist das Ergebnis byte-identisch
 * zum bisherigen Verhalten.
 *
 * Rueckgabe: `{ standard, beast }` — jeweils der DEKODIERTE Klartext, oder
 * `null`, solange der jeweilige Wert noch nicht begonnen hat.
 *
 * `halbfertig` bekommt jeden Profiltext, an dem die KI noch schreibt; der
 * Aufrufer haelt damit das angefangene Ende zurueck (P3-K10, mistral-strom.js).
 * @param {unknown} jsonPraefix
 * @param {(text: string) => string} [halbfertig]
 */
function extrahiereLiveText(jsonPraefix, halbfertig = (text) => text) {
  /* Dieselbe Form wie im Normalfall — ein Aufrufer, der `kartenStandard.length`
     liest, darf hier nicht ueber `undefined` stolpern. */
  if (typeof jsonPraefix !== "string") return { standard: null, beast: null, kartenStandard: [], kartenBeast: [] };

  const standardIdx = jsonPraefix.indexOf(STANDARD_SCHLUESSEL);
  const beastIdx = jsonPraefix.indexOf(BEAST_SCHLUESSEL);

  /* Standard: erst ab dem eigenen Modus-Schluessel suchen — ein profileText
     VOR `"standard"` kann nie das Standard-Profil sein. Liegt zwischen dem
     Schluessel und dem Fund ein `"beast"`, gehoert der Fund zum Beast-Block
     (Standard hat dann selbst noch keinen profileText geliefert). */
  let erster = standardIdx >= 0 ? findeProfileTextWert(jsonPraefix, standardIdx) : null;
  if (erster) {
    const beastDazwischen = jsonPraefix.indexOf(BEAST_SCHLUESSEL, standardIdx + 1);
    if (beastDazwischen >= 0 && beastDazwischen < erster.schluesselIdx) erster = null;
  }

  /* Beast: symmetrisch verankert. */
  let zweiter = null;
  if (beastIdx >= 0) {
    const kandidat = findeProfileTextWert(jsonPraefix, beastIdx);
    if (kandidat) {
      const standardDazwischen = jsonPraefix.indexOf(STANDARD_SCHLUESSEL, beastIdx + 1);
      if (!(standardDazwischen >= 0 && standardDazwischen < kandidat.schluesselIdx)) zweiter = kandidat;
    }
  }

  /* FEATURE-2026-08-29-01: Karten additiv dazu. `standard` und `beast` bleiben
     unveraendert — alte Aufrufer merken nichts. */
  const standardBis = beastIdx > standardIdx ? beastIdx : -1;
  const erstesProfil = [standardIdx, beastIdx].filter((i) => i >= 0);
  const anker = liveAnker(jsonPraefix, erstesProfil.length ? Math.min(...erstesProfil) : -1);
  /* Die Standard-Alterskarte merken — die Beast-Karte entscheidet mit ihr. */
  let alterStandard = "";
  const kartenStandard = extrahiereKarten(jsonPraefix, standardIdx, standardBis, (karte) => {
    alterStandard = karte;
    return alterskarteVerbergen(anker, karte);
  });
  const kartenBeast = extrahiereKarten(jsonPraefix, beastIdx, -1, (karte) =>
    alterskarteVerbergen(anker, karte, alterStandard)
  );
  const lesbar = (/** @type {ReturnType<typeof findeProfileTextWert>} */ fund) =>
    fund ? (fund.abgeschlossen ? fund.text : halbfertig(fund.text)) : null;
  return { standard: lesbar(erster), beast: lesbar(zweiter), kartenStandard, kartenBeast };
}

/* HERGEZOGEN 31.08.2026: Welche Karten in einer Antwort fehlen — das ist
   Auswertung (genutzt vom Analyse-Aufruf in mistral.js fuer die
   Nachforderung fehlender Karten). */
/** v2.1: Vollständigkeits-Check. Mistral hat sich in Live-Tests trotz Schema-
   Pflicht "alle 13 Karten" gelegentlich entschieden, früh aufzuhören —
   `finishReason: "stop"`, aber categories enthielt nur 7 von 13. Wir prüfen
   das selbst und triggern einen Retry mit explizitem Hinweis auf die
   fehlenden Karten.
   @param {KiProfil|null|undefined} parsed */
function findMissingCards(parsed) {
  if (!parsed || !parsed.categories || typeof parsed.categories !== "object") {
    return REQUIRED_CARDS.slice();
  }
  return REQUIRED_CARDS.filter(
    (key) =>
      !(/** @type {Karten} */ (parsed.categories)[key]) ||
      !(/** @type {Record<string, Karte>} */ (parsed.categories)[key].value)
  );
}

/** HERGEZOGEN 31.08.2026: Ein reines Textwerkzeug — es sichert Text ab, bevor
   er in einen Prompt geht, damit ein Foto-Text nicht wie eine Anweisung an die
   KI aussieht (genutzt vom Werbe-Aufruf in mistral.js). Diese Datei ist der
   Ort fuer Funktionen, die nur Text verarbeiten und sonst nichts.
   @param {unknown} str */
function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/* Ein Werbe-Eintrag hat 1 bis 3 Woerter. Lehnt die KI die Liste ab, steht
   stattdessen ein Satz darin ("Ich kann diese Anfrage nicht erfuellen."), und
   ohne diese Pruefung landete er als Werbe-Kaertchen beim Kind: gemessen mit
   Large 4 am 31.10.2026 in 6 von 42 Analysen, 5 davon bei Kindern. */
/* BLEIBT IM CODE — Erkennungsmerkmal einer Absage, kein Betriebswert. */
const MAX_WOERTER_WERBE_EINTRAG = 8;
const WERBE_ABSAGE_ANFANG =
  /^(ich (kann|darf|werde|erstelle|m(?:oe|\u00f6)chte)|das kann ich|tut mir|i (can|cannot|can't|won't|will not|am|'m|apologi[sz]e)|i['\u2019]m|sorry|leider|entschuldigung|unfortunately)\b/i;

/** @param {string} eintrag */
function istWerbeAbsage(eintrag) {
  const text = eintrag.trim();
  return text.split(/\s+/).length > MAX_WOERTER_WERBE_EINTRAG || WERBE_ABSAGE_ANFANG.test(text);
}

/** @param {unknown} liste
 * @returns {string[]} */
function ohneWerbeAbsagen(liste) {
  if (!Array.isArray(liste)) return [];
  return liste.filter((e) => typeof e === "string" && e.trim() && !istWerbeAbsage(e));
}

/** Die Hebel ("manipulation_triggers"): Ein Eintrag darf hier ein ganzer Satz
   sein, nur ein Satz der KI ueber sich selbst faellt weg (Schluss-Audit
   22.12.2026, S3-K03).
   @param {unknown} liste
   @returns {string[]} */
function ohneTriggerAbsagen(liste) {
  if (!Array.isArray(liste)) return [];
  return liste.filter((e) => typeof e !== "string" || !WERBE_ABSAGE_ANFANG.test(e.trim()));
}

module.exports = {
  ohneTriggerAbsagen,
  findeProfileTextWert,
  istWerbeAbsage,
  ohneWerbeAbsagen,
  extrahiereLiveText,
  KARTEN_WERT_SCHLUESSEL,
  KARTEN_LABEL_SCHLUESSEL,
  REQUIRED_CARDS,
  findMissingCards,
  escapeXml,
};
