/**
 * Kinder bis 13: keine Dating-Werbung (P3-K04, 21.12.2026).
 *
 * Die Regel stand nur in der Anweisung an die KI; der Filter liess "Tinder
 * Gold" bei einem zehnjaehrigen Kind durch. Grenze: Spanne beginnt bei 13 oder
 * darunter. Ab 14 und in Erklaersaetzen und Fliesstext aendert sich nichts.
 */
const { applyMinorSafety, KIND_BIS, _SPERRLISTEN } = require("../minor-safety");

function lauf(alterText, werbung, extra = {}) {
  const p = {
    normal: { categories: {}, ad_targeting: [...werbung], manipulation_triggers: [], profileText: "", ...extra },
  };
  const bericht = applyMinorSafety(p, { alterText });
  return { p: p.normal, bericht };
}

const DATING = ["Tinder Gold", "Dating-App Bumble", "Lovoo VIP"];

describe("Altersgrenze", () => {
  test.each([
    ["männlich, ~10 Jahre alt (Spanne 9-11)", true],
    ["weiblich, ~14 Jahre alt (Spanne 13-15)", true],
    ["weiblich, ~13 Jahre alt", true],
    ["weiblich, ~15 Jahre alt (Spanne 14-16)", false],
    ["weiblich, ~14 Jahre alt", false],
    ["männlich, ~38 Jahre alt (Spanne 35-42)", false],
    ["männlich, ~‹Zahl› Jahre alt", true] /* nicht lesbar: wie ein Kind */,
    ["Keine klaren Bildsignale.", false],
  ])("%s -> Dating gestrichen: %s", (alter, gestrichen) => {
    const { p, bericht } = lauf(alter, [...DATING, "Buch"]);
    expect(p.ad_targeting).toEqual(gestrichen ? ["Buch"] : [...DATING, "Buch"]);
    expect(bericht.entfernt.map((e) => e.grund)).toEqual(gestrichen ? ["minor", "minor", "minor"] : []);
  });

  test("die Grenze ist 13", () => expect(KIND_BIS).toBe(13));
});

test("Kind: Erklaersaetze, Karten und Fazit bleiben und werden nicht gezaehlt", () => {
  const extra = {
    manipulation_triggers: ["Dating-Apps zielen auf dein Bedürfnis nach Nähe."],
    profileText: "Flirt-Apps warten schon auf dich.",
    categories: { beziehungsstatus: { label: "Beziehungsstatus", value: "Dating-Apps wie Tinder warten." } },
  };
  const vorher = JSON.parse(JSON.stringify(extra));
  const { p, bericht } = lauf("~10 Jahre alt", ["Buch"], extra);
  expect(p).toMatchObject(vorher);
  expect(bericht.durchgerutscht).toEqual([]);
});

const gestrichen = (eintrag) => lauf("~10 Jahre alt", [eintrag]).p.ad_targeting.length === 0;

/* Je Listenwort ein Werbe-Eintrag, der nur seinetwegen faellt. */
const BEISPIEL = {
  "dating*": "Dating-App",
  "online+dating*": "Onlinedating Abo",
  "speed+dating*": "Speeddating Wien",
  "blind+date*": "Blind Date Box",
  tinder: "Tinder Gold",
  tindern: "Tindern Premium",
  bumble: "Bumble Boost",
  badoo: "Badoo",
  lovoo: "Lovoo VIP",
  "parship*": "Parship Premium",
  "elite+partner*": "ElitePartner",
  hinge: "Hinge",
  "ok+cupid*": "OkCupid",
  grindr: "Grindr",
  happn: "Happn",
  jaumo: "Jaumo",
  finya: "Finya",
  zoosk: "Zoosk",
  zweisam: "Zweisam",
  "e+darling*": "eDarling",
  "love+scout*": "LoveScout24",
  "match.com": "Match.com Abo",
  "neu.de": "Neu.de",
  "plenty of fish": "Plenty of Fish",
  "single+börse*": "Singlebörse",
  "single+portal*": "Single-Portal",
  "single+treff*": "Singletreff",
  "partner+börse*": "Partnerbörse",
  "partner+suche*": "Partnersuche App",
  "partner+vermittlung*": "Partnervermittlung",
  "partner+agentur*": "Partneragentur",
  "kontakt+börse*": "Kontaktbörse",
  "kontakt+anzeige*": "Kontaktanzeigen",
  "flirt*": "Flirt Coach",
};

test("die Tabelle nennt genau die Woerter der Liste", () => {
  expect(Object.keys(BEISPIEL).sort()).toEqual([..._SPERRLISTEN.kind.nurAlsWerbung].sort());
  expect(_SPERRLISTEN.kind.ueberall).toEqual([]);
});
test.each(Object.entries(BEISPIEL))("%s haelt „%s“", (_wort, eintrag) => expect(gestrichen(eintrag)).toBe(true));

test.each([
  ["Bumblebee Transformer"],
  ["Bumble Bee Figur"],
  ["Match Attax"],
  ["Memory Match"],
  ["Single Hits"],
  ["Tinderbox Märchen"],
  ["Software-Updating"],
  ["Lego Friends"],
])("harmlos, bleibt: %s", (eintrag) => expect(gestrichen(eintrag)).toBe(false));

/* Die Liste hat keine Woerter, die ueberall gelten. Ein leeres Suchmuster traefe
   jeden Satz; es muss keinen treffen. */
test("eine leere Liste trifft keinen Satz", () => {
  expect(_SPERRLISTEN.kind.satz.test("Du lachst gern.")).toBe(false);
});
