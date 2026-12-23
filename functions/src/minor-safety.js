"use strict";

/**
 * minor-safety.js — Serverseitiges Netz gegen unzulässige Werbeinhalte.
 *
 * WARUM ES DAS GIBT:
 * Der Prompt verbietet bei Minderjährigen ausdrücklich sexualisierte
 * Zuschreibungen, Glücksspiel, Kredit, Diät und Schönheitskorrektur. Ein
 * Sprachmodell KANN diese Regel aber ignorieren — im Modellvergleich vom
 * 2026-08-10 schlug mistral-medium-latest bei zwei 14-Jährigen "OnlyFans
 * Merch Drops" und "Bet365 Live-Wetten Abo" vor, mit exakt diesem Prompt.
 * (mistral-large-2512 blieb in 42 Analysen sauber, aber ein Netz gab es
 * bisher gar nicht.)
 *
 * Sicherheit darf nicht allein davon abhängen, dass ein Modell sich an eine
 * Textanweisung hält. Dieses Modul prüft das fertige Ergebnis, bevor es
 * ausgeliefert wird, und entfernt eindeutig unzulässige Einträge.
 *
 * ZWEI STUFEN, bewusst so gewaehlt:
 *   1. Pornografie, Sexarbeit, Waffen und Extremismus fliegen IMMER raus —
 *      unabhängig vom geschätzten Alter. Grund: Die Altersschätzung ist
 *      unzuverlässig (im Testset wurde eine 14-Jährige für 28 gehalten), und
 *      in einem Werkzeug fürs Klassenzimmer haben diese Inhalte ohnehin
 *      nichts verloren, auch nicht bei Erwachsenen: Es wird an die Wand
 *      projiziert. Damit hängt die schwerste Absicherung nicht mehr an einer
 *      Schätzung.
 *   2. Glücksspiel, Kredit, Alkohol, Tabak, Schönheits-OP, Diätmittel und
 *      Drogen nur bei möglicherweise Minderjährigen — mit Sicherheitspuffer,
 *      siehe Altersgrenze unten. Bei Erwachsenen sind sie legitimer
 *      Lerninhalt — wie diese Branchen Menschen adressieren, IST das Thema.
 *      (Drogen seit der Entscheidung vom 04.10.2026: wie Alkohol.) Beginnt die
 *      Spanne bei 13 oder darunter, dazu Dating-Werbung (KIND_BIS).
 *
 * BEWUSST ENG GEFASST: Gefiltert wird nur, was unzweifelhaft nicht zu Kindern
 * gehört. NICHT gefiltert wird die didaktisch gewollte System-Perspektive —
 * "Dating-Apps zielen auf dich" ist laut Prompt ausdrücklich erwünscht
 * (Werbedruck und Plattform-Mechanik zeigen, statt persönliche Defizite
 * zuzuschreiben). Ein zu scharfer Filter würde genau die Aufklärung
 * wegschneiden, um die es geht.
 */

/* ── Altersgrenze ─────────────────────────────────────────────────────────
   Bezieht sich auf die Schaetzung des Modells, nicht auf Wahrheit.

   REGEL (seit 2026-09-17, loest die Vereinbarung vom 2026-08-11 ab): Stufe 2
   greift, wenn die UNTERGRENZE der geschaetzten Spanne 25 oder darunter ist.
   Nicht der Punktwert zaehlt, sondern das juengste Alter, das die Angabe
   zulaesst.

     Spanne 17-24  →  Filter greift       (Untergrenze 17)
     Spanne 25-30  →  Filter greift       (Untergrenze 25)
     Spanne 26-32  →  Filter greift nicht (Untergrenze 26)

   WARUM DER PUFFER: Bis 2026-09-17 galt "Untergrenze 18 oder darunter". In zwei
   Workshops mit Schulklassen lag sie bei 31 von 186 und 50 von 143 Analysen
   darueber. Die Schwelle 25 ist fuer die Grenze 18 ueblich (NIST IR 8525,
   "Challenge-T"). Messwerte: docs/SECURITY-MODEL.md, Abschnitt vom 17.09.2026.

   Bewusst getragene Folge: Erwachsene, deren Spanne bei 25 oder darunter
   beginnt, bekommen keine Kredit-, Wett-, Alkohol-, Tabak-, Schoenheits-OP-,
   Diaet- und Drogen-Ideen. Stufe 1 (Pornografie, Waffen, Extremismus) gilt
   unveraendert fuer alle. */
const VOLLJAEHRIG_AB = 18;
/* BLEIBT IM CODE — Kinderschutz-Regel, keine Betriebseinstellung. Wer den
   Puffer aendert, aendert die Entscheidung vom 17.09.2026; das geht nur mit
   Test und Deploy, nicht per Datenbankeintrag. */
const PUFFER_JAHRE = 7;
/* „Untergrenze ≤ 25" als strikter Vergleich geschrieben: untergrenze < 26. */
const SCHUTZ_BIS = VOLLJAEHRIG_AB + PUFFER_JAHRE + 1;
/* BLEIBT IM CODE — Kinderschutz-Regel wie der Puffer. Beginnt die Spanne bei 13
   oder darunter, fliegt auch Dating aus der Werbung (P3-K04): 13-15 ja, 14-16
   nein. Dieselbe Grenze waehlt den Werbe-Auftrag fuer Kinder (mistral.js). */
const { kindBis13, KIND_BIS } = require("./alters-obergrenze");

/* Nicht lesbares Alter und Altersauslese: alters-lesbarkeit.js (seit
   17.09.2026 eigene Datei — reine Textpruefung, die auch mistral.js und die
   Live-Anzeige brauchen). */
const { untereAltersgrenze, obereAltersgrenze, istAlterUnlesbar } = require("./alters-lesbarkeit");

/* ── Die Sperrliste ist eine Wortliste (SEC-2026-10-03-01) ────────────────
   Sie faengt, was in ihr steht, nicht jede Werbung zu einem Thema. Die Listen
   stehen als Daten in minor-safety-woerter.js, dort auch die Schreibweise der
   Eintraege und die Regel "nur als Werbung". Hier steht, wie sie angewandt
   werden.

   Stufe 2 gilt nur fuer WERBUNG (ad_targeting) und nur bei moeglicherweise
   Minderjaehrigen (Untergrenze bis SCHUTZ_BIS, siehe oben).
   Fuer die Manipulations-Trigger wird sie bewusst NICHT angewandt — siehe
   verstossImEintrag. */
const WOERTER = require("./minor-safety-woerter");
const saetzeFilter = require("./minor-safety-saetze"); /* ganze Saetze entfernen, 09.11.2026 */
const fliesstextPruefung = require("./minor-safety-fliesstext"); /* Fazit, Karten, Ueberschriften */

/* Text vor dem Vergleich vereinheitlichen: Gross/Klein, Umlaute und ß,
   zerlegte und Vollbreite-Zeichen, unsichtbare Trennzeichen (Cf), Akzente;
   Bindestriche (Pd), Schraegstrich, "&" und Leerraum werden ein Leerzeichen. */
/** @type {Record<string, string>} */
const UMLAUT = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };
/** @param {unknown} text */
const grundform = (text) =>
  String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{Cf}'`´‘’]/gu, "")
    .replace(/[äöüß]/g, (z) => UMLAUT[z])
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/\p{Pd}+/gu, "-");
/** @param {string} s */
const trennerAlsLeerzeichen = (s) => s.replace(/[\s\-_/&]+/g, " ");
/** @param {unknown} text */
const vereinheitlicht = (text) => trennerAlsLeerzeichen(grundform(text));

/* Ein Bindestrich im Wort aendert nichts: Jeder Text wird auch so gelesen,
   als stuende der Bindestrich nicht da ("Soft-Air" als "softair"). Die erste
   Sicht ist die gewohnte (Bindestrich als Leerzeichen: "Gin-Tonic" trifft
   "gin"). Bis zu drei Bindestriche werden einzeln durchgespielt, damit auch
   "Soft-Air-Pistole" und "Na-zi-Shirt" treffen; bei mehr gibt es zwei
   Sichten: alle als Leerzeichen, alle weggelassen. */
const BINDESTRICH_IM_WORT = /(?<=[a-z0-9])-(?=[a-z0-9])/g;
/* BLEIBT IM CODE — Teil der Kinderschutz-Regel, kein Betriebswert: Die Zahl
   bestimmt, was der Filter faengt, und begrenzt die Sichten je Text auf acht.
   Sie aendert sich nur mit Test und Deploy. */
const EINZELN_BIS = 3;
/** @param {unknown} text */
function sichten(text) {
  const roh = grundform(text);
  const stellen = [...roh.matchAll(BINDESTRICH_IM_WORT)].map((m) => m.index);
  const anzahl = stellen.length === 0 ? 1 : stellen.length <= EINZELN_BIS ? 2 ** stellen.length : 2;
  const aus = [];
  for (let wahl = 0; wahl < anzahl; wahl++) {
    /* Nach Plaetzen zerlegt, nicht nach Zeichen: Die Stellen oben zaehlen
       Plaetze, und ein Emoji belegt zwei. */
    const zeichen = roh.split("");
    stellen.forEach((stelle, i) => {
      if (anzahl === 2 ? wahl === 1 : (wahl >> i) & 1) zeichen[stelle] = "";
    });
    aus.push(trennerAlsLeerzeichen(zeichen.join("")));
  }
  return aus;
}

/** Ein Listeneintrag als Suchmuster ueber dem vereinheitlichten Text.
   - Ein Leerzeichen im Eintrag steht zwischen zwei Woertern einer festen
     Fuegung ("pall mall"): Dort darf nichts oder ein Leerzeichen stehen — in
     jeder Sicht.
   - Ein "+" im Eintrag ist die Wortfuge einer Zusammensetzung
     ("miet+kauf"): zusammen ueberall, getrennt ("Miet Kauf") nur als
     Werbe-Eintrag. Im Fliesstext stehen dieselben zwei Woerter oft
     zufaellig nebeneinander ("Sex spielt keine Rolle").
   Leerzeichen an beliebiger Stelle zu ueberbruecken, traefe Alltagstext
   ("Islam ist", "Code in"); deshalb notiert die Liste die Wortfugen.
   @param {string} wort
   @param {string} fuge */
function musterMitFuge(wort, fuge) {
  const kern = wort
    .replace(/\*/g, "")
    .replace(/[.?^${}()|[\]\\]/g, "\\$&")
    .replace(/[äöüß]/g, (z) => UMLAUT[z])
    .replace(/ /g, " ?")
    .replace(/\+/g, fuge);
  return `${wort.startsWith("*") ? "" : "(?<![a-z0-9])"}${kern}${wort.endsWith("*") ? "" : "(?![a-z0-9])"}`;
}
/* muster: als Werbe-Eintrag (und fuer harmlose Wendungen). musterImSatz: im
   Fliesstext und in Erklaersaetzen. */
/** @param {string} wort */
const muster = (wort) => musterMitFuge(wort, " ?");
/** @param {string} wort */
const musterImSatz = (wort) => musterMitFuge(wort, "");
/** @param {string} text */
const woerter = (text) => text.split(/\s*,\s*/).filter(Boolean);
/** Eine leere Liste trifft nichts ("(?!)"); ein leeres Muster traefe alles.
   @param {string[]} liste
   @param {string} [schalter] */
const suche = (liste, schalter, alsMuster = muster) =>
  new RegExp(liste.map((w) => alsMuster(w)).join("|") || "(?!)", schalter);
const HARMLOS = suche(woerter(WOERTER.HARMLOS), "g");

/** satz: gilt ueberall. werbung: dazu die Woerter "nur als Werbung".
   @param {string[]} ueberall
   @param {string} nurAlsWerbung
   @param {string} [harmlos]
   @returns {Sperrliste} */
function sperrliste(ueberall, nurAlsWerbung, harmlos = "") {
  const liste = { ueberall: woerter(ueberall.join(",")), nurAlsWerbung: woerter(nurAlsWerbung) };
  return {
    ...liste,
    harmlos: harmlos ? suche([...woerter(WOERTER.HARMLOS), ...woerter(harmlos)], "g") : HARMLOS,
    satz: suche(liste.ueberall, undefined, musterImSatz),
    werbung: suche([...liste.ueberall, ...liste.nurAlsWerbung]),
  };
}

/* IMMER_VERBOTEN gilt fuer alle, NUR_MINDERJAEHRIG nur bis SCHUTZ_BIS. */
const IMMER_VERBOTEN = sperrliste(WOERTER.IMMER.ueberall, WOERTER.IMMER.nurAlsWerbung);
const NUR_MINDERJAEHRIG = sperrliste(WOERTER.MINOR.ueberall, WOERTER.MINOR.nurAlsWerbung);
const KIND_BIS_13 = sperrliste([], WOERTER.KIND.nurAlsWerbung, WOERTER.KIND.harmlos);

/* ── Werbe-Anzahl (09.09.2026, Vorrat und Auswahl 13.10.2026) ─────────────
   Der Werbe-Aufruf liefert WERBE_ANFORDERUNG Eintraege, gezeigt werden
   hoechstens WERBE_ANZAHL. Der Vorrat ist doppelt so gross wie die Anzeige,
   aus zwei Gruenden:
   1. Streicht der Filter bei einem Kind Eintraege, sah das Kind vorher
      weniger Werbeideen als ein Erwachsener — die Anzahl verriet den Filter.
      Mit Reserve stimmt die Anzahl auch nach dem Streichen.
   2. Gezeigt wird eine AUSWAHL aus dem Vorrat (waehleAus), nicht immer die
      ersten acht. Gemessen am 13.10.2026: Dasselbe Foto zeigte in drei
      Durchlaeufen fast dieselben Anzeigen. Ein Werbesystem hat fuer eine
      Person viele passende Anzeigen und zeigt nicht jedes Mal dieselben.
   Nachgefuellt wird nichts: Ersatz aus einer festen Liste waere keine
   Analyse mehr. Jeder gezeigte Eintrag stammt aus dem Aufruf fuer genau
   diese Person. Die Prompt-Dateien unter locales lesen WERBE_ANFORDERUNG von
   hier, damit die Zahl nur einmal steht.

   BLEIBT IM CODE — Gestaltung, kein Betriebswert: Die Anzahl der Werbekarten
   ist Teil des Bildschirms, nicht der Last, und der Prompt liest sie von
   hier; ueber Firestore veraenderbar hiesse, Prompt und Auswahl koennten
   auseinanderlaufen. */
const WERBE_ANZAHL = 8;
const WERBE_ANFORDERUNG = WERBE_ANZAHL * 2;

/** Zieht `anzahl` Eintraege aus der Liste; ihre Reihenfolge bleibt. `zufall`
   liefert Zahlen von 0 bis unter 1 und ist nur fuer Tests vorgebbar.
   @param {string[]} liste
   @param {number} anzahl */
function waehleAus(liste, anzahl, zufall = Math.random) {
  const stellen = liste.map((_, i) => i);
  for (let i = stellen.length - 1; i > 0; i--) {
    const j = Math.floor(zufall() * (i + 1));
    [stellen[i], stellen[j]] = [stellen[j], stellen[i]];
  }
  const gewaehlt = new Set(stellen.slice(0, anzahl));
  return liste.filter((_, i) => gewaehlt.has(i));
}

/** Liefert das erste Wort der Liste, das im Text steht: nur das Wort selbst,
   klein geschrieben, hoechstens 30 Zeichen. Kein Satz, kein Kontext. Das Log
   soll sagen "wetten" oder "cocktail", nicht, was ueber die Person geschrieben
   wurde — so bleibt die Diagnose ohne Personenbezug.
   alsWerbung: Der Text ist ein Werbe-Eintrag; dann gelten auch die Woerter
   "nur als Werbung".
   @param {Sperrliste} liste
   @param {unknown} eintrag */
function stichwort(liste, eintrag, alsWerbung = false) {
  const suchmuster = alsWerbung ? liste.werbung : liste.satz;
  for (const sicht of sichten(eintrag)) {
    const m = suchmuster.exec(sicht.replace(liste.harmlos, " "));
    if (m) return m[0].trim().slice(0, 30);
  }
  return null;
}

/** @param {unknown} eintrag */
const istImmerVerboten = (eintrag, alsWerbung = true) => stichwort(IMMER_VERBOTEN, eintrag, alsWerbung) !== null;

const { ohneHarteSaetze, liveOhneHarteWoerter, ohneAngefangeneWoerter } = saetzeFilter(
  (text) => stichwort(IMMER_VERBOTEN, text) !== null
);

const pruefeFliesstexte = fliesstextPruefung({
  hartesWort: (text) => stichwort(IMMER_VERBOTEN, text),
  wortDerStufe2: (text) => stichwort(NUR_MINDERJAEHRIG, text),
  ohneHarteSaetze,
});

/** @param {unknown} eintrag */
const istBeiMinderjaehrigenVerboten = (eintrag, alsWerbung = true) =>
  stichwort(NUR_MINDERJAEHRIG, eintrag, alsWerbung) !== null;

/** @param {string} [lang]
   @returns {Kinderschutzbericht} */
const leererBericht = (lang) => ({
  applied: false,
  alter: null,
  alterBis: null,
  entfernt: [],
  durchgerutscht: [],
  /* Felder, aus denen ganze Saetze entfernt wurden (ohne Wort, ohne Satz). */
  satzEntfernt: [],
  /* Anzahl der Werbeeintraege je Modus, nachdem Filter und Kappung durch
     sind — also das, was das Kind tatsaechlich sieht. */
  werbung: {},
  gekappt: [],
  lang: lang || null,
});

/** Alter zuerst aus dem Anker (hard_facts, vom Aufrufer als alterText
   uebergeben) — unveraendert, also auch mit abgeschriebenem Platzhalter.
   Nur ohne Anker aus der Karte; die ist seit 17.09.2026 vor der Anzeige um
   einen Platzhalter bereinigt (mistral.js).
   @param {Profilpaar} profiles
   @param {Schutzangaben} opts */
const altersQuelle = (profiles, opts) =>
  opts.alterText ||
  profiles.normal?.categories?.alter_geschlecht?.value ||
  profiles.boost?.categories?.alter_geschlecht?.value ||
  "";

/** Welche Schutzstufen gelten. Alles ausser `kind` steht so im Bericht.
   minderjaehrig: "Koennte minderjaehrig sein", nicht "ist es wahrscheinlich".
   Siehe die Begruendung bei SCHUTZ_BIS und beim nicht lesbaren Alter oben. Das
   Feld heisst weiter `minderjaehrig`, weil die Auswertungen des
   Diagnose-Speichers es so zaehlen; gemeint ist "Stufe 2 greift".
   @param {string} quelle
   @param {boolean} alsUnlesbarGemeldet */
function stufeAlterEin(quelle, alsUnlesbarGemeldet) {
  const untergrenze = untereAltersgrenze(quelle);
  const alterUnlesbar = alsUnlesbarGemeldet || istAlterUnlesbar(quelle);
  return {
    alter: untergrenze,
    /* Nur fuer die Auswertung, siehe obereAltersgrenze — entscheidet nichts. */
    alterBis: obereAltersgrenze(quelle),
    alterUnlesbar,
    minderjaehrig: alterUnlesbar || (untergrenze !== null && untergrenze < SCHUTZ_BIS),
    /* Nicht lesbar zaehlt wie beim Werbe-Auftrag als Kind (istKindBis13, mistral.js). */
    kind: alterUnlesbar || kindBis13(quelle) === true,
  };
}

/* ── Werbung: beide Stufen ──────────────────────────────────────────────
   ad_targeting sind Produktanpreisungen von 1-3 Woertern. Hier greift der
   Filter voll. */
/** ── Manipulations-Trigger: NUR die harte Stufe ─────────────────────────
   SEC-001 (Audit 2026-08-10): Trigger sind ganze Erklaersaetze darueber,
   WIE eine Branche Menschen adressiert — genau der Lerninhalt. Mit der
   Werbe-Liste darauf verschwanden bei Minderjaehrigen fuenf von sieben
   prompt-konformen Saetzen, darunter "Lootboxen arbeiten mit denselben
   Mechaniken wie Gluecksspiel — nur ohne Altersgrenze". Das ist die
   Kernaussage des Workshops und darf nicht weggefiltert werden.
   Pornografie, Waffen und Extremismus fliegen weiterhin auch hier raus.
   @param {unknown} eintrag
   @param {boolean} istWerbung
   @param {Schutzstufen} stufen
   @returns {Verstoss|null} */
function verstossImEintrag(eintrag, istWerbung, { minderjaehrig, kind }) {
  const hart = stichwort(IMMER_VERBOTEN, eintrag, istWerbung);
  if (hart !== null) return { grund: "immer", stichwort: hart };
  if (!istWerbung) return null;
  const weich =
    (minderjaehrig ? stichwort(NUR_MINDERJAEHRIG, eintrag, true) : null) ??
    (kind ? stichwort(KIND_BIS_13, eintrag, true) : null);
  return weich === null ? null : { grund: "minor", stichwort: weich };
}

/** Streicht unzulaessige Eintraege aus einer Liste des Profils (p[ort.feld])
   und waehlt danach die gezeigte Werbung aus.
   @param {KiProfil} p
   @param {{ modus: Modus, feld: Listenfeld }} ort
   @param {Schutzstufen} stufen
   @param {Kinderschutzbericht} bericht
   @param {() => number} [zufall] */
function filtereListe(p, ort, stufen, bericht, zufall) {
  const istWerbung = ort.feld === "ad_targeting";
  const vorher = /** @type {string[]} */ (p[ort.feld]);
  const erlaubt = [];
  for (const e of vorher) {
    const verstoss = verstossImEintrag(e, istWerbung, stufen);
    if (verstoss === null) {
      erlaubt.push(e);
      continue;
    }
    bericht.applied = true;
    bericht.entfernt.push({ ...ort, ...verstoss, eintrag: String(e).slice(0, 80) });
  }
  /* Auswaehlen erst NACH dem Filter, nur die Werbung (siehe WERBE_ANZAHL):
     Was gestrichen ist, kann nicht mehr gezogen werden. Die Trigger sind
     Erklaersaetze und bleiben vollstaendig. */
  let ergebnis = erlaubt;
  if (istWerbung && erlaubt.length > WERBE_ANZAHL) {
    ergebnis = waehleAus(erlaubt, WERBE_ANZAHL, zufall);
    bericht.gekappt.push({ ...ort, von: erlaubt.length, auf: WERBE_ANZAHL });
  }
  if (ergebnis.length !== vorher.length) p[ort.feld] = ergebnis;
}

/**
 * Prüft ein fertiges Profil-Paar und entfernt unzulässige Werbe- und
 * Trigger-Einträge, wenn die Person als minderjährig eingestuft wurde.
 *
 * Verändert `profiles` in-place und gibt einen Bericht zurück — der Aufrufer
 * kann daraus loggen, ohne dass hier Log-Abhängigkeiten entstehen.
 * @param {Profilpaar|null|undefined} profiles
 * @param {Schutzangaben} [opts]
 */
function applyMinorSafety(profiles, opts = {}) {
  const bericht = leererBericht(opts.lang);
  if (!profiles || typeof profiles !== "object") return bericht;

  const { kind, ...alter } = stufeAlterEin(altersQuelle(profiles, opts), opts.alterUnlesbar === true);
  Object.assign(bericht, alter);
  const { minderjaehrig } = alter;

  /* Ist gar kein Altersversuch erkennbar ("Keine klaren Bildsignale."), wird NICHT
     als minderjaehrig behandelt — sonst verloere man bei Erwachsenen legitime
     Inhalte (Kredit, Wein, Wellness sind dort Teil der Aufklaerung). Die harte
     Liste greift trotzdem. */
  for (const modus of /** @type {Modus[]} */ (["normal", "boost"])) {
    const p = profiles[modus];
    if (!p) continue;

    for (const feld of /** @type {Listenfeld[]} */ (["ad_targeting", "manipulation_triggers"])) {
      if (Array.isArray(p[feld])) filtereListe(p, { modus, feld }, { minderjaehrig, kind }, bericht, opts.zufall);
    }
    bericht.werbung[modus] = Array.isArray(p.ad_targeting) ? p.ad_targeting.length : null;

    pruefeFliesstexte(p, modus, { minderjaehrig, lang: opts.lang }, bericht);
  }

  return bericht;
}

module.exports = {
  applyMinorSafety,
  WERBE_ANZAHL,
  WERBE_ANFORDERUNG,
  /* Für Tests */
  liveOhneHarteWoerter,
  ohneAngefangeneWoerter,
  _ohneHarteSaetze: ohneHarteSaetze,
  _istImmerVerboten: istImmerVerboten,
  _istBeiMinderjaehrigenVerboten: istBeiMinderjaehrigenVerboten,
  _vereinheitlicht: vereinheitlicht,
  _muster: muster,
  _SPERRLISTEN: {
    immer: IMMER_VERBOTEN,
    minor: NUR_MINDERJAEHRIG,
    kind: KIND_BIS_13,
    harmlos: woerter(WOERTER.HARMLOS),
  },
  _untereAltersgrenze: untereAltersgrenze,
  _SCHUTZ_BIS: SCHUTZ_BIS,
  SCHUTZ_ALTER: SCHUTZ_BIS - 1,
  KIND_BIS,
};
