/* Wann was erscheint (22.12.2026): Die Enthuellung des fertigen Ergebnisses und
   die Live-Wellen als Protokoll mit Zeitangaben. Festgehalten am Stand vor der
   Zerlegung von starteEnthuellung() und welle() (live-anzeige.js); jede
   verschobene Pause, vertauschte Box und jeder zusaetzliche Ton faellt hier auf. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupDOM } from "./setup.js";

vi.mock("../js/i18n.js", () => ({
  t: (key) => (key === "live.warten" ? ["live.warten.0", "live.warten.1"] : key),
  getLanguage: () => "de",
  initI18n: () => Promise.resolve(),
  texteAbwarten: () => Promise.resolve(),
  applyTranslations: () => {},
}));
vi.mock("../js/klang.js", () => ({ klangAktivieren: vi.fn(), tippTon: vi.fn(), popTon: vi.fn() }));

const TAKT_MS = 10;
let live, elements, state, popTon, nachmessen, vergangen, protokoll;
let echteMatchMedia;

beforeEach(async () => {
  vi.resetModules();
  setupDOM();
  vi.useFakeTimers();
  echteMatchMedia = window.matchMedia;
  window.matchMedia = () => ({ matches: false });
  window.scrollTo = () => {};
  live = await import("../js/live-anzeige.js");
  ({ elements } = await import("../js/dom.js"));
  ({ state } = await import("../js/state.js"));
  ({ popTon } = await import("../js/klang.js"));
  live._setzeTippAnlaufMsFuerTest(0);
  vergangen = 0;
  protokoll = [];
  popTon.mockReset();
  popTon.mockImplementation(() => protokoll.push(`${vergangen} Ton`));
  nachmessen = vi.fn(() => protokoll.push(`${vergangen} Karte nachgemessen`));
  elements.realCheck.hidden = true;
});

afterEach(() => {
  live.zuruecksetzen();
  window.matchMedia = echteMatchMedia;
  vi.useRealTimers();
});

const reduziert = () => (window.matchMedia = () => ({ matches: true }));

/* Das fertig gerenderte Ergebnis; `ohne` laesst Boxen weg. */
function gerendert({ ohne = [], quiz = true } = {}) {
  elements.privacy.innerHTML = "<div></div>";
  elements.gpsMap.innerHTML = "<div></div>";
  elements.facts.innerHTML =
    '<div class="cat-group-head"></div><div class="cat-card"></div><div class="cat-card"></div>' +
    '<div class="cat-group-head"></div><div class="cat-card"></div>';
  elements.targeting.innerHTML =
    (ohne.includes("werbung") ? "" : '<div class="target-card"></div>') +
    (ohne.includes("manipulation") ? "" : '<div class="target-card warn"></div>');
  elements.dataValue.innerHTML = ohne.includes("datenwert")
    ? ""
    : `<div class="dv-card">${ohne.includes("betrag") ? "" : '<div class="dv-hero-value">0,48 €</div>'}` +
      '<div class="dv-bar-fill" data-bar-width="64" style="width: 64%"></div></div>';
  elements.realCheck.hidden = !quiz;
  elements.exportPdf.className = "export-btn";
  elements.srAnnounce.textContent = "ALTE ANSAGE";
  state.gpsMapInstance = { invalidateSize: nachmessen, remove() {} };
}

function lage() {
  const balken = elements.dataValue.querySelector(".dv-bar-fill");
  const betrag = elements.dataValue.querySelector(".dv-hero-value");
  const boxen = {
    Fotodaten: elements.privacy,
    Ort: elements.gpsMap,
    Werbung: elements.targeting.querySelector(".target-card:not(.warn)"),
    Manipulation: elements.targeting.querySelector(".target-card.warn"),
    Quiz: elements.realCheck,
    Datenwert: elements.dataValue.querySelector(".dv-card"),
  };
  Array.from(elements.facts.children).forEach((el, i) => (boxen[`Kategorie ${i}`] = el));
  const stand = {};
  for (const [name, el] of Object.entries(boxen)) {
    if (el) stand[name] = el.classList.contains("lv-verdeckt") ? "verdeckt" : "offen";
  }
  stand["PDF-Knopf"] = elements.exportPdf.classList.contains("export-btn--hidden") ? "verdeckt" : "offen";
  stand.Ansage = elements.srAnnounce.textContent;
  if (balken) stand.Balken = balken.style.width;
  if (betrag) stand.Betrag = betrag.textContent;
  return stand;
}

/* Laeuft `ms` weiter und schreibt jede Aenderung mit ihrer Zeit auf. */
async function mitschreiben(ms, vorher = lage()) {
  const ende = vergangen + ms;
  while (vergangen < ende) {
    vergangen += TAKT_MS;
    await vi.advanceTimersByTimeAsync(TAKT_MS);
    const jetzt = lage();
    for (const [name, wert] of Object.entries(jetzt)) {
      if (vorher[name] !== wert) protokoll.push(`${vergangen} ${name}: ${wert}`);
    }
    vorher = jetzt;
  }
}

/* Der Betrag zaehlt in 24 Schritten; fuer die Abfolge genuegen Anfang und Ende. */
function ohneZwischenbetraege() {
  const betraege = protokoll.filter((z) => z.includes("Betrag"));
  return protokoll.filter((z) => !z.includes("Betrag") || z === betraege[0] || z === betraege.at(-1));
}

/* Ein Lauf, der Fotodaten und Kategorien schon waehrend der Analyse zeigte. */
async function laufMitFruehenBoxen({ fotodaten = true, karten = true } = {}) {
  state.lastPrepared = fotodaten ? { exif: { make: "Kamera" }, gps: null, dateTimeOriginal: null } : null;
  live.welle({
    standard: "Du bist da",
    beast: null,
    kartenStandard: karten ? [{ schluessel: "herkunft", bezeichnung: "H", wert: "W" }] : [],
  });
  await vi.advanceTimersByTimeAsync(5000);
}

describe("Enthuellung: Zeitablauf", () => {
  it("voller Ablauf: jede Box, jeder Ton und jede Pause an ihrer Stelle", async () => {
    gerendert();
    live.starteEnthuellung();
    expect(lage()).toMatchObject({
      Fotodaten: "verdeckt",
      Ort: "verdeckt",
      Werbung: "verdeckt",
      Manipulation: "verdeckt",
      Quiz: "verdeckt",
      Datenwert: "verdeckt",
      "Kategorie 0": "verdeckt",
      "Kategorie 4": "verdeckt",
      "PDF-Knopf": "verdeckt",
      Ansage: "",
      Balken: "0px",
      Betrag: "0,48 €",
    });
    expect(protokoll).toEqual([]);
    await mitschreiben(16000);
    expect(ohneZwischenbetraege()).toMatchInlineSnapshot(`
      [
        "700 Ton",
        "700 Fotodaten: offen",
        "1800 Ton",
        "1800 Karte nachgemessen",
        "1800 Ort: offen",
        "3850 Ton",
        "3850 Kategorie 0: offen",
        "4130 Ton",
        "4130 Kategorie 1: offen",
        "4410 Ton",
        "4410 Kategorie 2: offen",
        "5060 Ton",
        "5060 Kategorie 3: offen",
        "5340 Ton",
        "5340 Kategorie 4: offen",
        "5940 Ton",
        "5940 Werbung: offen",
        "7140 Ton",
        "7140 Manipulation: offen",
        "8340 Ton",
        "8340 Quiz: offen",
        "9540 Ton",
        "9540 Datenwert: offen",
        "9540 Betrag: 0,02 €",
        "9690 Balken: 64%",
        "10690 PDF-Knopf: offen",
        "10690 Ansage: scan.srEnd",
        "10690 Betrag: 0,48 €",
      ]
    `);
  });

  it("Fotodaten und Kategorien standen schon: nur das Neue, im gestrafften Takt, die Karte sofort nachgemessen", async () => {
    await laufMitFruehenBoxen();
    popTon.mockClear();
    protokoll = [];
    gerendert();
    live.starteEnthuellung();
    expect(protokoll).toEqual(["0 Karte nachgemessen"]);
    expect(lage()).toMatchObject({
      Fotodaten: "offen",
      Ort: "offen",
      "Kategorie 0": "offen",
      "Kategorie 4": "offen",
      Werbung: "verdeckt",
      Manipulation: "verdeckt",
      Quiz: "verdeckt",
      Datenwert: "verdeckt",
      "PDF-Knopf": "verdeckt",
    });
    await mitschreiben(16000);
    expect(ohneZwischenbetraege()).toMatchInlineSnapshot(`
      [
        "0 Karte nachgemessen",
        "270 Ton",
        "270 Werbung: offen",
        "810 Ton",
        "810 Manipulation: offen",
        "1350 Ton",
        "1350 Quiz: offen",
        "1890 Ton",
        "1890 Datenwert: offen",
        "1890 Betrag: 0,02 €",
        "2040 Balken: 64%",
        "3040 PDF-Knopf: offen",
        "3040 Ansage: scan.srEnd",
        "3040 Betrag: 0,48 €",
      ]
    `);
  });

  it.each([
    ["nur die Fotodaten", { karten: false }],
    ["nur die Kategorien", { fotodaten: false }],
  ])("%s standen schon: ebenfalls der gestraffte Ablauf", async (_name, was) => {
    await laufMitFruehenBoxen(was);
    gerendert();
    live.starteEnthuellung();
    expect(lage()).toMatchObject({ Fotodaten: "offen", "Kategorie 0": "offen", Werbung: "verdeckt" });
    await mitschreiben(300);
    expect(lage().Werbung).toBe("offen");
  });

  it("ohne Werbung, Manipulation, Quiz und Datenwert: die Pausen bleiben, am Ende steht der Knopf", async () => {
    gerendert({ ohne: ["werbung", "manipulation", "datenwert"], quiz: false });
    live.starteEnthuellung();
    await mitschreiben(16000);
    expect(protokoll).toMatchInlineSnapshot(`
      [
        "700 Ton",
        "700 Fotodaten: offen",
        "1800 Ton",
        "1800 Karte nachgemessen",
        "1800 Ort: offen",
        "3850 Ton",
        "3850 Kategorie 0: offen",
        "4130 Ton",
        "4130 Kategorie 1: offen",
        "4410 Ton",
        "4410 Kategorie 2: offen",
        "5060 Ton",
        "5060 Kategorie 3: offen",
        "5340 Ton",
        "5340 Kategorie 4: offen",
        "8340 PDF-Knopf: offen",
        "8340 Ansage: scan.srEnd",
      ]
    `);
  });

  it("Datenwert-Box ohne Betrag: die Balken fahren aus, der Abschluss folgt sofort", async () => {
    await laufMitFruehenBoxen();
    protokoll = [];
    gerendert({ ohne: ["betrag"], quiz: false });
    live.starteEnthuellung();
    await mitschreiben(3000);
    expect(protokoll).toMatchInlineSnapshot(`
      [
        "0 Karte nachgemessen",
        "270 Ton",
        "270 Werbung: offen",
        "810 Ton",
        "810 Manipulation: offen",
        "1350 Ton",
        "1350 Datenwert: offen",
        "1350 PDF-Knopf: offen",
        "1350 Ansage: scan.srEnd",
        "1500 Balken: 64%",
      ]
    `);
  });

  /* Jede Pause ist ein Ausgang: Bricht der Lauf waehrend ihr ab, klingt danach
     nichts mehr, und weder Knopf noch Ansage kommen. */
  it.each([100, 800, 2000, 3300, 4000, 5900, 6500, 7700, 8900, 10100])(
    "Abbruch nach %i ms: danach kein Ton, kein Knopf, keine Ansage",
    async (ms) => {
      gerendert();
      live.starteEnthuellung();
      await mitschreiben(ms);
      live.abbrechen();
      protokoll = [];
      const betrag = lage().Betrag;
      await mitschreiben(16000);
      expect(protokoll.filter((z) => !z.includes("Balken"))).toEqual([]);
      expect(lage()).toMatchObject({ "PDF-Knopf": "verdeckt", Ansage: "", Betrag: betrag });
    }
  );

  it("ein zweiter Start loest den ersten ab: eine Staffel, ein Abschluss", async () => {
    gerendert();
    live.starteEnthuellung();
    await mitschreiben(300);
    live.starteEnthuellung();
    protokoll = [];
    await mitschreiben(16000);
    expect(protokoll.filter((z) => z.includes("Ton"))).toHaveLength(11);
    expect(protokoll[0]).toBe("1000 Ton");
  });

  it("beendet einen laufenden Live-Text samt Warte-Auge", async () => {
    live.welle({ standard: "Kurz", beast: null });
    await vi.advanceTimersByTimeAsync(3000);
    expect(elements.scanAnim.classList.contains("active")).toBe(true); /* Positivkontrolle */
    expect(elements.liveKarte.classList.contains("active")).toBe(true);
    gerendert();
    live.starteEnthuellung();
    expect(elements.scanAnim.classList.contains("active")).toBe(false);
    expect(elements.liveKarte.classList.contains("active")).toBe(false);
    expect(elements.liveTextFest.textContent).toBe("");
  });

  it.each([
    ["alles neu", false],
    ["Boxen standen schon", true],
  ])("reduzierte Bewegung, %s: sofort alles, eine Messung, ein Ton", async (_name, frueh) => {
    if (frueh) await laufMitFruehenBoxen();
    reduziert();
    protokoll = [];
    gerendert();
    live.starteEnthuellung();
    expect(protokoll).toEqual(["0 Karte nachgemessen", "0 Ton"]);
    const sofort = lage();
    expect(Object.values(sofort)).not.toContain("verdeckt");
    expect(sofort).toMatchObject({ Ansage: "scan.srEnd", Balken: "64%", Betrag: "0,48 €" });
    await mitschreiben(16000);
    expect(protokoll).toHaveLength(2);
  });
});

describe("Live-Welle: jeder Ausgang", () => {
  const karte = (n) => ({
    schluessel: ["alter_geschlecht", "herkunft", "einkommen"][n],
    bezeichnung: "B",
    wert: `WERT${n}`,
  });
  const gezeigt = () => (elements.facts.textContent.match(/WERT\d/g) || []).join();

  it.each([[null], [undefined], [{}], [{ standard: 5, beast: null }], [{ standard: "", beast: "Text" }]])(
    "%j bewirkt nichts",
    async (texte) => {
      live.welle(texte);
      await vi.advanceTimersByTimeAsync(3000);
      expect(elements.liveKarte.classList.contains("active")).toBe(false);
      expect(elements.liveTextFest.textContent).toBe("");
      expect(live.hatLiveGelaufen()).toBe(false);
    }
  );

  it("eine kuerzere oder fehlende Kartenliste nimmt nichts zurueck, jede Ansicht behaelt ihre eigene", async () => {
    const text = { standard: "Hallo", beast: "Hallo Beast" };
    live.welle({ ...text, kartenStandard: [karte(0), karte(1)], kartenBeast: [karte(2)] });
    live.welle({ ...text, kartenStandard: [karte(2)], kartenBeast: null });
    await vi.advanceTimersByTimeAsync(9000);
    expect(gezeigt()).toBe("WERT0,WERT1");
    elements.biasSwitch.checked = true;
    live.modusWechsel();
    await vi.advanceTimersByTimeAsync(9000);
    expect(gezeigt()).toBe("WERT2");
  });

  it("die zweite Welle startet keine zweite Tipp-Schleife und keinen neuen Anlauf", async () => {
    live.welle({ standard: "A".repeat(400), beast: null, tippAnlaufMs: 1000 });
    await vi.advanceTimersByTimeAsync(900);
    live.welle({ standard: "A".repeat(401), beast: null, tippAnlaufMs: 1000 });
    expect(elements.liveTextFest.textContent).toBe("");
    await vi.advanceTimersByTimeAsync(1300);
    const getippt = elements.liveTextFest.textContent.length;
    expect(getippt).toBeGreaterThan(30);
    expect(getippt).toBeLessThan(60); /* rund 40 Zeichen je Sekunde, nicht doppelt */
  });

  it("reduzierte Bewegung: Text sofort, kein Schweif, das Warte-Auge laeuft, nichts wird getippt", async () => {
    reduziert();
    elements.liveTextRausch.textContent = "REST";
    live.welle({ standard: "Ganzer Text", beast: null });
    expect(elements.liveTextFest.textContent).toBe("Ganzer Text");
    expect(elements.liveTextRausch.textContent).toBe("");
    expect(elements.scanText.textContent).toBe("live.warten.0");
    expect(live.hatLiveGelaufen()).toBe(true);
  });

  it("reduzierte Bewegung, Beast gewaehlt und leer: die Karte bleibt zu, bis Beast-Text da ist", () => {
    reduziert();
    elements.biasSwitch.checked = true;
    live.welle({ standard: "Ganzer Text", beast: null });
    expect(elements.liveKarte.classList.contains("active")).toBe(false);
    expect(live.hatLiveGelaufen()).toBe(false);
    live.welle({ standard: "Ganzer Text", beast: "Beast-Text" });
    expect(elements.liveKarte.classList.contains("active")).toBe(true);
    expect(elements.liveTextFest.textContent).toBe("Beast-Text");
  });
});
