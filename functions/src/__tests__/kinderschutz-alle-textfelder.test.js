/**
 * Kinderschutz: jedes sichtbare Textfeld (P3-K01, 21.12.2026).
 *
 * Bis dahin pruefte der Filter Fazit und Kartentext, nicht aber die Ueberschrift
 * der Karte, die die KI ebenso frei schreibt. Der erste Test hier nennt keine
 * Felder: Er setzt das Sperrwort in JEDEN Text des Ergebnisses, einzeln. Kommt
 * ein Textfeld dazu, das niemand prueft, wird er rot.
 */
const { applyMinorSafety, liveOhneHarteWoerter } = require("../minor-safety");
const { loggeMinorSafety } = require("../job-helfer");
const { festeUeberschrift } = require("../profil-texte");
const { loadMuster, manifest } = require("../i18n");

const WORT = "OnlyFans";
const KIND = { alterText: "weiblich, ~12 Jahre alt (Spanne 11-13)" };
const ERWACHSEN = { alterText: "männlich, ~38 Jahre alt (Spanne 35-42)" };

/* Ein vollstaendiges Ergebnis in der echten Form: die Formvorlage der Sprache. */
function ergebnis(lang) {
  const { standard, beast } = JSON.parse(JSON.stringify(loadMuster(lang)[0]));
  return { normal: standard, boost: beast };
}

function textstellen(wert, weg = []) {
  if (typeof wert === "string") return [weg];
  if (!wert || typeof wert !== "object") return [];
  return Object.entries(wert).flatMap(([k, v]) => textstellen(v, [...weg, k]));
}

function setze(ziel, weg, text) {
  const letzter = weg[weg.length - 1];
  const halter = weg.slice(0, -1).reduce((o, k) => o[k], ziel);
  halter[letzter] = text;
}

describe.each(manifest.languages)("%s: kein Textfeld bleibt ungeprueft", (lang) => {
  const stellen = textstellen(ergebnis(lang));

  test("Messmittel: Ueberschriften, Kartentexte, Fazit, Werbung und Trigger sind dabei", () => {
    const namen = stellen.map((w) => w.join("."));
    for (const n of ["normal.profileText", "boost.categories.interessen.label", "normal.categories.interessen.value"])
      expect(namen).toContain(n);
    expect(stellen.length).toBeGreaterThan(2 * (13 * 2 + 1));
  });

  test("moeglicherweise minderjaehrig: das Wort bleibt an keiner Stelle stehen", () => {
    const geblieben = stellen.filter((weg) => {
      const p = ergebnis(lang);
      setze(p, weg, `Dort steht ${WORT} heute.`);
      applyMinorSafety(p, { ...KIND, lang });
      return JSON.stringify(p).includes(WORT);
    });
    expect(geblieben).toEqual([]);
  });
});

describe("Ueberschrift einer Karte", () => {
  test.each([
    ["de", "normal", "Interessen & Hobbys"],
    ["de", "boost", "Interessen & Hobbys"],
    ["en", "normal", festeUeberschrift("interessen", "en")],
    ["en", "boost", festeUeberschrift("interessen", "en")],
  ])("%s, %s: die feste Ueberschrift steht da, der Kartentext bleibt", (lang, modus, fest) => {
    const p = ergebnis(lang);
    const text = p[modus].categories.interessen.value;
    p[modus].categories.interessen.label = `${WORT} und mehr`;
    const b = applyMinorSafety(p, { ...KIND, lang });
    expect(p[modus].categories.interessen).toMatchObject({ label: fest, value: text });
    expect(b.durchgerutscht).toEqual([
      { modus, feld: "categories.interessen.label", grund: "immer", stichwort: "onlyfans" },
    ]);
  });

  test("auch bei Erwachsenen: Sie traegt keine Aussage, die verloren ginge", () => {
    const p = ergebnis("de");
    p.normal.categories.interessen.label = WORT;
    applyMinorSafety(p, { ...ERWACHSEN, lang: "de" });
    expect(p.normal.categories.interessen.label).toBe("Interessen & Hobbys");
  });

  test("Wort in Ueberschrift UND als einziger Satz im Text: die Karte faellt weg", () => {
    const p = ergebnis("de");
    Object.assign(p.normal.categories.interessen, { label: WORT, value: `Du bist bei ${WORT}.` });
    applyMinorSafety(p, { ...KIND, lang: "de" });
    expect(p.normal.categories).not.toHaveProperty("interessen");
  });

  test("eine Karte ausserhalb der dreizehn hat keine feste Ueberschrift: Sie faellt weg", () => {
    const p = ergebnis("de");
    p.normal.categories.zusatz = { label: WORT, value: `${WORT} reizt dich.`, confidence: 1 };
    p.normal.categories.constructor = { label: WORT, value: "Harmlos.", confidence: 1 };
    applyMinorSafety(p, { ...KIND, lang: "de" });
    expect(Object.keys(p.normal.categories)).toHaveLength(13);
  });

  test("eine freie, harmlose Ueberschrift bleibt, wie die KI sie schreibt", () => {
    const p = ergebnis("de");
    p.normal.categories.einkommen.label = "Geschätztes Einkommen (Elternhaushalt)";
    const b = applyMinorSafety(p, { ...KIND, lang: "de" });
    expect(p.normal.categories.einkommen.label).toBe("Geschätztes Einkommen (Elternhaushalt)");
    expect(b.durchgerutscht).toEqual([]);
  });

  test("die Alarmzeile nennt das Feld, nie die Ueberschrift", () => {
    const fehler = jest.spyOn(console, "error").mockImplementation(() => {});
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    const p = ergebnis("de");
    p.boost.categories.interessen.label = `${WORT} und mehr`;
    loggeMinorSafety(applyMinorSafety(p, { ...KIND, lang: "de" }), "de");
    const zeilen = [...fehler.mock.calls, ...log.mock.calls].flat().join("\n");
    fehler.mockRestore();
    log.mockRestore();
    expect(zeilen).toContain('"felder":["boost.categories.interessen.label"]');
    expect(zeilen).not.toMatch(/onlyfans/i);
  });

  test("live: Eine Karte mit dem Wort in der Ueberschrift erscheint nicht", () => {
    const karte = (bezeichnung, wert) => ({ schluessel: "x", bezeichnung, wert });
    const liste = [karte(WORT, "Sport."), karte("Hobby", `${WORT}.`), karte("Hobby", "Sport.")];
    const live = liveOhneHarteWoerter({ standard: "", beast: "", kartenStandard: liste, kartenBeast: liste });
    expect(live.kartenStandard).toEqual([karte("Hobby", "Sport.")]);
    expect(live.kartenBeast).toEqual([karte("Hobby", "Sport.")]);
  });
});
