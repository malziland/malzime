"use strict";

/**
 * json-abgeschnitten.js — eine mitten im Text abgebrochene JSON-Antwort retten.
 *
 * Stufe 4 der Reparatur (json-repair.js): erkennen, ob ein Text abgeschnitten
 * ist, die letzte sichere Stelle suchen, dahinter kappen und die offenen
 * Klammern schliessen. Reine Funktionen; abgetrennt am 22.12.2026.
 */

/** Kommas und Leerraum am Textende abschneiden — von hinten gezaehlt: Das
   Suchmuster `/[,\s]+$/` setzt an jeder Stelle einer Leerraum-Folge neu an und
   rechnet bei langen Folgen quadratisch (BUG-2026-10-03-04). Gleiches Ergebnis.
   @param {string} text */
function ohneKommaUndLeerraumAmEnde(text) {
  let ende = text.length;
  while (ende > 0 && (text[ende - 1] === "," || /\s/.test(text[ende - 1]))) ende--;
  return text.slice(0, ende);
}

/** Schnelltest: hat der Text unbalancierte Klammern oder endet er mitten in einem
   String? Wenn ja, ist Stufe 4 vor Stufe 2 sinnvoll, weil Stufe 2 sonst durch
   ihren "slice bis zum letzten }" wertvolle Daten vor dem Truncation-Punkt
   wegschneidet.
   @param {string} text */
function isLikelyTruncated(text) {
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\" && inString) {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") depth--;
  }
  return depth > 0 || inString;
}

/** Stelle hinter dem Text-Token, das bei `start` mit `"` beginnt — das Ende der
   Antwort, wenn das schliessende Zeichen fehlt.
   @param {string} text
   @param {number} start */
function hinterDemText(text, start) {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === '"') return i + 1;
    i += text[i] === "\\" ? 2 : 1;
  }
  return text.length;
}

/** Laenge der Zahl, die bei `start` beginnt; 0, wenn dort keine steht.
 * @param {string} text
 * @param {number} start */
function zahlLaenge(text, start) {
  if (!/[\d.-]/.test(text[start])) return 0;
  let ende = start;
  while (ende < text.length && /[\d.eE\-+]/.test(text[ende])) ende++;
  return ende - start;
}

const FESTE_WERTE = ["true", "false", "null"];

/** Laenge von true, false oder null bei `start`; 0, wenn keines davon dort steht.
 * @param {string} text
 * @param {number} start */
function festwertLaenge(text, start) {
  return FESTE_WERTE.find((wert) => text.startsWith(wert, start))?.length || 0;
}

/** Die letzte Stelle, an der ein Wert sicher zu Ende ist, samt den dort offenen
   Klammern: `{ ende, offen }`, oder null.

   Text-Token sind KEINE sichere Stelle: Sie koennen Schluessel oder Wert sein.
   Sicher ist es nur nach geschlossenen Containern oder einfachen Werten.
   @param {string} text
   @returns {Schnittstelle|null} */
function letzteSichereStelle(text) {
  /** @type {string[]} */
  const offen = []; /* '{' oder '[' */
  /** @type {Schnittstelle|null} */
  let stelle = null;
  const merke = (/** @type {number} */ ende) => {
    stelle = { ende, offen: offen.slice() };
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      i = hinterDemText(text, i);
      continue;
    }
    const zahl = zahlLaenge(text, i);
    const festwert = festwertLaenge(text, i);
    if (ch === "{" || ch === "[") {
      offen.push(ch);
    } else if (ch === "}" || ch === "]") {
      offen.pop();
      merke(i + 1);
    } else if (festwert > 0) {
      merke(i + festwert);
    } else if (zahl > 0 && i + zahl < text.length) {
      /* Steht nichts mehr dahinter, kann die Zahl halb sein ("0." oder "0" von
         "0.85"): Sie zaehlt dann nicht als fertig (P3-K02). */
      merke(i + zahl);
    }
    i += zahl || festwert || 1;
  }
  return stelle;
}

/** Kappt hinter der sicheren Stelle und schliesst, was dort offen war.
 * @param {string} text
 * @param {Schnittstelle} stelle */
function kappeUndSchliesse(text, { ende, offen }) {
  /* Leerraum und Komma zwischen dem letzten Wert und der Schnittstelle weg */
  let gekappt = ohneKommaUndLeerraumAmEnde(text.slice(0, ende));

  /* Falls wir mitten in einem "key":value-Paar abgeschnitten haben, muss auch
     das halbfertige Paar weg: ein Schluessel mit Doppelpunkt, aber ohne Wert. */
  gekappt = gekappt.replace(/"[^"\\]*(?:\\.[^"\\]*)*"\s*:\s*$/, "");
  /* Verbleibendes Komma nach so einer Entfernung */
  gekappt = ohneKommaUndLeerraumAmEnde(gekappt);

  /* Die Klammern ZUM ZEITPUNKT DES SCHNITTS in umgekehrter Reihenfolge
     schliessen (nicht die am Textende — die gelten fuer den vollen Text, der
     hier bereits abgeschnitten wurde). */
  const zu = offen.reverse().map((klammer) => (klammer === "{" ? "}" : "]"));
  return gekappt + zu.join("");
}

/** Wenn der Output mitten im Wert abbricht: das letzte vollständig geschlossene
   Konstrukt (Object, Array oder einfacher Wert) finden, alles danach abschneiden,
   dann alle offenen Klammern in umgekehrter Reihenfolge anhängen.
   @param {string} cleanedText
   @returns {Leseversuch} */
function tryParseTruncated(cleanedText) {
  if (!cleanedText || !cleanedText.startsWith("{")) {
    return { parsed: null, error: new Error("not an object literal") };
  }
  const stelle = letzteSichereStelle(cleanedText);
  if (!stelle) return { parsed: null, error: new Error("no safe cut point found") };
  try {
    return { parsed: JSON.parse(kappeUndSchliesse(cleanedText, stelle)), stage: "truncation-recovery" };
  } catch (e) {
    return { parsed: null, error: e };
  }
}

module.exports = { isLikelyTruncated, tryParseTruncated };
