"use strict";

/* minor-safety-fliesstext.js — was mit einem Treffer in Fazit, Kartentext oder
   Ueberschrift geschieht (Kinderschutz; herausgeloest am 22.12.2026 aus
   minor-safety.js). Die Wortpruefungen kommen von dort herein, damit hier keine
   zweite Wortliste entsteht.

   MELDEN, UND BEI DER HARTEN LISTE HANDELN. Welche Felder das sind, sagt
   profil-texte.js. Fazit und Kartentext: bei moeglicherweise Minderjaehrigen
   faellt seit 09.11.2026 der ganze Satz weg (ohneHarteSaetze), sonst bleibt der
   Text und wird gemeldet. Ueberschrift einer Karte (P3-K01): Sie traegt keine
   Aussage und hat eine feste Fassung; die steht dann da, unabhaengig vom Alter.
   Ein Wort der Stufe 2 wird ueberall nur gezaehlt. */

const { fliesstexte, festeUeberschrift } = require("./profil-texte");

function ersetzeUeberschrift(p, schluessel, lang) {
  const fest = festeUeberschrift(schluessel, lang);
  if (fest) p.categories[schluessel].label = fest;
  else delete p.categories[schluessel];
}

/* Bleibt vom Kartentext nichts uebrig, faellt die Karte weg — nie eine leere.
   Die Karte kann schon mit ihrer Ueberschrift weggefallen sein. */
function schreibeGekuerzt(p, { art, schluessel }, neu) {
  if (art === "fazit") p.profileText = neu;
  else if (neu && p.categories[schluessel]) p.categories[schluessel].value = neu;
  else delete p.categories[schluessel];
}

module.exports = function fliesstextPruefung({ hartesWort, wortDerStufe2, ohneHarteSaetze }) {
  function behandleHartenTreffer(p, modus, stelle, { minderjaehrig, lang }, bericht) {
    if (stelle.art === "ueberschrift") {
      ersetzeUeberschrift(p, stelle.schluessel, lang);
    } else if (minderjaehrig) {
      schreibeGekuerzt(p, stelle, ohneHarteSaetze(stelle.text));
      bericht.satzEntfernt.push({ modus, feld: stelle.feld });
    }
  }

  return function pruefeFliesstexte(p, modus, person, bericht) {
    for (const stelle of fliesstexte(p)) {
      const { feld, text } = stelle;
      const hart = hartesWort(text);
      if (hart !== null) {
        bericht.durchgerutscht.push({ modus, feld, grund: "immer", stichwort: hart });
        behandleHartenTreffer(p, modus, stelle, person, bericht);
        continue;
      }
      const weich = person.minderjaehrig ? wortDerStufe2(text) : null;
      if (weich !== null) bericht.durchgerutscht.push({ modus, feld, grund: "minor", stichwort: weich });
    }
  };
};
