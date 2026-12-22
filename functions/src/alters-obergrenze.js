"use strict";

/* alters-obergrenze.js — kann die Person 13 oder juenger sein? Eine Angabe wie
   "unter 14" oder "~14, eher juenger" nennt nur ein oberes Ende; dann zaehlt sie
   als Kind. Die Zahlen selbst liest alters-auslese.js. */

const { mitZiffern, untereAltersgrenze } = require("./alters-auslese");

/* BLEIBT IM CODE — Kinderschutz, kein Betriebswert. EINSCHLIESSLICH: beginnt die
   Spanne bei 13, gilt es, bei 14 nicht. */
const KIND_BIS = 13;
/* BLEIBT IM CODE — wie KIND_BIS, EINSCHLIESSLICH: "unter 18" ja, "unter 19" nein. */
const OBERES_ENDE_BIS = 18;

/* IM ZWEIFEL KIND, und zwar umgekehrt gedacht (Schluss-Audit 22.12.2026, N3-K02):
   Drei Pruefrunden fanden immer neue Arten, eine Obergrenze zu sagen ("15 at most",
   "fast 14", "~14 (eher juenger)", "im 14. Lebensjahr"). Deshalb kennt diese Datei
   nicht die Obergrenzen, sondern die KLAREN Angaben: Ist die kleinste Zahl 14 bis 18,
   muss der ganze Text aus den Woertern hier unten bestehen. Bleibt ein einziges
   anderes Wort oder Zeichen uebrig, zaehlt die Person als Kind. Der Preis ist klein:
   Einem Jugendlichen fehlt hoechstens ein Dating-Angebot.
   REGEL fuer neue Eintraege: nie ein Wort, das nach unten zeigt oder verneint
   ("fast", "knapp", "noch", "nicht", "juenger", "hoechstens"). */
const ZAHL = "(?<!\\d)\\d{1,2}(?!\\d)";
const NACH_OBEN = "(?:1[4-9]|[2-9]\\d)(?!\\d)";
const ERWACHSEN = "(?:19|[2-9]\\d)(?!\\d)";
const UNTER = "(?:unter|j(?:\u00fc|ue)nger\\s+als|weniger\\s+als|under|below|(?:less|fewer)\\s+than|younger\\s+than)";
const NICHT = "(?:nicht|keinesfalls|keineswegs|nie|not|never|no|\\p{L}+n['\u2019]t)";

/* Ganze Wendungen, die trotz eines Wortes wie "unter" klar sind. */
const KLARE_WENDUNGEN = [
  /* "nicht unter 16", "nicht juenger (als 16)" nennen das UNTERE Ende. */
  `${NICHT}\\s+${UNTER}\\s+${NACH_OBEN}`,
  `${NICHT}\\s+(?:j(?:\u00fc|ue)nger|younger)(?!\\p{L})(?!\\s+(?:als|wie|than))`,
  "(?:oder|und|or|and)\\s+(?:\u00e4lter|aelter|older|dar(?:\u00fc|ue)ber|over|above)(?!\\p{L})",
  /* Das obere Ende eines Erwachsenen ("18 bis hoechstens 25"). */
  `(?:bis\\s+)?(?:${UNTER}|h(?:\u00f6|oe)chstens|maximal|up\\s+to|at\\s+most)\\s+${ERWACHSEN}`,
  /* "Trainer der U16": Die Zahl gehoert zur Mannschaft. */
  "(?:trainer|trainerin|coach|betreuer|betreuerin)\\s+(?:der|einer|of|for)\\s+(?:the\\s+|an?\\s+)?u\\s?-?\\d{1,2}",
  "erwachsene[rn]?\\s+(?:mann|frau|person)|adult\\s+(?:man|woman|person)",
].map((muster) => new RegExp(`(?<!\\p{L})(?:${muster})`, "giu"));

const NEUTRALE_WOERTER = new RegExp(
  "(?<!\\p{L})(?:" +
    "du|bist|ist|sind|bin|is|are|you|m(?:\u00e4|ae)nnlich|weiblich|divers|male|female|geschlecht|gender|" +
    "junge|m(?:\u00e4|ae)dchen|mann|frau|person|sch(?:\u00fc|ue)ler(?:in)?|jugendliche[rn]?|teenager|boy|girl|student|(?:young\\s+)?(?:wo)?man|wirkt(?:\\s+wie)?|" +
    "etwa|ca|circa|zirka|ungef(?:\u00e4|ae)hr|rund|gesch(?:\u00e4|ae)tzt|sch(?:\u00e4|ae)tzung|sch(?:\u00e4|ae)tzwert|vermutlich|wahrscheinlich|wohl|sicher|" +
    "about|around|approximately|roughly|approx|probably|estimated|estimate|my\\s+guess|" +
    "alter|age|aged|alt|old|jahre?n?|j(?=\\.)|years?|year|yo|j(?:\u00e4|ae)hrig(?:e[rsnm]?)?|spanne|range|" +
    "schon|bereits|eher|gerade|already|looks?|um\\s+die|gegen|von|from|zwischen|between|ab|mindestens|wenigstens|at\\s+least|" +
    "(?:\u00fc|ue)ber|over|und|and|oder|or|eine?[nrms]?|an?|deine\\s+z(?:\u00fc|ue)ge\\s+sprechen\\s+f(?:\u00fc|ue)r|f(?:\u00fc|ue)r)(?!\\p{L})",
  "giu"
);
const STRICH = "[-\u2010-\u2015\u2212]";
/* "14 bis 16", "14 bis unter 16", "14-16": Das zweite Ende gehoert zur ersten Zahl. */
const SPANNE = new RegExp(
  `(${ZAHL})(?:\\s+(?:Jahren?|years?))?\\s*(?:-\\s*bis|${STRICH}|bis|to)\\s*(?:(?:unter|under|ca\\.?|etwa|about)\\s+)?${NACH_OBEN}`,
  "giu"
);
/* "~16, sicher unter 18": Die Obergrenze liegt ueber der genannten Zahl. */
const OBERGRENZE_MIT_ZAHL = new RegExp(`(?<!\\p{L})${UNTER}\\s+(\\d{1,2})(?!\\d)`, "giu");
/* "15-" ist eine Obergrenze, "14-jaehrig" nicht. */
const OFFENER_STRICH = /\d\s*[-\u2010-\u2015\u2212](?!\s*\p{L})/u;
/* "+/- ein Jahr", "- 1 Jahr", "Spanne -14": Ein Strich vor der Zahl oder ein Abstand
   in Jahren zieht nach unten (N4-K01). */
const ABSTAND = /[-\u2010-\u2015\u2212]\s*\d|(?<!\p{L})(?:eine?|an?|one)\s+(?:jahr|year)(?!\p{L})/iu;
const NUR_ZEICHEN = /^[\s,;:.()~\-\u2010-\u2015\u2212\d]*$/u;
/* Zahlen in Klammerzeichen ("‹18›-‹26›") wie nackte. */
const ZAHL_IN_ZEICHEN =
  /[\u2039\u00ab\u201e\u201c"'\u201a\u2018\u27e8\u3008]\s*(\d{1,2})\s*[\u203a\u00bb\u201c\u201d"'\u2018\u2019\u27e9\u3009]/g;

/* Steht GANZ VORN ein Erwachsenenalter ("maennlich, ~45 Jahre alt, seit 15 Jahren …"),
   ist die kleinere Zahl dahinter nicht das Alter der Person (N1-K02). "Etwa 45 kg,
   fast 14" und "neben einer 40 Jahre alten Frau, fast 14" sind keine solche (N3-K03). */
const VORN_ERWACHSEN = new RegExp(
  "^\\s*(?:(?:du|you|bist|are|ist|is|m\u00e4nnlich|weiblich|divers|male|female|alter|aged?|etwa|ca\\.?|circa|ungef\u00e4hr|about|around)(?!\\p{L})[\\s,;:]*)*" +
    `~?\\s*${ERWACHSEN}\\s*(?:$|[,;.(]|-?\\s*(?:jahre?|j\u00e4hrig|years?)(?!\\p{L}))`,
  "iu"
);

/* "~20 Jahre alt wirkend, tatsaechlich eher unter 14" hebt das wieder auf (N4-K02). */
const ZWEIFEL = new RegExp(
  `(?<!\\p{L})(?:${UNTER}\\s+1[4-8](?!\\d)|j(?:\u00fc|ue)nger|younger|wirkend|tats(?:\u00e4|ae)chlich|eigentlich|actually|really|` +
    "in\\s+wahrheit|fast|almost|knapp|noch|kaum|barely|vielleicht|m(?:\u00f6|oe)glicherweise|maybe|perhaps|possibly)(?!\\p{L})",
  "iu"
);

/** Nennt der Text klar ein Alter, dessen kleinste Zahl `untergrenze` (14 bis 18) ist?
   @param {string} text
   @param {number} untergrenze */
function nenntKlaresAlter(text, untergrenze) {
  let rest = mitZiffern(text).replace(ZAHL_IN_ZEICHEN, "$1");
  if (VORN_ERWACHSEN.test(rest) && !ZWEIFEL.test(rest)) return true;
  if (!new RegExp(`(?<!\\d)${untergrenze}(?!\\d)`).test(rest)) return false;
  for (const wendung of KLARE_WENDUNGEN) rest = rest.replace(wendung, " ");
  rest = rest
    .replace(SPANNE, "$1 ")
    .replace(OBERGRENZE_MIT_ZAHL, (ganz, zahl) => (Number(zahl) > untergrenze ? " " : ganz));
  if (OFFENER_STRICH.test(rest) || ABSTAND.test(rest)) return false;
  return NUR_ZEICHEN.test(rest.replace(NEUTRALE_WOERTER, " "));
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
  if (untergrenze > OBERES_ENDE_BIS) return false;
  return untergrenze <= KIND_BIS || !nenntKlaresAlter(text, untergrenze);
}

module.exports = { kindBis13, KIND_BIS };
