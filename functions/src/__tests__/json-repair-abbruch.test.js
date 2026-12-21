/**
 * Abgebrochene Antworten (P3-K02, 21.12.2026): Bricht die KI nach dem Beginn
 * der zweiten Ansicht ab, wird an JEDER Stelle gerettet, was fertig war — auch
 * mit „…“ in einem Kartentext und mitten in einer Zahl.
 */
const { parseSafely } = require("../json-repair");
const { loadMuster } = require("../i18n");

const lies = (text) => parseSafely(text, { requireSchema: false });

function antwortMit(wort) {
  const v = JSON.parse(JSON.stringify(loadMuster("de")[0]));
  v.standard.categories.persoenlichkeit.value = `Du sagst ${wort} und bleibst ruhig. Dein Blick wirkt offen.`;
  return v;
}

const FAELLE = [
  ["ohne Anfuehrungszeichen", "Nein"],
  ["„…“ mitten im Satz", "„Nein“"],
  ["„…“ vor Komma", "„Nein“, wenn es reicht,"],
  ["„…“ vor Doppelpunkt", "„Nein“: oft"],
  ["“…” englisch vor Komma", "“No”, when it matters,"],
  ["gerade, maskiert, vor Komma", '"Nein", wenn es reicht,'],
];

describe.each([0, 2])("Einzug %i", (einzug) => {
  test.each(FAELLE)("%s: gerettet an jeder Stelle, sachliche Ansicht ganz", (_name, wort) => {
    const ganz = antwortMit(wort);
    const text = JSON.stringify(ganz, null, einzug);
    const verloren = [];
    let stellen = 0;
    for (let i = text.indexOf('"beast"') + 9; i < text.length; i++) {
      stellen += 1;
      const p = lies(text.slice(0, i));
      const karte = p && p.standard && p.standard.categories.persoenlichkeit;
      if (!karte || karte.value !== ganz.standard.categories.persoenlichkeit.value)
        verloren.push(text.slice(i - 12, i));
    }
    expect(stellen).toBeGreaterThan(1000);
    expect(verloren).toEqual([]);
  });

  test.each(FAELLE)("%s: mit einer Zeile davor lesbar, ganz und abgebrochen", (_name, wort) => {
    const ganz = antwortMit(wort);
    const text = `Hier das Ergebnis:\n${JSON.stringify(ganz, null, einzug)}`;
    expect(lies(text).beast.categories).toEqual(ganz.beast.categories);
    expect(lies(text.slice(0, -40)).standard.categories).toEqual(ganz.standard.categories);
  });
});

test("eine halbe Zahl gilt nie als Sicherheit", () => {
  const kopf =
    '{"categories":{"a":{"label":"A","value":"x","confidence":0.9},"b":{"label":"B","value":"y","confidence":';
  for (const rest of ["0", "0.", "0.8", "-"]) {
    expect(lies(kopf + rest).categories).toEqual({ a: { label: "A", value: "x", confidence: 0.9 } });
  }
});

test("typografische Zeichen als Begrenzer werden weiterhin repariert, auch abgebrochen", () => {
  const text =
    "{“categories”: {“bildung”: {“label”: “Bildung”, “value”: “Matura”, “confidence”: 0.7}}, “profileText”: “Du";
  expect(lies(text).categories.bildung).toEqual({ label: "Bildung", value: "Matura", confidence: 0.7 });
  expect(lies(text + "”}").profileText).toBe("Du");
});
