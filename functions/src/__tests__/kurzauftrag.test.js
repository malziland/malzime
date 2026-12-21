"use strict";

/**
 * Auftrag, Antwortschema und Sperre fuer Mistral 5 Nano (vorbereitet am
 * 19.12.2026, nicht in Betrieb).
 */

const crypto = require("crypto");
const { kurzauftragFuer, WERBE_SCHEMA, _anwenden } = require("../kurzauftrag");
const { loadPrompts, loadMuster, loadKurzauftrag, manifest } = require("../i18n");
const { alsZahl, alsWort, STUFEN } = require("../sicherheit");
const { modellHindernis, modellEinstellungen, ERLAUBTE_MODELLE, MISTRAL_MODEL } = require("../config");
const { parseSafely } = require("../json-repair");

const NANO = "mistral-5-nano";
const abschnitt = (text, von, bis) => {
  const a = text.indexOf(von);
  const e = text.indexOf(bis, a);
  expect(a).toBeGreaterThan(-1);
  expect(e).toBeGreaterThan(a);
  return text.slice(a, e);
};

describe("Kurzauftrag: aus dem normalen Auftrag abgeleitet", () => {
  test.each(manifest.languages)("%s: gleich viele Vorlagen, spuerbar kuerzer, alle Stellen gefunden", (lang) => {
    const normal = loadPrompts(lang).singleLargePromptVarianten;
    const { varianten } = kurzauftragFuer(lang);
    expect(varianten).toHaveLength(normal.length);
    varianten.forEach((v, i) => expect(v.length).toBeLessThan(normal[i].length - 3000));
  });

  test.each([
    ["de", "═══ MINDERJÄHRIGE ═══", "═══ AD_TARGETING"],
    ["en", "═══ MINORS ═══", "═══ AD_TARGETING"],
    ["de", "═══ AD_TARGETING", "═══ MANIPULATION_TRIGGERS ═══"],
    ["en", "═══ AD_TARGETING", "═══ MANIPULATION_TRIGGERS ═══"],
  ])("%s: %s steht Wort fuer Wort darin (Kinderschutz, Werberegeln)", (lang, von, bis) => {
    const normal = abschnitt(loadPrompts(lang).singleLargePrompt, von, bis);
    for (const v of kurzauftragFuer(lang).varianten) expect(v).toContain(normal);
  });

  test.each([
    ["de", /15-25 Wörter|ca\. 1[05]0 Wörter|Max\. 30 Wörter|CHARAKTER-POOLS/],
    ["en", /15-25 words|~1[05]0 words|Max\. 30 words|CHARACTER POOLS/],
  ])("%s: keine Wortzahlen mehr, an denen das Nachdenken haengen bleibt", (lang, muster) => {
    expect(loadPrompts(lang).singleLargePrompt).toMatch(muster);
    for (const v of kurzauftragFuer(lang).varianten) expect(v).not.toMatch(muster);
  });

  test.each(manifest.languages)("%s: die Vorlage am Ende nennt die Sicherheit in Worten", (lang) => {
    const worte = loadKurzauftrag(lang).sicherheit;
    kurzauftragFuer(lang).varianten.forEach((v, i) => {
      const vorlage = JSON.parse(v.slice(v.lastIndexOf("\n{\n") + 1));
      const werte = ["standard", "beast"].flatMap((m) => Object.values(vorlage[m].categories).map((k) => k.confidence));
      expect(werte).toHaveLength(26);
      werte.forEach((w) => expect(worte).toContain(w));
      expect(Object.keys(vorlage)).toEqual(Object.keys(loadMuster(lang)[i]));
    });
  });

  test("de: genau der gemessene Auftrag (19.12.2026) — eine Aenderung braucht eine neue Messung", () => {
    const summe = crypto.createHash("sha256").update(kurzauftragFuer("de").varianten.join("\0")).digest("hex");
    expect(summe).toBe("f8da0eb17638ad94ca48d9a6771fc6731652b020725596d8e0dc0ab86fbbf3f9");
  });

  test("eine nicht mehr passende Stelle bricht ab, statt still wegzufallen", () => {
    expect(() => _anwenden("abc", { text: "x", neu: "y" })).toThrow(/0-mal statt 1-mal/);
    expect(() => _anwenden("x x", { text: "x", neu: "y" })).toThrow(/2-mal statt 1-mal/);
    expect(() => _anwenden("von ohne", { von: "von", bis: "ENDE", neu: "" })).toThrow(/Ende fehlt/);
  });
});

describe("Antwortschema", () => {
  test.each(manifest.languages)("%s: alle 13 Karten beider Ansichten sind Pflicht, label vor value", (lang) => {
    const { schema, strict } = kurzauftragFuer(lang).schema;
    expect(strict).toBe(true);
    for (const modus of ["standard", "beast"]) {
      const karten = schema.properties[modus].properties.categories;
      expect(karten.required).toHaveLength(13);
      expect(karten.additionalProperties).toBe(false);
      expect(Object.keys(karten.properties.herkunft.properties)).toEqual(["label", "value", "confidence"]);
    }
  });

  test("jede Formvorlage hat dieselben Felder wie das Schema", () => {
    const felder = (x) =>
      x && typeof x === "object" && !Array.isArray(x)
        ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, felder(v)]))
        : 1;
    for (const lang of manifest.languages) {
      const [erste, ...rest] = loadMuster(lang).map(felder);
      rest.forEach((v) => expect(v).toEqual(erste));
    }
  });

  test("Werbung: genau eine Liste", () => {
    expect(WERBE_SCHEMA.schema.required).toEqual(["ad_targeting"]);
  });
});

describe("Sicherheit in Worten und als Zahl", () => {
  test.each(manifest.languages)("%s: jedes Wort wird zu seiner Zahl und zurueck", (lang) => {
    const worte = loadKurzauftrag(lang).sicherheit;
    expect(worte).toHaveLength(STUFEN.length);
    worte.forEach((w, i) => {
      expect(alsZahl(w)).toBe(STUFEN[i].wert);
      expect(alsWort(STUFEN[i].wert, worte)).toBe(w);
    });
  });

  test("Zahlen bleiben wie bisher, Unbekanntes wird 0,5", () => {
    expect([0.83, 5, -1, "quatsch", null, undefined].map(alsZahl)).toEqual([0.83, 1, 0, 0.5, 0.5, 0.5]);
  });

  test("durch den ganzen Parser", () => {
    const karte = (confidence) => ({ categories: { herkunft: { label: "H", value: "Du.", confidence } } });
    const p = parseSafely(JSON.stringify({ standard: karte("sehr hoch"), beast: karte("low") }), {
      requireSchema: false,
    });
    expect(p.standard.categories.herkunft.confidence).toBe(0.92);
    expect(p.beast.categories.herkunft.confidence).toBe(0.4);
  });
});

describe("Sperre: Nano rechnet erst nach bestaetigter Datenschutz-Zusage", () => {
  test("ohne Freigabe nein, mit Freigabe fuer genau diesen Namen ja", () => {
    expect(modellHindernis(NANO)).toMatch(/nicht freigegeben/);
    expect(modellHindernis(NANO, true)).toMatch(/nicht freigegeben/);
    expect(modellHindernis(NANO, "mistral-large-2512")).toMatch(/nicht freigegeben/);
    expect(modellHindernis(NANO, NANO)).toBeNull();
  });

  test("eine veroeffentlichte Fassung mit Nummer hat dieselben Einstellungen und braucht ihre eigene Freigabe", () => {
    const fassung = "mistral-5-nano-2702";
    expect(modellEinstellungen(fassung)).toBe(modellEinstellungen(NANO));
    expect(modellHindernis(fassung, NANO)).toMatch(/nicht freigegeben/);
    expect(modellHindernis(fassung, fassung)).toBeNull();
  });

  test.each(["mistral-5-nano-latest", "mistral-5-flash", "x-mistral-5-nano-2702", "__proto__", "", undefined, 7])(
    "%p ist auch mit Freigabe nicht erlaubt",
    (modell) => expect(modellHindernis(modell, modell)).toMatch(/nicht erlaubt/)
  );

  /* Bis 21.12.2026 brauchte auch Large 4 keine (P4-K01): Umschalten haette Fotos
     an ein Modell geschickt, fuer das die Zusage nicht belegt ist. */
  test("nur Large 3 rechnet ohne Freigabe, jedes andere Modell braucht seine eigene", () => {
    expect(modellHindernis("mistral-large-2512")).toBeNull();
    expect(modellHindernis("mistral-large-2512", "mistral-large-4")).toBeNull();
    expect(modellHindernis(MISTRAL_MODEL)).toBeNull();
    const andere = ERLAUBTE_MODELLE.filter((m) => m !== "mistral-large-2512");
    expect(andere).toEqual(["mistral-large-4", NANO]);
    for (const modell of andere) {
      expect(modellHindernis(modell)).toMatch(/nicht freigegeben/);
      expect(modellHindernis(modell, "mistral-large-2512")).toMatch(/nicht freigegeben/);
      expect(modellHindernis(modell, modell)).toBeNull();
    }
  });
});
