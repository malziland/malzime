/**
 * Kinder bis 13: keine Dating-Werbung (P3-K04, 21.12.2026).
 *
 * Die Regel stand nur in der Anweisung an die KI; der Filter liess "Tinder
 * Gold" bei einem zehnjaehrigen Kind durch. Grenze: Spanne beginnt bei 13 oder
 * darunter. Ab 14 und in Erklaersaetzen und Fliesstext aendert sich nichts.
 */
jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());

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
    /* nur das obere Ende genannt (S3-K04) */
    ["weiblich, unter 14", true],
    ["weiblich, U16", true],
    ["männlich, bis 15 Jahre", true],
    ["männlich, höchstens fünfzehn", true],
    ["female, under 16", true],
    ["female, less than 14", true],
    ["female, under age 16", true],
    ["female, below the age of 16", true],
    ["weiblich, unter dem 16. Lebensjahr", true],
    ["weiblich, unter den 16-J\u00e4hrigen", true],
    ["female, less than 40", false],
    ["female, not less than 18", false],
    ["female, no less than 16", false],
    ["female, isn't less than 16", false],
    ["female, not under 16", false],
    ["female, younger than the age of 16", true],
    ["female, up to age 16", true],
    ["female, at most age 16", true],
    ["female, fewer than 14", true],
    ["female, no more than 15", true],
    ["female, aged 16 or less", true],
    ["weiblich, weniger als 14", true],
    ["weiblich, nicht mehr als 15", true],
    ["weiblich, nicht weniger als 16", false],
    ["weiblich, bis zum 16. Lebensjahr", true],
    ["weiblich, unter dem vollendeten 16. Lebensjahr", true],
    ["weiblich, unter dem Alter von 16", true],
    ["weiblich, unter der 16", true],
    ["weiblich, bis zum 40. Lebensjahr", false],
    ["weiblich, unter dem 30. Lebensjahr", false],
    ["male, younger than 16", true],
    ["weiblich, unter 18", true],
    ["weiblich, unter ca. 14", true],
    ["weiblich, bis etwa 15", true],
    ["female, under the age of 14", true],
    ["weiblich, < 14", true],
    ["weiblich, 15 oder jünger", true],
    ["female, 15 years or younger", true],
    ["männlich, nicht älter als 15", true],
    ["male, not older than 15", true],
    ["weiblich, noch nicht 14", true],
    ["weiblich, höchstens 14 oder 15", true],
    ["weiblich, unter 14, noch nicht erwachsen", true],
    ["female, under 14, not yet an adult", true],
    ["weiblich, unter 14, wirkt fast erwachsen", true],
    ["weiblich, unter 14, Trainerjacke", true],
    ["weiblich, unter 16 (U16)", true],
    ["weiblich, unter 14, also unter 14 Jahre", true],
    ["männlich, nicht unter 18", false],
    ["male, not under 18", false],
    ["weiblich, nicht jünger als 18", false],
    ["erwachsener Mann, Trainer der U16", false],
    ["weiblich, 14 oder älter", false],
    ["weiblich, 16 oder 17", false],
    ["weiblich, unter 19", false],
    ["männlich, unter 30", false],
    ["weiblich, 14 bis 16", false],
    ["weiblich, Schätzwert 14–17", false],
    ["female, my guess 14 to 17", false],
    ["female, 14 to 16", false],
    ["weiblich, ab 14", false],
    /* Nachpruefung 22.12.2026, N1-K01 und N1-K05: Eine Obergrenze irgendwo genuegt. */
    ["weiblich, ~14 Jahre alt, möglicherweise unter 14", true],
    ["female, about 14 years old, possibly under 14", true],
    ["weiblich, ~15 Jahre alt (höchstens 15)", true],
    ["Du bist weiblich, ~14 Jahre alt. Du wirkst jünger als 14.", true],
    ["weiblich, höchstens wohl 14", true],
    ["weiblich, nie über 14", true],
    ["weiblich, 14, eher jünger", true],
    ["weiblich, 14 Jahre, wahrscheinlich jünger", true],
    ["female, not a day over 14", true],
    ["female, 14 at the very most", true],
    ["female, just about 14", true],
    ["weiblich, bis vermutlich 14", true],
    ["female, looks 14", false],
    ["weiblich, ~16, nicht jünger", false],
    /* Schlusspruefung 22.12.2026, N3-K02 und N3-K03: Nur eine klare Angabe laesst Dating stehen. */
    ["weiblich, ~14 Jahre alt (eher jünger)", true],
    ["weiblich, ~14 Jahre alt. Wirkt jünger.", true],
    ["female, ~14 years old (maybe younger)", true],
    ["weiblich, ~14 Jahre alt, möglicherweise etwas jünger", true],
    ["weiblich, höchstens 14-15 Jahre alt", true],
    ["weiblich, ~15 Jahre alt (Spanne unter 14-16)", true],
    ["weiblich, fast 14-15", true],
    ["weiblich, etwa 45 kg, fast 14", true],
    ["weiblich, neben einer ~40 Jahre alten Frau, fast 14", true],
    ["weiblich, 14 mit einem unbekannten Zusatz", true],
    ["weiblich, 14?", true],
    ["weiblich, ~14 Jahre alt (+/- ein Jahr)", true],
    ["female, ~14 years old (+/- a year)", true],
    ["weiblich, ~14 Jahre alt - ein Jahr", true],
    ["weiblich, 14 +/-", true],
    ["weiblich, Spanne –14", true],
    ["weiblich, ~20 Jahre alt wirkend, tatsächlich eher unter 14", true],
    ["weiblich, ~20 Jahre alt, vielleicht auch erst 14", true],
    ["weiblich, etwa 20 Jahre jünger als die Frau, fast 14", true],
    ["männlich, 18 bis höchstens 25", false],
    ["weiblich, ~22 Jahre alt (mindestens 18, höchstens 26)", false],
    ["männlich, 45, seit 15 Jahren verheiratet", false],
    ["männlich, ~22 Jahre alt, trägt U18-Trikot", false],
    ["weiblich, 15 (Spanne 14‑16)", false],
    ["young woman, ~16 years old (range 14-18)", false],
    /* N1-K02: Erwachsene bleiben Erwachsene. */
    ["Du bist weiblich, ~22 Jahre alt (Spanne ‹18›-‹26›).", false],
    ["weiblich, Schätzung ‹18›-‹26›", false],
    ["männlich, ~45 Jahre alt (Spanne 40-50), seit 15 Jahren Brillenträger", false],
    ["male, about 45 years old, lots of 15 things", false],
    ["weiblich, fast 14, neben einer etwa 40 Jahre alten Frau", true],
    /* Schluss-Audit 22.12.2026, S3-K02: Im Zweifel Kind. */
    ["weiblich, bis einschließlich 15", true],
    ["weiblich, bis inkl. 15", true],
    ["weiblich, nicht über 15", true],
    ["weiblich, bis einschließlich ca. 15", true],
    ["weiblich, unter-16-Jährige", true],
    ["weiblich, maximum 14", true],
    ["weiblich, allerhöchstens 14", true],
    ["weiblich, 14 oder drunter", true],
    ["weiblich, keine 14", true],
    ["weiblich, knapp 14", true],
    ["weiblich, fast 14", true],
    ["weiblich, 14 minus", true],
    ["weiblich, Alter: 15-", true],
    ["weiblich, noch unter der 15er-Marke", true],
    ["weiblich, unter 14, Schuhgröße 36", true],
    ["weiblich, unter 16, ca. 45 kg", true],
    ["weiblich, unter 16 Jahre, Trikot Nummer 27", true],
    ["weiblich, 15 maximal", true],
    ["weiblich, 14 höchstens", true],
    ["weiblich, 14 Jahre, höchstens", true],
    ["weiblich, vor dem 14. Geburtstag", true],
    ["weiblich, im 14. Lebensjahr", true],
    ["female, not over 15", true],
    ["female, not above 15", true],
    ["female, under-14", true],
    ["female, in the under-16 group", true],
    ["female, up to and including 15", true],
    ["female, almost 14", true],
    ["female, not quite 14", true],
    ["female, no older than 15", true],
    ["female, 15 at most", true],
    ["female, 14 max", true],
    ["female, before her 14th birthday", true],
    ["female, pre-14", true],
    /* Klar genannt: bleibt wie bisher. */
    ["weiblich, 14 bis unter 16", false],
    ["weiblich, etwa 16", false],
    ["weiblich, ~16, sicher unter 18", false],
    ["weiblich, 16 Jahre alt", false],
    ["weiblich, 16-jährig", false],
    ["Eine 16-jährige Schülerin", false],
    ["Du bist weiblich und 15", false],
    ["Deine Züge sprechen für etwa 15 Jahre", false],
    ["weiblich, um die 16", false],
    ["weiblich, zwischen 14 und 18", false],
    ["weiblich, mindestens 14", false],
    ["weiblich, über 14", false],
    ["female, aged 15", false],
    ["female, 15 years old", false],
    ["female, 16-17", false],
    ["female, about 16 (range 14-18)", false],
    ["female, at least 16", false],
    ["weiblich, 16. Du bist Schülerin", false],
  ])("%s -> Dating gestrichen: %s", (alter, gestrichen) => {
    const { p, bericht } = lauf(alter, [...DATING, "Buch"]);
    expect(p.ad_targeting).toEqual(gestrichen ? ["Buch"] : [...DATING, "Buch"]);
    expect(bericht.entfernt.map((e) => e.grund)).toEqual(gestrichen ? ["minor", "minor", "minor"] : []);
  });

  test("die Grenze ist 13", () => expect(KIND_BIS).toBe(13));
});

/* Auftrag an die KI und Sperre duerfen nicht auseinanderlaufen (S3-K05). */
describe("der Werbe-Auftrag entscheidet wie die Sperre", () => {
  const { generateBeastAds, setFetchForTest } = require("../mistral");
  const { loadPrompts } = require("../i18n");
  afterEach(() => {
    setFetchForTest(null);
    delete process.env.MISTRAL_API_KEY;
    jest.restoreAllMocks();
  });
  test.each([
    ["weiblich, ~13 Jahre alt", true, true],
    ["weiblich, U16", true, true],
    ["weiblich, 14 bis 16", false, false],
    ["männlich, ~38 Jahre alt", false, false],
    ["weiblich", true, false] /* kein Alter genannt: bewusst verschieden */,
  ])("%s: Auftrag fuer Kinder %s, Sperre %s", async (alterText, auftragKind, sperre) => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    process.env.MISTRAL_API_KEY = "t";
    let gesendet = "";
    setFetchForTest(async (_url, init) => {
      gesendet = JSON.parse(init.body).messages[0].content;
      const inhalt = JSON.stringify({ ad_targeting: ["Buch"] });
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: inhalt } }], usage: {} }) };
    });
    await generateBeastAds({ categories: {}, profileText: "x" }, [], "de", null, { alterText });
    expect(gesendet).toBe(loadPrompts("de")[auftragKind ? "beastAdsSystemKind" : "beastAdsSystem"]);
    expect(lauf(alterText, ["Tinder Gold"]).bericht.entfernt).toHaveLength(sperre ? 1 : 0);
  });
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
