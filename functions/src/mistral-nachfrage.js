"use strict";

/**
 * mistral-nachfrage.js — fehlende Teile einer Antwort: erkennen, beim zweiten
 * Mal danach fragen, nachtragen. Reine Funktionen; den Aufruf macht mistral.js.
 *
 * EINE REGEL fuer "fehlt" (P3-K03, 21.12.2026): findMissingCards. Bis dahin
 * fragte der Server wegen einer leeren Karte nach, uebernahm die gelieferte
 * aber nicht, weil der Schluessel schon da war.
 */

const { REQUIRED_CARDS, findMissingCards } = require("./mistral-antwort");
const { ohneAbsageFazit, hatText, MODI } = require("./mistral-absage");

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

module.exports = { fehlendeKarten, fehlendeTeile, ergaenze, dasVollstaendigere };
