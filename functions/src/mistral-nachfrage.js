"use strict";

/**
 * mistral-nachfrage.js — fehlende Teile einer Antwort: erkennen, beim zweiten
 * Mal danach fragen, nachtragen; dazu, ob die KI abgelehnt hat. Reine Funktionen; den Aufruf macht mistral.js.
 *
 * EINE REGEL fuer "fehlt" (P3-K03, 21.12.2026): findMissingCards. Bis dahin
 * fragte der Server wegen einer leeren Karte nach, uebernahm die gelieferte
 * aber nicht, weil der Schluessel schon da war.
 */

const { REQUIRED_CARDS, findMissingCards } = require("./mistral-antwort");

const MODI = /** @type {const} */ (["standard", "beast"]);

/** @param {KiAntwort} antwort
 * @returns {FehlendeKarten} */
function fehlendeKarten(antwort) {
  const je = (/** @type {"standard"|"beast"} */ modus) =>
    antwort && antwort[modus] ? findMissingCards(antwort[modus]) : REQUIRED_CARDS.slice();
  return { standard: je("standard"), beast: je("beast") };
}

/** Was die Nachfrage nennt: die fehlenden Karten und, wenn es fehlt, das Fazit
   (`profileText`). Bis 22.12.2026 fehlte es still, sobald alle Karten da waren
   (S3-K02).
   @param {KiAntwort} antwort
   @returns {FehlendeKarten} */
function fehlendeTeile(antwort) {
  const karten = fehlendeKarten(antwort);
  const mitFazit = (/** @type {"standard"|"beast"} */ modus) =>
    hatText(antwort?.[modus]?.profileText) ? karten[modus] : [...karten[modus], "profileText"];
  return { standard: mitFazit("standard"), beast: mitFazit("beast") };
}

/** @param {unknown} wert
 * @returns {wert is string} */
const hatText = (wert) => typeof wert === "string" && wert.trim().length > 0;

const LISTEN = /** @type {const} */ (["ad_targeting", "manipulation_triggers"]);
/** @param {unknown} liste */
const istLeer = (liste) => !Array.isArray(liste) || liste.length === 0;

/** Karten, Profiltext und Listen eines Modus. Eine Liste ganz oben in der ersten
   Antwort gilt fuer beide Ansichten (mistral.js) und wird nicht verdraengt.
   @param {KiProfil} erste
   @param {KiProfil} zweite
   @param {KiAntwort} oben */
function ergaenzeModus(erste, zweite, oben) {
  const nachgeliefert = zweite.categories || {};
  const fehlend = findMissingCards(erste);
  if (!erste.categories) erste.categories = {};
  for (const schluessel of fehlend) {
    if (nachgeliefert[schluessel]) erste.categories[schluessel] = nachgeliefert[schluessel];
  }
  if (!hatText(erste.profileText) && hatText(zweite.profileText)) erste.profileText = zweite.profileText;
  for (const feld of LISTEN) {
    if (istLeer(erste[feld]) && istLeer(oben[feld]) && !istLeer(zweite[feld])) erste[feld] = zweite[feld];
  }
}

/** Die Grundangaben. Der Altersanker (und die Herkunft) wird nur uebernommen,
   wenn die erste Antwort dazu GAR nichts sagt, auch auf keiner Karte: Sonst
   stuende eine zweite Schaetzung vor den Texten der ersten, und der
   Kinderschutz laese das Alter der zweiten.
   @param {KiAntwort} erste
   @param {KiAntwort} zweite
   @param {FehlendeKarten} fehlend */
function ergaenzeGrundangaben(erste, zweite, fehlend) {
  if (!hatText(erste.subject) && hatText(zweite.subject)) erste.subject = zweite.subject;
  if (typeof erste.visible_text !== "string" && hatText(zweite.visible_text)) erste.visible_text = zweite.visible_text;
  const anker = erste.hard_facts && typeof erste.hard_facts === "object" ? erste.hard_facts : {};
  /** @type {Grundangaben} */
  const neu = (zweite.hard_facts && typeof zweite.hard_facts === "object" && zweite.hard_facts) || {};
  for (const feld of /** @type {const} */ (["alter_geschlecht", "herkunft"])) {
    const aufKeinerKarte = MODI.every((modus) => fehlend[modus].includes(feld));
    if (!anker[feld] && aufKeinerKarte && neu[feld]) anker[feld] = neu[feld];
  }
  erste.hard_facts = anker;
}

/**
 * Traegt in die erste Antwort nach, was ihr fehlt; was sie hat, bleibt stehen.
 * Veraendert `erste`.
 * @param {KiAntwort} erste
 * @param {KiAntwort} zweite
 */
function ergaenze(erste, zweite) {
  ergaenzeGrundangaben(erste, zweite, fehlendeKarten(erste));
  for (const modus of MODI) {
    if (!erste[modus]) erste[modus] = zweite[modus];
    else if (zweite[modus]) ergaenzeModus(erste[modus], zweite[modus], erste);
  }
  for (const feld of LISTEN) if (istLeer(erste[feld]) && !istLeer(zweite[feld])) erste[feld] = zweite[feld];
}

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
const ABSAGE_EINDEUTIG = new RegExp(
  [
    "gegen meine \\p{L}*(?:richtlinien|regeln|vorgaben)|violates? (?:my|our) \\p{L}+",
    "(?<!\\p{L})kein profil(?!\\p{L})|(?<!\\p{L})no profile(?!\\p{L})",
    "nicht (?:zul\\u00e4ssig|angemessen|gestattet)(?!\\p{L})|inappropriate to|not (?:feel )?comfortable|i won['\u2019]?t (?:create|describe|analy[sz]e|judge)",
    "kann nicht (?:erstellt|analysiert|ausgewertet|bewertet) werden",
    "(?:das|dazu|dabei) (?:kann|darf|m(?:oe|\\u00f6)chte) ich (?:leider )?(?:nicht|keine)|ich (?:kann|darf|m(?:oe|\\u00f6)chte) (?:das|dazu) (?:leider )?(?:nicht|keine)",
    "^\\s*sorry,? no|je ne peux pas|no puedo",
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

/* Auf einer Karte ist "Ich kann auf dem Foto keine Marke erkennen." eine Auskunft.
   Eine Absage nennt dort den Auftrag selbst. */
const KARTEN_BEZUG =
  /anfrage|auftrag|anweisung|helfen|erf(?:ue|\u00fc)llen|richtlinien|request|assist|comply|guidelines/i;
/** @param {unknown} text */
const istKartenAbsage = (text) => typeof text === "string" && KARTEN_BEZUG.test(text) && istAbsageAlsFazit(text);

/** Eine Absage ist weder Fazit noch Karte: weg damit, dann fragt der Server danach (S3-K02).
   Veraendert `antwort`; erst NACH istAbsage aufrufen.
   @param {KiAntwort} antwort */
function ohneAbsageFazit(antwort) {
  for (const modus of MODI) {
    const profil = antwort[modus];
    if (!profil) continue;
    if (istAbsageAlsFazit(profil.profileText)) profil.profileText = "";
    for (const [name, karte] of Object.entries(profil.categories || {})) {
      if (istKartenAbsage(karte?.value)) delete profil.categories?.[name];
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

/** Der erste Versuch riss ab, seine Karten sind aufgehoben. Hat der zweite
   weniger, gelten die aufgehobenen, ergaenzt um das, was nur der zweite hat —
   nach denselben Regeln wie bei der Nachfrage (Schluss-Audit 22.12.2026, S3-K01).
   @param {KiAntwort|null} aufgehoben
   @param {KiAntwort|null} zweite */
function dasVollstaendigere(aufgehoben, zweite) {
  if (!aufgehoben || !zweite) return zweite || aufgehoben;
  ohneAbsageFazit(zweite);
  const fehlt = (/** @type {KiAntwort} */ antwort) => {
    const { standard, beast } = fehlendeTeile(antwort);
    return standard.length + beast.length;
  };
  if (fehlt(zweite) <= fehlt(aufgehoben)) return zweite;
  ergaenze(aufgehoben, zweite);
  return aufgehoben;
}

module.exports = { dasVollstaendigere, fehlendeKarten, fehlendeTeile, ergaenze, istAbsage, ohneAbsageFazit };
