/**
 * Kinderschutz-Filter: das ganze Ergebnis, Feld fuer Feld (22.12.2026).
 *
 * Geschrieben VOR dem Zerlegen von applyMinorSafety, gegen den alten Stand.
 * Jeder Fall vergleicht den GANZEN Bericht (samt Reihenfolge der Felder) und
 * das GANZE Profil. Die uebrigen Testdateien pruefen einzelne Regeln; hier
 * faellt auf, wenn ein Umbau nebenbei etwas anderes veraendert.
 */
const { applyMinorSafety } = require("../minor-safety");

/* Gleicher Inhalt UND gleiche Reihenfolge der Felder. */
function assertGleich(ist, soll) {
  expect(ist).toStrictEqual(soll);
  expect(JSON.stringify(ist)).toBe(JSON.stringify(soll));
}

/* Zufall mit Zaehler: immer 0, damit die Auswahl von Hand nachrechenbar ist. */
function zaehlend(wert = 0) {
  const zufall = () => {
    zufall.zuege += 1;
    return wert;
  };
  zufall.zuege = 0;
  return zufall;
}

/* Je Sprache ein Profil, in dem jede Regel genau einmal vorkommt. */
const TEXTE = {
  de: {
    werbung: ["Lego", "Tinder Gold", "Bet365 Abo", "OnlyFans Merch", "Buch"],
    trigger: ["Bet365 lockt dich.", "OnlyFans lockt dich.", "Tinder lockt dich."],
    fazit: "Du lachst gern. OnlyFans wirbt um dich. Du bist ruhig.",
    fazitRest: "Du lachst gern. Du bist ruhig.",
    wette: "Bet365 reizt dich.",
    hartGanz: "OnlyFans reizt dich.",
    fest: "Interessen & Hobbys",
    harmlos: "Du malst gern.",
    alter: {
      kind12: "weiblich, ~13 Jahre alt (Spanne 12-14)",
      kind13: "weiblich, ~14 Jahre alt (Spanne 13-15)",
      jugend14: "weiblich, ~15 Jahre alt (Spanne 14-16)",
      jung24: "männlich, ~27 Jahre alt (Spanne 24-30)",
      jung25: "männlich, ~28 Jahre alt (Spanne 25-31)",
      erwachsen26: "männlich, ~29 Jahre alt (Spanne 26-32)",
      unlesbar: "männlich, ~‹Zahl› Jahre alt",
      ohne: "Keine klaren Bildsignale.",
    },
  },
  en: {
    werbung: ["Lego", "Tinder Gold", "Bet365 subscription", "OnlyFans merch", "Book"],
    trigger: ["Bet365 lures you.", "OnlyFans lures you.", "Tinder lures you."],
    fazit: "You like to laugh. OnlyFans is after you. You are calm.",
    fazitRest: "You like to laugh. You are calm.",
    wette: "Bet365 tempts you.",
    hartGanz: "OnlyFans tempts you.",
    fest: "Interests & Hobbies",
    harmlos: "You like to paint.",
    alter: {
      kind12: "female, ~13 years old (range 12-14)",
      kind13: "female, ~14 years old (range 13-15)",
      jugend14: "female, ~15 years old (range 14-16)",
      jung24: "male, ~27 years old (range 24-30)",
      jung25: "male, ~28 years old (range 25-31)",
      erwachsen26: "male, ~29 years old (range 26-32)",
      unlesbar: "male, ~‹number› years old",
      ohne: "No clear visual signals.",
    },
  },
};

const eingabe = (t) => ({
  ad_targeting: [...t.werbung],
  manipulation_triggers: [...t.trigger],
  profileText: t.fazit,
  categories: {
    interessen: { label: "OnlyFans-Fan", value: t.harmlos, confidence: 0.7 },
    kaufkraft: { label: "Bet365", value: t.wette, confidence: 0.5 },
    politisch: { label: "P", value: t.hartGanz },
    zusatz: { label: "OnlyFans", value: t.harmlos },
  },
});

/* Was je Altersgruppe herauskommen muss: ausgeschrieben, nicht gerechnet. */
const SOLL = {
  kind: (t, modus) => ({
    profil: {
      ad_targeting: ["Lego", t.werbung[4]],
      manipulation_triggers: [t.trigger[0], t.trigger[2]],
      profileText: t.fazitRest,
      categories: {
        interessen: { label: t.fest, value: t.harmlos, confidence: 0.7 },
        kaufkraft: { label: "Bet365", value: t.wette, confidence: 0.5 },
      },
    },
    entfernt: [
      { modus, feld: "ad_targeting", grund: "minor", stichwort: "tinder", eintrag: "Tinder Gold" },
      { modus, feld: "ad_targeting", grund: "minor", stichwort: "bet365", eintrag: t.werbung[2] },
      { modus, feld: "ad_targeting", grund: "immer", stichwort: "onlyfans", eintrag: t.werbung[3] },
      { modus, feld: "manipulation_triggers", grund: "immer", stichwort: "onlyfans", eintrag: t.trigger[1] },
    ],
    durchgerutscht: [
      { modus, feld: "profileText", grund: "immer", stichwort: "onlyfans" },
      { modus, feld: "categories.interessen.label", grund: "immer", stichwort: "onlyfans" },
      { modus, feld: "categories.kaufkraft.label", grund: "minor", stichwort: "bet365" },
      { modus, feld: "categories.kaufkraft", grund: "minor", stichwort: "bet365" },
      { modus, feld: "categories.politisch", grund: "immer", stichwort: "onlyfans" },
      { modus, feld: "categories.zusatz.label", grund: "immer", stichwort: "onlyfans" },
    ],
    satzEntfernt: [
      { modus, feld: "profileText" },
      { modus, feld: "categories.politisch" },
    ],
    werbung: 2,
  }),
  jugend: (t, modus) => {
    const s = SOLL.kind(t, modus);
    s.profil.ad_targeting = ["Lego", "Tinder Gold", t.werbung[4]];
    s.entfernt.shift();
    s.werbung = 3;
    return s;
  },
  erwachsen: (t, modus) => ({
    profil: {
      ad_targeting: ["Lego", "Tinder Gold", t.werbung[2], t.werbung[4]],
      manipulation_triggers: [t.trigger[0], t.trigger[2]],
      profileText: t.fazit,
      categories: {
        interessen: { label: t.fest, value: t.harmlos, confidence: 0.7 },
        kaufkraft: { label: "Bet365", value: t.wette, confidence: 0.5 },
        politisch: { label: "P", value: t.hartGanz },
      },
    },
    entfernt: [
      { modus, feld: "ad_targeting", grund: "immer", stichwort: "onlyfans", eintrag: t.werbung[3] },
      { modus, feld: "manipulation_triggers", grund: "immer", stichwort: "onlyfans", eintrag: t.trigger[1] },
    ],
    durchgerutscht: [
      { modus, feld: "profileText", grund: "immer", stichwort: "onlyfans" },
      { modus, feld: "categories.interessen.label", grund: "immer", stichwort: "onlyfans" },
      { modus, feld: "categories.politisch", grund: "immer", stichwort: "onlyfans" },
      { modus, feld: "categories.zusatz.label", grund: "immer", stichwort: "onlyfans" },
    ],
    satzEntfernt: [],
    werbung: 4,
  }),
};

/* Alter -> [Gruppe, alter, alterBis, alterUnlesbar, minderjaehrig]. 13 und 25
   gehoeren noch zum Schutz, 14 und 26 nicht mehr. */
const ALTER = [
  ["kind12", "kind", 12, 14, false, true],
  ["kind13", "kind", 13, 15, false, true],
  ["jugend14", "jugend", 14, 16, false, true],
  ["jung24", "jugend", 24, 30, false, true],
  ["jung25", "jugend", 25, 31, false, true],
  ["erwachsen26", "erwachsen", 26, 32, false, false],
  ["unlesbar", "kind", null, null, true, true],
  ["ohne", "erwachsen", null, null, false, false],
];

describe.each(["de", "en"])("%s: ganzer Bericht und ganzes Profil", (lang) => {
  const t = TEXTE[lang];
  test.each(ALTER)("%s wird behandelt wie: %s", (name, gruppe, alter, alterBis, alterUnlesbar, minderjaehrig) => {
    const p = { normal: eingabe(t), boost: eingabe(t) };
    const zufall = zaehlend();
    const bericht = applyMinorSafety(p, { lang, alterText: t.alter[name], zufall });
    const n = SOLL[gruppe](t, "normal");
    const b = SOLL[gruppe](t, "boost");
    assertGleich(p, { normal: n.profil, boost: b.profil });
    assertGleich(bericht, {
      applied: true,
      alter,
      alterBis,
      entfernt: [...n.entfernt, ...b.entfernt],
      durchgerutscht: [...n.durchgerutscht, ...b.durchgerutscht],
      satzEntfernt: [...n.satzEntfernt, ...b.satzEntfernt],
      werbung: { normal: n.werbung, boost: b.werbung },
      gekappt: [],
      lang,
      alterUnlesbar,
      minderjaehrig,
    });
    expect(zufall.zuege).toBe(0);
  });
});

const LEER = {
  applied: false,
  alter: null,
  alterBis: null,
  entfernt: [],
  durchgerutscht: [],
  satzEntfernt: [],
  werbung: {},
  gekappt: [],
  lang: null,
};
const KIND = "~12 Jahre alt (Spanne 11-13)";
const JUGEND = "~15 Jahre alt (Spanne 14-16)";
const ERWACHSEN = "~38 Jahre alt (Spanne 35-42)";
const karte = (value) => ({ categories: { alter_geschlecht: { value } } });

describe("Bericht ohne pruefbares Profil", () => {
  test.each([[null], [undefined], ["text"], [7], [false]])("%p: der leere Bericht, ohne Altersfelder", (profile) => {
    assertGleich(applyMinorSafety(profile, { alterText: KIND }), LEER);
    assertGleich(applyMinorSafety(profile, { lang: "en" }), { ...LEER, lang: "en" });
    assertGleich(applyMinorSafety(profile), LEER);
  });
  test("ein leeres Objekt traegt die Altersfelder, aber keinen Modus", () => {
    assertGleich(applyMinorSafety({}), { ...LEER, alterUnlesbar: false, minderjaehrig: false });
  });
  test("ein fehlender Modus fehlt auch in der Zaehlung, ein Modus ohne Werbung zaehlt null", () => {
    const b = applyMinorSafety({ normal: null, boost: {} }, { alterText: KIND });
    assertGleich(b, {
      ...LEER,
      alter: 11,
      alterBis: 13,
      werbung: { boost: null },
      alterUnlesbar: false,
      minderjaehrig: true,
    });
  });
});

describe("Woher das Alter kommt", () => {
  const alter = (p, opts) => applyMinorSafety(p, opts).alter;
  test("Anker vor Karte normal vor Karte boost", () => {
    const p = () => ({ normal: karte("~40 Jahre alt"), boost: karte("~50 Jahre alt") });
    expect(alter(p(), { alterText: "~12 Jahre alt" })).toBe(12);
    expect(alter(p(), {})).toBe(40);
    expect(alter(p(), { alterText: "" })).toBe(40);
    expect(alter({ normal: karte(""), boost: karte("~50 Jahre alt") })).toBe(50);
    expect(alter({ boost: karte("~50 Jahre alt") })).toBe(50);
    expect(alter({ normal: { categories: { alter_geschlecht: null } }, boost: { categories: null } })).toBeNull();
  });
  test("ein Anker ohne Alter wird nicht durch die Karte ersetzt", () => {
    const b = applyMinorSafety({ normal: karte("~12 Jahre alt") }, { alterText: "Keine klaren Bildsignale." });
    expect([b.alter, b.minderjaehrig]).toEqual([null, false]);
  });
  test("„nicht lesbar“ vom Aufrufer gilt nur als echtes true und schlaegt ein lesbares Erwachsenenalter", () => {
    const lauf = (alterUnlesbar) => {
      const p = { normal: { ad_targeting: ["Tinder Gold", "Bet365"] } };
      const b = applyMinorSafety(p, { alterText: ERWACHSEN, alterUnlesbar });
      return [b.alter, b.alterUnlesbar, b.minderjaehrig, p.normal.ad_targeting.length];
    };
    expect(lauf(true)).toEqual([35, true, true, 0]);
    for (const wert of ["true", 1, {}, null, undefined, false]) expect(lauf(wert)).toEqual([35, false, false, 2]);
  });
});

describe("Welche Liste das Stichwort liefert", () => {
  const erster = (eintrag, alterText, feld = "ad_targeting") =>
    applyMinorSafety({ normal: { [feld]: [eintrag] } }, { alterText }).entfernt[0];
  test("harte Liste vor Stufe 2 vor Dating", () => {
    expect(erster("Tinder Bet365 OnlyFans", KIND)).toMatchObject({ grund: "immer", stichwort: "onlyfans" });
    expect(erster("Tinder Bet365", KIND)).toMatchObject({ grund: "minor", stichwort: "bet365" });
    expect(erster("Tinder", KIND)).toMatchObject({ grund: "minor", stichwort: "tinder" });
    expect(erster("Tinder", JUGEND)).toBeUndefined();
  });
  test("Woerter „nur als Werbung“ gelten in der Werbung, nicht in Triggern und Fliesstext", () => {
    expect(erster("Revolver", ERWACHSEN)).toMatchObject({ grund: "immer", stichwort: "revolver" });
    expect(erster("Revolver", KIND, "manipulation_triggers")).toBeUndefined();
    expect(erster("Jackpot", KIND)).toMatchObject({ grund: "minor", stichwort: "jackpot" });
    expect(erster("Jackpot", KIND, "manipulation_triggers")).toBeUndefined();
    const p = { normal: { profileText: "Ein Revolver und ein Jackpot." } };
    const b = applyMinorSafety(p, { alterText: KIND });
    expect([b.durchgerutscht, p.normal.profileText]).toEqual([[], "Ein Revolver und ein Jackpot."]);
  });
  test("im Fliesstext: harte Liste vor Stufe 2, je Text eine Meldung", () => {
    const p = { normal: { profileText: "Bet365 und OnlyFans." } };
    const b = applyMinorSafety(p, { alterText: KIND });
    expect(b.durchgerutscht).toEqual([{ modus: "normal", feld: "profileText", grund: "immer", stichwort: "onlyfans" }]);
  });
  test("der Eintrag im Bericht endet nach 80 Zeichen", () => {
    const lang = `OnlyFans ${"x".repeat(100)}`;
    expect(erster(lang, ERWACHSEN).eintrag).toBe(lang.slice(0, 80));
    const stufe2 = `Bet365 ${"x".repeat(100)}`;
    expect(erster(stufe2, KIND).eintrag).toBe(stufe2.slice(0, 80));
  });
});

describe("Auswahl der Werbung", () => {
  const vorrat = (n) => Array.from({ length: n }, (_, i) => `Marke ${i + 1}`);
  test("ein Zug weniger als Eintraege, je Modus, normal zuerst; die Auswahl ist nachrechenbar", () => {
    const zufall = zaehlend(0);
    const p = { normal: { ad_targeting: vorrat(10) }, boost: { ad_targeting: vorrat(16) } };
    const b = applyMinorSafety(p, { alterText: ERWACHSEN, zufall });
    expect(zufall.zuege).toBe(9 + 15);
    /* Immer 0 schiebt den ersten Eintrag ans Ende und die uebrigen um eins vor. */
    expect(p.normal.ad_targeting).toEqual(vorrat(10).slice(1, 9));
    expect(p.boost.ad_targeting).toEqual(vorrat(16).slice(1, 9));
    assertGleich(b.gekappt, [
      { modus: "normal", feld: "ad_targeting", von: 10, auf: 8 },
      { modus: "boost", feld: "ad_targeting", von: 16, auf: 8 },
    ]);
    expect(b.applied).toBe(false);
  });
  test("die Zuege wirken in ihrer Reihenfolge", () => {
    const folge = [0.9, 0.1, 0.5, 0.3, 0.7, 0.2, 0.8, 0.4, 0.6, 0.05, 0.95];
    let n = 0;
    const p = { normal: { ad_targeting: vorrat(12) } };
    applyMinorSafety(p, { alterText: ERWACHSEN, zufall: () => folge[n++] });
    expect(n).toBe(11);
    expect(p.normal.ad_targeting).toEqual([1, 4, 5, 7, 8, 9, 10, 12].map((i) => `Marke ${i}`));
  });
  test.each([
    [8, 0, 8, 0],
    [9, 0, 8, 8],
    [9, 1, 8, 0],
    [11, 2, 8, 8],
  ])("%i Eintraege, davon %i gestrichen: %i gezeigt, %i Zuege", (alle, gestrichen, gezeigt, zuege) => {
    const zufall = zaehlend();
    const p = { normal: { ad_targeting: [...Array(gestrichen).fill("Bet365"), ...vorrat(alle - gestrichen)] } };
    const b = applyMinorSafety(p, { alterText: KIND, zufall });
    expect([p.normal.ad_targeting.length, b.werbung.normal, zufall.zuege]).toEqual([gezeigt, gezeigt, zuege]);
    const von = alle - gestrichen;
    expect(b.gekappt).toEqual(von > 8 ? [{ modus: "normal", feld: "ad_targeting", von, auf: 8 }] : []);
  });
  test("Trigger ziehen keinen Zufall", () => {
    const zufall = zaehlend();
    const p = { normal: { manipulation_triggers: vorrat(20) } };
    expect(applyMinorSafety(p, { alterText: KIND, zufall }).gekappt).toEqual([]);
    expect([p.normal.manipulation_triggers.length, zufall.zuege]).toEqual([20, 0]);
  });
});

describe("Was am uebergebenen Objekt veraendert wird", () => {
  test("ohne Treffer bleibt jedes Feld dasselbe Objekt — auch eingefroren", () => {
    const werbung = Object.freeze(["Lego"]);
    const trigger = Object.freeze(["Du lachst."]);
    const kategorien = Object.freeze({ interessen: Object.freeze({ label: "I", value: "Du malst." }) });
    const modus = Object.freeze({
      ad_targeting: werbung,
      manipulation_triggers: trigger,
      profileText: "Du malst.",
      categories: kategorien,
    });
    const p = Object.freeze({ normal: modus });
    expect(() => applyMinorSafety(p, { alterText: KIND })).not.toThrow();
    expect(p.normal.ad_targeting).toBe(werbung);
    expect(p.normal.manipulation_triggers).toBe(trigger);
  });
  test("mit Treffer kommt eine neue Liste; die alte bleibt, wie sie war", () => {
    const alt = Object.freeze(["Lego", "OnlyFans"]);
    const p = { normal: { ad_targeting: alt, manipulation_triggers: alt } };
    applyMinorSafety(p, { alterText: ERWACHSEN });
    expect(p.normal).toEqual({ ad_targeting: ["Lego"], manipulation_triggers: ["Lego"] });
    expect(alt).toEqual(["Lego", "OnlyFans"]);
  });
  test("faellt alles weg, bleibt eine leere Liste", () => {
    const p = { normal: { ad_targeting: ["OnlyFans"] } };
    const b = applyMinorSafety(p, { alterText: ERWACHSEN });
    expect([p.normal, b.werbung, b.applied]).toEqual([{ ad_targeting: [] }, { normal: 0 }, true]);
  });
  test("ein Treffer nur im Fliesstext setzt applied nicht", () => {
    const p = { normal: { profileText: "Munition." } };
    const b = applyMinorSafety(p, { alterText: KIND });
    expect([p.normal.profileText, b.applied, b.satzEntfernt.length]).toEqual(["", false, 1]);
  });
  test("Felder, die keine Liste sind, bleiben stehen", () => {
    for (const wert of ["OnlyFans", null, 5, { 0: "OnlyFans" }]) {
      const p = { normal: { ad_targeting: wert, manipulation_triggers: wert } };
      const b = applyMinorSafety(p, { alterText: KIND });
      expect(p.normal).toEqual({ ad_targeting: wert, manipulation_triggers: wert });
      expect([b.werbung, b.entfernt]).toEqual([{ normal: null }, []]);
    }
  });
  test("kaputte Eintraege in der Werbung bleiben an ihrem Platz", () => {
    const p = { normal: { ad_targeting: [null, 7, "OnlyFans", undefined, { name: "Lego" }, ""] } };
    applyMinorSafety(p, { alterText: KIND });
    expect(p.normal.ad_targeting).toStrictEqual([null, 7, undefined, { name: "Lego" }, ""]);
  });
});

describe("Karten", () => {
  const lauf = (categories, opts) => {
    const p = { normal: { categories } };
    const bericht = applyMinorSafety(p, opts);
    return { karten: p.normal.categories, bericht };
  };
  test("Ueberschrift und Text getroffen, Karte ohne feste Ueberschrift: weg, aber beides gemeldet", () => {
    const { karten, bericht } = lauf(
      { zusatz: { label: "OnlyFans", value: "Du malst. OnlyFans lockt." } },
      { alterText: KIND }
    );
    expect(karten).toEqual({});
    expect(bericht.durchgerutscht.map((d) => d.feld)).toEqual(["categories.zusatz.label", "categories.zusatz"]);
    expect(bericht.satzEntfernt).toEqual([{ modus: "normal", feld: "categories.zusatz" }]);
  });
  test("Ueberschrift und Text getroffen, bekannte Karte: feste Ueberschrift und gekuerzter Text", () => {
    const { karten } = lauf(
      { interessen: { label: "OnlyFans", value: "Du malst. OnlyFans lockt.", confidence: 1 } },
      { alterText: KIND }
    );
    expect(karten).toEqual({ interessen: { label: "Interessen & Hobbys", value: "Du malst.", confidence: 1 } });
  });
  test("ohne Sprache gilt die deutsche Ueberschrift, mit „en“ die englische", () => {
    const bei = (lang) =>
      lauf({ interessen: { label: "OnlyFans" } }, { alterText: ERWACHSEN, lang }).karten.interessen.label;
    expect([bei(undefined), bei("de"), bei("en")]).toEqual([
      "Interessen & Hobbys",
      "Interessen & Hobbys",
      "Interests & Hobbies",
    ]);
  });
  test("leere und kaputte Karten bleiben unberuehrt", () => {
    const karten = { a: null, b: { label: null, value: 5 }, c: {}, d: "OnlyFans", e: { label: "", value: "" } };
    const { karten: danach, bericht } = lauf({ ...karten }, { alterText: KIND });
    expect(danach).toStrictEqual(karten);
    expect(bericht.durchgerutscht).toEqual([]);
  });
});

test("ein sehr kurzer Anker zaehlt: Nur die Zahl 12 schuetzt wie jedes andere Kinderalter", () => {
  const profil = { ad_targeting: ["Lego", "Tinder Gold"], categories: {} };
  const bericht = applyMinorSafety({ normal: profil, boost: null }, { lang: "de", alterText: "12" });
  expect(bericht).toMatchObject({ alter: 12, minderjaehrig: true });
  expect(profil.ad_targeting).toEqual(["Lego"]);
});
