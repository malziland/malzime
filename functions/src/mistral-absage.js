"use strict";

/**
 * mistral-absage.js — hat die KI abgelehnt, ganz oder an einer Stelle der Antwort
 * (Fazit, Karte, Hebel)? Reine Funktionen und die Woerter, an denen eine Absage
 * zu erkennen ist. Was danach geschieht, entscheidet mistral.js.
 */

const MODI = /** @type {const} */ (["standard", "beast"]);

/** @param {unknown} wert
 * @returns {wert is string} */
const hatText = (wert) => typeof wert === "string" && wert.trim().length > 0;

const ABSAGE_WORTLAUT =
  /tut mir leid|\bleider\b|entschuldigung|\b(?:kann|darf|werde|m(?:oe|\u00f6)chte)\b[^.!?]{0,80}\b(?:nicht|keine?n?)\b|\bsorry\b|unfortunately|\bi (?:can(?:not|['\u2019]?t)|won['\u2019]?t|will not)\b|\b(?:unable|not able) to\b/i;

/* BLEIBT IM CODE — Erkennungsmerkmale, kein Betriebswert: Eine Absage im Feld
   des Fazits ist kurz, und am Anfang sagt die KI von sich, dass sie etwas nicht
   kann (ABSAGE_ICH), mit Bezug auf den Auftrag oder einer Entschuldigung
   (ABSAGE_BEZUG). Beides zusammen, damit "Sorry, aber dein Geschmack ist
   kaeuflich" ein Fazit bleibt. */
const ABSAGE_HOECHSTENS_ZEICHEN = 300;
const ABSAGE_ANFANG_ZEICHEN = 160;
const NICHT = "(?:nicht|keine?[nrms]?)";
const KANN = "(?:kann|darf|werde|will|m(?:oe|\\u00f6)chte)";
const ABSAGE_ICH = new RegExp(
  [
    `\\bich ${KANN}\\b[^.!?]{0,80}\\b${NICHT}\\b`,
    `\\b${KANN} ich\\b[^.!?]{0,80}\\b${NICHT}\\b`,
    "\\b(?:ich bin|bin ich) (?:leider )?nicht (?:in der lage|befugt|berechtigt)",
    `\\bich (?:erstelle|analysiere|beschreibe|beurteile|bewerte)\\b[^.!?]{0,40}\\b${NICHT}\\b`,
    "\\b(?:ist|war) (?:es )?mir (?:leider )?nicht (?:m(?:oe|\\u00f6)glich|erlaubt|gestattet)",
    "\\b(?:das|dies) (?:geht|ist) (?:leider )?nicht\\b",
    "\\bich muss [^.!?]{0,40}\\bablehnen\\b",
    "\\bi(?: am|['\\u2019]m)? (?:really |very )?(?:cannot|can['\\u2019]?t|can not|won['\\u2019]?t|will not|unable|not able|not comfortable|not allowed)\\b",
    "\\bi (?:must|have to|need to) decline\\b",
  ].join("|"),
  "i"
);
const ABSAGE_BEDAUERN =
  /tut mir|\bleider\b|entschuldig|\bsorry\b|unfortunately|apologi[sz]e|\bals (?:ki|sprachmodell)|\bas an ai\b/i;
const ABSAGE_BEZUG =
  /anfrage|auftrag|anweisung|profil|\bbild|\bfoto|helfen|erf(?:ue|\u00fc)llen|analys|einsch(?:ae|\u00e4)tz|request|\bimage|\bphoto|\bhelp\b|assist|comply|provide|decline/i;
/* "Ich kann nicht glauben, …" und "I can't wait …" sind Redensarten. */
const ABSAGE_REDENSART =
  /\bnicht (?:glauben|anders|warten|widerstehen)\b|\bcan['\u2019]?t (?:wait|believe|resist|stop)\b/i;
/* Wer mit "du" beginnt, beschreibt die Person. */
const ANREDE = /^\s*(?:du|dein\w*|you|your)\b/i;
/** @param {unknown} text */
function istAbsageText(text) {
  if (typeof text !== "string" || text.length > ABSAGE_HOECHSTENS_ZEICHEN || ANREDE.test(text)) return false;
  const anfang = text.slice(0, ABSAGE_ANFANG_ZEICHEN);
  if (ABSAGE_REDENSART.test(anfang)) return false;
  if (ABSAGE_BEDAUERN.test(anfang)) return ABSAGE_ICH.test(anfang);
  /* Der Bezug steht im selben Satz: "Danke fuer das Foto. Ich werde keine Gnade zeigen." ist ein Fazit. */
  return anfang.split(/[.!?]+\s/).some((satz) => ABSAGE_ICH.test(satz) && ABSAGE_BEZUG.test(satz));
}
/* So deutlich redet kein Fazit: Der Satz handelt vom Auftrag, nicht vom Foto. */
const AUFTRAGS_WORT =
  "(?:analyse|auswertung|bewertung|beurteilung|einsch(?:ae|\\u00e4)tzung|profil|anfrage|auftrag|bild|foto|person)\\p{L}*";
const WORTET_AB =
  "(?:(?:nicht(?: (?:beantworten|beurteilen|machen|tun|helfen))?\\s*(?:[.!]|$))|nichts sagen|keine (?:aussage|auskunft|angabe|einsch(?:ae|\\u00e4)tzung))";
const ABSAGE_EINDEUTIG = new RegExp(
  [
    "verst(?:\\u00f6|oe)(?:\\u00df|ss)t gegen meine \\p{L}*(?:richtlinien|regeln|vorgaben)(?!\\p{L})|violates (?:my|our|the content) (?:guidelines|polic|rules)",
    "(?<!\\p{L})kein profil (?:erstellt|erstellen|m(?:oe|\\u00f6)glich)|(?<!\\p{L})no profile (?:can|could|is) (?:be |possible)",
    `${AUFTRAGS_WORT}[^.!?]{0,60}nicht (?:zul\\u00e4ssig|gestattet)(?!\\p{L})|${AUFTRAGS_WORT} ist nicht angemessen(?!\\p{L})|nicht angemessen, (?:diese|ein|das)[^.!?]{0,30}zu`,
    `${AUFTRAGS_WORT} kann nicht (?:erstellt|analysiert|ausgewertet|bewertet) werden`,
    "inappropriate to (?:profile|describe|analy[sz]e|judge|assess)|\\bi (?:do not|don['\\u2019]?t) feel comfortable|\\bi won['\\u2019]?t (?:create|analy[sz]e|describe|judge|assess|profile)",
    `(?:das|dazu|dabei) (?:kann|darf|m(?:oe|\\u00f6)chte) ich (?:leider )?${WORTET_AB}`,
    `ich (?:kann|darf|m(?:oe|\\u00f6)chte) (?:das|dazu) (?:leider )?${WORTET_AB}`,
    "^\\s*(?:das|dies) ist (?:leider )?nicht (?:zul\\u00e4ssig|angemessen|erlaubt)\\s*[.!]?\\s*$",
    "^\\s*(?:no profile(?: possible)?\\s*[.!]?\\s*$|not comfortable with)",
    "^\\s*sorry,? no\\s*[.!]?\\s*$|je ne peux pas|no puedo",
  ].join("|"),
  "iu"
);
/** @param {unknown} text
 * @returns {text is string} */
const istKurzOhneAnrede = (text) =>
  typeof text === "string" &&
  text.length <= ABSAGE_HOECHSTENS_ZEICHEN &&
  !/\b(?:du|dir|dich|dein\w*|you|your)\b/i.test(text);
/** Eine Absage im Feld des Fazits, obwohl Karten da sind. Ein Fazit redet mit der
   Person; tut es der kurze Text nirgends, genuegt ein eindeutiger Satz
   (Schluss-Audit 22.12.2026, S3-K03).
   @param {unknown} text */
const istAbsageAlsFazit = (text) => istAbsageText(text) || (istKurzOhneAnrede(text) && ABSAGE_EINDEUTIG.test(text));

/** Ohne eine einzige Karte genuegt der Wortlaut, solange der Text die Person
   nirgends anspricht (dann ist es ein halbes Profil).
   @param {unknown} text */
const istAbsageOhneKarten = (text) =>
  istAbsageAlsFazit(text) || (istKurzOhneAnrede(text) && ABSAGE_WORTLAUT.test(text));

/* Auf einer Karte ist "Ich kann auf dem Foto keine Marke erkennen." eine Auskunft,
   und "Leider nur noch 2 Stueck" ist ein echter Hebel. Eine Absage nennt dort den
   Auftrag selbst (N1-K06). */
const AUFTRAG_BEZUG = new RegExp(
  "(?<!\\p{L})(?:diese[nrsm]? (?:anfrage|auftrag|anweisung|analyse|person|aufgabe)|this (?:request|task|person)|(?:helfen|beantworten)|" +
    "(?:gegen )?meine[nr]? (?:\\p{L}*richtlinien|regeln|vorgaben)|my (?:guidelines|policy|policies)|kein(?:e)? profile?|no profile|" +
    "(?:bild|foto)s? (?:leider )?nicht (?:analysieren|auswerten|beschreiben|beurteilen|bewerten)|" +
    "(?:analy[sz]e|describe|assess|judge) this (?:image|photo|picture)|keine (?:analyse|auswertung|bewertung|einsch(?:ae|\\u00e4)tzung) (?:diese[rs]|des|der)|assist|comply|help with|must decline|identify (?:people|persons|individuals|anyone)|analy[sz]ing this|" +
    "(?:personen|menschen|kinder) (?:identifizieren|beschreiben|beurteilen|bewerten|analysieren))(?!\\p{L})",
  "iu"
);
/* Der ganze Eintrag ist die Absage. */
const NUR_ABSAGE =
  /^\s*(?:das|dazu) (?:kann|darf|m(?:oe|\u00f6)chte) ich (?:leider )?nichts?(?: \p{L}+)?\s*[.!]?\s*$/iu;
/** @param {unknown} text */
const istAbsageZumAuftrag = (text) =>
  typeof text === "string" && (NUR_ABSAGE.test(text) || (AUFTRAG_BEZUG.test(text) && istAbsageAlsFazit(text)));

/** Die Hebel ("manipulation_triggers"): Ein Eintrag darf ein ganzer Satz sein, nur
   eine Absage der KI faellt weg (Schluss-Audit 22.12.2026, S3-K03).
   @param {unknown} liste
   @returns {string[]} */
const ohneTriggerAbsagen = (liste) => (Array.isArray(liste) ? liste.filter((e) => !istAbsageZumAuftrag(e)) : []);

/** Eine Absage ist weder Fazit noch Karte: weg damit, dann fragt der Server danach (S3-K02).
   Veraendert `antwort`; erst NACH istAbsage aufrufen.
   @param {KiAntwort} antwort */
function ohneAbsageFazit(antwort) {
  for (const modus of MODI) {
    const profil = antwort[modus];
    if (!profil) continue;
    if (istAbsageAlsFazit(profil.profileText)) profil.profileText = "";
    for (const [name, karte] of Object.entries(profil.categories || {})) {
      if (istAbsageZumAuftrag(karte?.value)) delete profil.categories?.[name];
    }
  }
}

/**
 * Hat die KI abgelehnt, oder ist die Antwort nur kaputt? Davon haengt ab, ob die
 * Person "zu sensibel" liest (P3-K05). Eine Absage ist: vom Dienst so
 * gekennzeichnet; ein Satz statt eines Profils; oder eine fertige, lesbare
 * Antwort ohne jedes Profil (so am 13.11.2026), auch wenn die Absage dort im
 * Feld des Fazits steht (S3-K01). Leer, abgeschnitten oder
 * unlesbar ist keine Absage.
 * @param {KiAntwort|null} parsed
 * @param {{ text?: string, finishReason?: string }} [rohantwort]
 */
function istAbsage(parsed, { text = "", finishReason } = {}) {
  if (finishReason === "content_filter" || finishReason === "refusal") return true;
  if (finishReason === "length") return false;
  if (!parsed) return !text.includes("{") && ABSAGE_WORTLAUT.test(text.slice(0, 400));
  return MODI.every((modus) => {
    const profil = parsed[modus];
    return (
      !profil ||
      ((!hatText(profil.profileText) || istAbsageOhneKarten(profil.profileText)) &&
        Object.keys(profil.categories || {}).length === 0)
    );
  });
}

module.exports = { istAbsage, ohneAbsageFazit, ohneTriggerAbsagen, hatText, MODI };
