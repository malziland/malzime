"use strict";

/* alters-obergrenze.js — kann die Person 13 oder juenger sein? Eine Angabe wie
   "unter 14" oder "~14, eher juenger" nennt nur ein oberes Ende; dann zaehlt sie
   als Kind. Die Zahlen selbst liest alters-auslese.js. */

const { mitZiffern, untereAltersgrenze } = require("./alters-auslese");

/* BLEIBT IM CODE — Kinderschutz, kein Betriebswert. EINSCHLIESSLICH: beginnt die
   Spanne bei 13, gilt es, bei 14 nicht. */
const KIND_BIS = 13;
/* "unter 14", "U16", "bis ca. 15", "15 oder juenger" nennen nur das obere Ende;
   das untere ist offen (S3-K04). Ab 19 nicht mehr: "unter 30" ist ein
   Erwachsener. "Nicht unter 18" sagt das Gegenteil und zaehlt nicht. */
const UNGEFAEHR =
  "(?:(?:ca\\.?|circa|zirka|etwa|ungef\u00e4hr|ungefaehr|rund|knapp|about|around|approx\\.?|approximately|roughly|~)\\s*)?";
/* Was zwischen dem Wort und der Zahl stehen darf ("bis zum vollendeten 16."). */
const DAZWISCHEN =
  "\\s*(?:(?:einschlie(?:\u00df|ss)lich|inklusive|inkl\\.?|(?:and\\s+)?including)\\s+)?(?:(?:die|den|dem|der|zum)\\s+)?" +
  `(?:vollendeten?\\s+|Alter\\s+von\\s+|(?:the\\s+)?age\\s+(?:of\\s+)?)?${UNGEFAEHR}$`;
const UNTER = "(?:unter|j(?:\u00fc|ue)nger\\s+als|weniger\\s+als|under|below|(?:less|fewer)\\s+than|younger\\s+than)";
/* "nicht unter 16" nennt das UNTERE Ende. */
const VERNEINTE_OBERGRENZE = new RegExp(
  `(?<!\\p{L})(?:nicht|keinesfalls|keineswegs|nie|not|never|no|nothing|hardly|\\p{L}+n['\u2019]t)\\s{1,3}${UNTER}${DAZWISCHEN}`,
  "iu"
);
const OBERGRENZE_DAVOR = new RegExp(
  `(?<!\\p{L})(?:${UNTER}|bis(?:\\s+zu)?|h\u00f6chstens|hoechstens|maximal|maximum|max\\.?|nicht\\s+mehr\\s+als|` +
    "(?:nicht|kaum)\\s+(?:\u00e4|ae)lter\\s+als|(?:nicht|kaum|nie|not|hardly|never)\\s+(?:\u00fcber|ueber|over|above)|noch\\s+(?:nicht|keine)|" +
    `up\\s+to|at\\s+most|(?:not|no)\\s+(?:older|more)\\s+than|not\\s+yet|u\\s?-?|<\\s?=?|\u2264)${DAZWISCHEN}`,
  "iu"
);
/* "Trainer der U16": Die Zahl gehoert zur Mannschaft. Nur das; Woerter wie
   "erwachsen" heben nichts auf ("noch nicht erwachsen"). */
const FREMDE_GRUPPE = /(?:trainer|trainerin|coach|betreuer|betreuerin)\s+(?:der|einer|of|for)\s+(?:the\s+|an?\s+)?$/i;
/* Dasselbe mit Fuellwoertern dazwischen ("hoechstens wohl 14", "14 Jahre, eher
   juenger"), innerhalb eines Satzteils. Ein "nicht" davor hebt es auf. */
const KEIN_NICHT = "(?<!(?:nicht|nie|not|never)\\s{1,3})(?<!\\p{L})";
const WEIT_DAVOR = new RegExp(
  `${KEIN_NICHT}(?:${UNTER}|(?:aller)?h\u00f6chstens|hoechstens|maximal|maximum|at\\s+(?:the\\s+)?(?:very\\s+)?most|` +
    "(?:nicht|nie|niemals|kaum|not|never|hardly|\\p{L}+n['\u2019]t)\\s+(?:a\\s+day\\s+)?(?:\u00fcber|ueber|over|above)|" +
    "(?:nicht|kaum|not|hardly)\\s+(?:\u00e4lter|aelter|older)|noch\\s+nicht|nicht\\s+ganz|not\\s+(?:yet|quite)|" +
    "wird\\s+(?:gerade|bald|demn\u00e4chst)|turning|just\\s+about|bis\\s+(?:vermutlich|wahrscheinlich|wohl)|j(?:\u00fc|ue)nger\\s+wie)(?!\\p{L})[^\\d,;.:()]{0,20}$",
  "iu"
);
const WEIT_DAHINTER = new RegExp(
  `^[^\\d.;()]{0,30}?${KEIN_NICHT}(?:j(?:\u00fc|ue)nger|younger|drunter|darunter|(?:aller)?h\u00f6chstens|hoechstens|maximal|` +
    "at\\s+(?:the\\s+)?(?:very\\s+)?most|tops|abw\u00e4rts|obergrenze|if\\s+that|or\\s+less|soon)(?!\\p{L})",
  "iu"
);
/* BLEIBT IM CODE — Kinderschutz wie KIND_BIS, EINSCHLIESSLICH: "unter 18" ja, "unter 19" nein. */
const OBERES_ENDE_BIS = 18;

/* IM ZWEIFEL KIND (Schluss-Audit 22.12.2026, S3-K02): Obergrenzen lassen sich auf
   zu viele Arten sagen ("15 at most", "fast 14", "im 14. Lebensjahr"), um jede
   einzeln zu kennen. Steht als kleinste Zahl 14 bis 18 da, gilt sie deshalb nur
   dann als untere Grenze, wenn der Text sie klar so nennt: als Anfang einer
   Spanne oder als einfache Angabe ("~16", "etwa 16", "bist 16", "ab 16"), und
   KEINE Stelle sie zur Obergrenze macht (N1-K01: "~14, moeglicherweise unter 14").
   Alles andere zaehlt als Kind. Der Preis ist klein: Einem Jugendlichen fehlt
   hoechstens ein Dating-Angebot. */
const KLAR_DAVOR = new RegExp(
  "(?:^|[~,;:(.]|(?<!\\p{L})(?:etwa|ca|circa|zirka|ungef\u00e4hr|ungefaehr|rund|gesch\u00e4tzt|vermutlich|wahrscheinlich|" +
    "wohl|about|around|approximately|roughly|approx|probably|estimated|aged?|alter|bist|bin|ist|sind|is|are|spanne|range|" +
    "schon|bereits|eher|gerade|looks?|already|just|um|um\\s+die|gegen|von|from|zwischen|between|ab|mindestens|wenigstens|at\\s+least|\u00fcber|ueber|over|mitte|ende|anfang|early|mid|late|" +
    "m\u00e4nnlich|weiblich|divers|male|female|und|and|f\u00fcr|wie|eine?[nrms]?|an?))[\\s~-]*$",
  "iu"
);
const OBERGRENZE_DAHINTER =
  /^\s*(?:\.|th|er|-?j(?:\u00e4|ae)hrig\p{L}*|jahren?(?:\s+alt)?|years?(?:[\s-]+old)?|yo)?\s*(?:,\s*)?(?:h(?:\u00f6|oe)chstens|maximal|max(?!\p{L})|maximum|minus|at\s+(?:the\s+)?most|tops|(?:oder|or|und|and)\s+(?:j(?:\u00fc|ue)nger|drunter|darunter|weniger|younger|under|below|less)|lebensjahr|geburtstag|birthday|-(?!\s*[\d\p{L}]))/iu;
const SPANNE_DAHINTER = /^\s*(?:[-\u2013\u2014]|bis|to)\s*(?:(?:unter|under|ca\.?|etwa|about)\s+)?\d/iu;

/* Zahlen in Klammerzeichen ("‹18›-‹26›") wie nackte; runde Klammern bleiben Satzzeichen. */
const ZAHL_IN_ZEICHEN =
  /[\u2039\u00ab\u201e\u201c"'\u201a\u2018\u27e8\u3008]\s*(\d{1,2})\s*[\u203a\u00bb\u201c\u201d"'\u2018\u2019\u27e9\u3009]/g;
/* Das genannte Alter: "~45", "45 Jahre alt". */
const ALTERSANGABE =
  /(?:~|(?<!\p{L})(?:etwa|circa|ca\.|ungef\u00e4hr|about|around|aged))\s*(\d{1,2})(?!\d)|(?<!\d)(\d{1,2})(?=\s*-?\s*(?:jahre alt|j\u00e4hrig|years?[\s-]old))/iu;

/** Was sagt der Text um eine Zahl herum ueber sie?
   @param {string} davor
   @param {string} danach
   @returns {"obergrenze"|"klar"|"unklar"} */
function lesart(davor, danach) {
  if (FREMDE_GRUPPE.test(davor.replace(/u\s?-?$/i, "")) || VERNEINTE_OBERGRENZE.test(davor)) return "klar";
  if (SPANNE_DAHINTER.test(danach)) return "klar";
  if (OBERGRENZE_DAVOR.test(davor) || WEIT_DAVOR.test(davor)) return "obergrenze";
  if (OBERGRENZE_DAHINTER.test(danach) || WEIT_DAHINTER.test(danach)) return "obergrenze";
  return KLAR_DAVOR.test(davor) ? "klar" : "unklar";
}

/** Ist die kleinste Zahl im Text (14 bis 18) nur ein oberes Ende oder unklar?
   @param {string} text
   @param {number} untergrenze */
function nurObergrenzeBis18(text, untergrenze) {
  if (untergrenze > OBERES_ENDE_BIS) return false;
  const s = mitZiffern(text).replace(ZAHL_IN_ZEICHEN, "$1");
  const stellen = [...s.matchAll(/(?<!\d)\d{1,2}(?!\d)/g)].filter((m) => Number(m[0]) === untergrenze);
  const lesarten = stellen.map((m) => lesart(s.slice(0, m.index), s.slice(m.index + m[0].length)));
  if (lesarten.includes("obergrenze")) return true;
  /* "~45 Jahre alt, seit 15 Jahren verheiratet": Die kleinere Zahl ist kein Alter (N1-K02). */
  const angabe = ALTERSANGABE.exec(s);
  if (angabe && Number(angabe[1] || angabe[2]) > OBERES_ENDE_BIS && angabe.index < stellen[0]?.index) return false;
  return !lesarten.includes("klar");
}

/** Kann die Person 13 oder juenger sein? EINE Antwort fuer den Werbe-Auftrag
   (mistral.js) und die Dating-Sperre (minor-safety.js), S3-K05. `null` heisst:
   gar keine Altersangabe — dann nimmt der Auftrag den fuer Kinder, die Sperre
   greift nicht (SECURITY-MODEL, "Dating bis 13").
   @param {string} text
   @returns {boolean|null} */
function kindBis13(text) {
  const untergrenze = untereAltersgrenze(text);
  if (untergrenze === null) return null;
  return untergrenze <= KIND_BIS || nurObergrenzeBis18(text, untergrenze);
}

module.exports = { kindBis13, KIND_BIS };
