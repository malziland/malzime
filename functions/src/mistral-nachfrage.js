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

/**
 * Hat die KI abgelehnt, oder ist die Antwort nur kaputt? Davon haengt ab, ob die
 * Person "zu sensibel" liest (P3-K05). Eine Absage ist: vom Dienst so
 * gekennzeichnet; ein Satz statt eines Profils; oder eine fertige, lesbare
 * Antwort ohne jedes Profil (so am 13.11.2026). Leer, abgeschnitten oder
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
    return !profil || (!hatText(profil.profileText) && Object.keys(profil.categories || {}).length === 0);
  });
}

module.exports = { fehlendeKarten, ergaenze, istAbsage };
