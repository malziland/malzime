/**
 * json-rettung-wege.test.js — jeder Weg durch die vier Reparatur-Stufen mit
 * der Reihenfolge der gemeldeten Stufen, jede Schnittstelle einer
 * abgeschnittenen Antwort und jede Laengengrenze.
 *
 * Geschrieben am 22.12.2026 gegen den Code VOR dem Zerlegen von repariere,
 * tryParseTruncated und boundProfileLevel (json-repair.js) und von
 * extrahiereKarten (mistral-antwort.js).
 */
const { parseSafely, applyBounds, _tryParseTruncated } = require("../json-repair");
const { isLikelyTruncated } = require("../json-abgeschnitten");
const { extrahiereLiveText, REQUIRED_CARDS } = require("../mistral-antwort");

/* Liest und liefert [Ergebnis, gemeldete Stufen]. */
function lies(text, optionen = {}) {
  const stufen = [];
  const ergebnis = parseSafely(text, {
    requireSchema: false,
    ...optionen,
    onRepair: (stufe, err) => stufen.push(err ? `${stufe}:${err.name}` : stufe),
  });
  return [ergebnis, stufen];
}
const LEER = { categories: {}, ad_targeting: [], manipulation_triggers: [], profileText: "" };
const SF = "SyntaxError";

describe("Ist die Antwort abgeschnitten?", () => {
  test.each([
    ['{"a":1}', false],
    ['{"a":[1', true],
    ['{"a":"}', true],
    ['{"a":1} "offen', true] /* nur der Text ist offen, keine Klammer */,
    ['{"a":"\\"}"}', false],
  ])("%s: %s", (text, erwartet) => expect(isLikelyTruncated(text)).toBe(erwartet));
});

describe("Reihenfolge der Stufen", () => {
  test.each([
    ["direkt", '{"a":1}', ["direct"], { a: 1, ...LEER }],
    ["leer", "  ", ["none:Error"], null],
    ["kein Text", 5, ["none:Error"], null],
    ["heuristisch", '```json\n{"a":1,}\n```', [`direct-failed:${SF}`, "heuristic"], { a: 1, ...LEER }],
    ["tolerant", "{a:1}", [`direct-failed:${SF}`, `heuristic-failed:${SF}`, "lenient"], { a: 1, ...LEER }],
    ["abgeschnitten", '{"a":1,"b":"hal', [`direct-failed:${SF}`, "truncation-recovery"], { a: 1, ...LEER }],
    [
      "abgeschnitten ohne sichere Stelle",
      '{"a":"hal',
      [
        `direct-failed:${SF}`,
        "truncation-recovery-failed:Error",
        `heuristic-failed:${SF}`,
        `lenient-failed:${SF}`,
        "truncation-recovery-failed:Error",
        `heuristic-failed:${SF}`,
        `lenient-failed:${SF}`,
        "all-failed",
      ],
      null,
    ],
    [
      "erst der Tausch der Zeichen hilft",
      "{“a”: “b”}",
      [`direct-failed:${SF}`, `heuristic-failed:${SF}`, `lenient-failed:${SF}`, "heuristic"],
      { a: "b", ...LEER },
    ],
    [
      "ueberzaehlige Klammer: nichts hilft, beide Durchgaenge werden gemeldet",
      '{"a":{"b":1}} } x',
      [
        `direct-failed:${SF}`,
        `heuristic-failed:${SF}`,
        `lenient-failed:${SF}`,
        `heuristic-failed:${SF}`,
        `lenient-failed:${SF}`,
        "all-failed",
      ],
      null,
    ],
  ])("%s", (_name, text, stufen, erwartet) => {
    const [ergebnis, gemeldet] = lies(text);
    expect({ gemeldet, ergebnis }).toEqual({ gemeldet: stufen, ergebnis: erwartet });
  });

  test("ohne Rueckmeldung und ohne Optionen: Das Schema ist Pflicht", () => {
    expect(parseSafely('{"a":1}')).toBeNull();
    expect(parseSafely('{"categories":{}}')).toEqual(LEER);
  });

  test.each([
    ["direkt", '{"a":1}', ["all-failed"]],
    ["heuristisch", '{"a":1,}', [`direct-failed:${SF}`, "all-failed"]],
    ["tolerant", "{a:1}", [`direct-failed:${SF}`, `heuristic-failed:${SF}`, `heuristic-failed:${SF}`, "all-failed"]],
    [
      "abgeschnitten",
      '{"a":{"b":1},"c":"hal',
      [
        `direct-failed:${SF}`,
        `heuristic-failed:${SF}`,
        `lenient-failed:${SF}`,
        `heuristic-failed:${SF}`,
        `lenient-failed:${SF}`,
        "all-failed",
      ],
    ],
  ])("Schema verlangt, aber keine Karten (%s): keine Stufe meldet Erfolg", (_name, text, stufen) => {
    expect(lies(text, { requireSchema: true })).toEqual([null, stufen]);
  });

  test.each([
    ['{"categories":{},}', "heuristic"],
    ["{categories:{}}", "lenient"],
    ['{"categories":{},"x":"hal', "truncation-recovery"],
  ])("Schema verlangt und vorhanden: %s -> %s", (text, stufe) => {
    const [ergebnis, stufen] = lies(text, { requireSchema: true });
    expect(ergebnis).toEqual(LEER);
    expect(stufen.at(-1)).toBe(stufe);
  });

  test("gelesen, aber kein Objekt: null", () => {
    expect(lies("0")).toEqual([null, ["direct"]]);
    expect(lies("```0```")[0]).toBeNull();
    expect(lies("null")[1][0]).toBe("direct-failed");
  });
});

describe("Schnittstelle einer abgeschnittenen Antwort", () => {
  test.each([
    ['{"a":true,"b":"x', { a: true }],
    ['{"a":false,"b":"x', { a: false }],
    ['{"a":null,"b":"x', { a: null }],
    ['{"a":null', { a: null }],
    ['{"a":1,"b":tru', { a: 1 }],
    ['{"a":1,"b":0.', { a: 1 }],
    ['{"a":1,"b":12', { a: 1 }],
    ['{"a":-1.5e+3 ,"b":"x', { a: -1500 }],
    ['{"a":[1,{"b":2},{"c":"x', { a: [1, { b: 2 }] }],
    ['{"a":[[1,2],[3', { a: [[1, 2]] }],
    ['{"a":"} ] , 5 \\" true","b":2,"c":"x', { a: '} ] , 5 " true', b: 2 }],
    ['{"a":"\\\\","b":2,"c":"x', { a: "\\", b: 2 }],
    ['{"a":{"b":1}  ,  ', { a: { b: 1 } }],
  ])("%s", (text, erwartet) => {
    expect(_tryParseTruncated(text)).toEqual({ parsed: erwartet, stage: "truncation-recovery" });
  });

  test.each([
    ["", "not an object literal"],
    [undefined, "not an object literal"],
    ["[1", "not an object literal"],
    ['{"a":"x', "no safe cut point found"],
    ['{"a":1', "no safe cut point found"],
  ])("nicht zu retten: %s", (text, meldung) => {
    const { parsed, error } = _tryParseTruncated(text);
    expect(parsed).toBeNull();
    expect(error.message).toBe(meldung);
  });

  test("bleibt der Rest unlesbar, kommt der Lesefehler zurueck", () => {
    const { parsed, error } = _tryParseTruncated('{"a" 1,"b":"x');
    expect(parsed).toBeNull();
    expect(error.name).toBe("SyntaxError");
  });
});

describe("Grenzen je Ebene", () => {
  test("Karten: hoechstens 20, Bezeichnung 200, Text 800, fehlende Bezeichnung = Schluessel, kein Objekt = keine Karte", () => {
    const viele = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`k${i}`, { value: "v" }]));
    const { standard } = applyBounds({ standard: { categories: viele } });
    expect(Object.keys(standard.categories)).toEqual(Array.from({ length: 20 }, (_, i) => `k${i}`));
    expect(standard.categories.k0).toEqual({ label: "k0", value: "v", confidence: expect.any(Number) });
    const { beast } = applyBounds({
      beast: {
        categories: {
          a: { label: "l".repeat(300), value: "w".repeat(900), confidence: 0.5 },
          b: "Text",
          c: null,
          d: { value: 7 },
        },
      },
    });
    expect(beast.categories).toEqual({
      a: { label: "l".repeat(200), value: "w".repeat(800), confidence: 0.5 },
      d: { label: "d", value: "", confidence: expect.any(Number) },
    });
  });

  test("Listen: Werbung 20 zu 300 Zeichen, Hebel 10 zu 500; nur Texte zaehlen", () => {
    const liste = (n, laenge) => [5, null, ...Array.from({ length: n }, () => "x".repeat(laenge))];
    const { standard } = applyBounds({
      standard: { ad_targeting: liste(25, 400), manipulation_triggers: liste(15, 600) },
    });
    expect(standard.ad_targeting).toEqual(Array(20).fill("x".repeat(300)));
    expect(standard.manipulation_triggers).toEqual(Array(10).fill("x".repeat(500)));
  });

  test("falsche Form wird leer, Fehlendes bleibt in den Ansichten weg und wird nur ganz oben ergaenzt", () => {
    const falsch = { categories: "Text", ad_targeting: "Text", manipulation_triggers: {}, profileText: 5 };
    expect(applyBounds({ standard: { ...falsch }, beast: {}, ...falsch })).toEqual({
      standard: LEER,
      beast: {},
      ...LEER,
    });
    /* Ein Modus in falscher Form ist kein Profil und fehlt (protokoll-ohne-ki-text.test.js). */
    expect(Object.keys(applyBounds({ standard: "Text", beast: null })).sort()).toEqual(Object.keys(LEER).sort());
    expect(applyBounds({ standard: { categories: null } }).standard).toEqual({ categories: {} });
  });

  test("Profiltext: 2000 Zeichen", () => {
    expect(applyBounds({ standard: { profileText: "p".repeat(2500) } }).standard.profileText).toHaveLength(2000);
  });
});

describe("Karten aus dem laufenden Strom", () => {
  const karte = (label, value) => `{"label":${JSON.stringify(label)},"value":${JSON.stringify(value)}}`;
  const karten = (text) => extrahiereLiveText(text).kartenStandard;
  const kopf = '{"standard":{"categories":{';

  test("Reihenfolge der Pflichtkarten, nicht der Antwort; fremde Schluessel zaehlen nicht", () => {
    const text = `${kopf}"bildung":${karte("B", "b")},"fremd":${karte("F", "f")},"herkunft":${karte("H", "h")}`;
    expect(karten(text)).toEqual([
      { schluessel: "herkunft", bezeichnung: "H", wert: "h" },
      { schluessel: "bildung", bezeichnung: "B", wert: "b" },
    ]);
    expect(REQUIRED_CARDS.indexOf("herkunft")).toBeLessThan(REQUIRED_CARDS.indexOf("bildung"));
  });

  test.each([
    ["Bezeichnung halb da", `${kopf}"bildung":{"label":"Bil`],
    ["Bezeichnung fehlt", `${kopf}"bildung":{"value":"b"}`],
    ["Bezeichnung leer", `${kopf}"bildung":${karte("", "b")}`],
    ["Text halb da", `${kopf}"bildung":{"label":"B","value":"b`],
    ["Text fehlt noch", `${kopf}"bildung":{"label":"B",`],
    ["Text leer", `${kopf}"bildung":${karte("B", "")}`],
    ["nur der Schluessel", `${kopf}"bildung":`],
    ["Karten vor der Ansicht", `{"bildung":${karte("B", "b")},"standard":{`],
    ["ohne Ansicht", `{"bildung":${karte("B", "b")}`],
  ])("%s: keine Karte", (_name, text) => {
    expect(karten(text)).toEqual([]);
  });

  test("ein Text, der erst zur naechsten Karte gehoert, wird nicht ihr Text", () => {
    const text = `${kopf}"herkunft":{"label":"H"},"bildung":${karte("B", "b")}`;
    expect(karten(text)).toEqual([{ schluessel: "bildung", bezeichnung: "B", wert: "b" }]);
  });

  test("Karten der Beast-Ansicht zaehlen nie zur sachlichen, und umgekehrt", () => {
    const text = `${kopf}"bildung":${karte("B", "s")}}},"beast":{"categories":{"bildung":${karte("B", "b")},"herkunft":${karte("H", "h")}`;
    const live = extrahiereLiveText(text);
    expect(live.kartenStandard.map((k) => k.wert)).toEqual(["s"]);
    expect(live.kartenBeast.map((k) => k.wert)).toEqual(["h", "b"]);
  });

  test("die Alterskarte wartet, wenn ihr Alter nicht feststeht; die anderen nicht", () => {
    const mit = (alter) => karten(`${kopf}"alter_geschlecht":${karte("A", alter)},"bildung":${karte("B", "b")}`);
    expect(mit("Weiblich, ~38.").map((k) => k.schluessel)).toEqual(["alter_geschlecht", "bildung"]);
    expect(mit("Du bist noch jung.").map((k) => k.schluessel)).toEqual(["bildung"]);
  });
});
