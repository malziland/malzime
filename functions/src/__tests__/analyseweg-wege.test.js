/**
 * analyseweg-wege.test.js — was der Analyseweg an jedem Ausgang tut, und in
 * welcher Reihenfolge (22.12.2026, vor dem Zerlegen von `runPipeline`
 * geschrieben).
 *
 * KI, Kinderschutz-Filter und Datenbank sind Attrappen, die ihren Aufruf in
 * EINEN Ablauf schreiben; die Uhr steht und rueckt nur vor, wo ein Schritt Zeit
 * kostet. Motiv-Entscheidung und Ueberlast-Erkennung sind echt.
 */
jest.mock("../betriebsprofil", () => ({ geltendeWerte: jest.fn() }));
jest.mock("../queue-storage", () => ({ loadImage: jest.fn() }));
jest.mock("../jobs", () => ({ setLiveText: jest.fn() }));
jest.mock("../guthaben-wache", () => ({ vermerkeAblehnung: jest.fn() }));
jest.mock("../minor-safety", () => ({ applyMinorSafety: jest.fn() }));
jest.mock("../privacy", () => ({ buildPrivacyRisks: jest.fn() }));
jest.mock("../animal", () => ({ ...jest.requireActual("../animal"), buildAnimalProfiles: jest.fn() }));
jest.mock("../job-helfer", () => ({
  ...jest.requireActual("../job-helfer"),
  getMistral: jest.fn(),
  isBeastAdsCallEnabledSafe: jest.fn(),
  loggeMinorSafety: jest.fn(),
}));

const { zeileAlsText } = require("./hilfen/als-text");
const betriebsprofil = require("../betriebsprofil");
const storage = require("../queue-storage");
const jobs = require("../jobs");
const guthaben = require("../guthaben-wache");
const { applyMinorSafety } = require("../minor-safety");
const { buildPrivacyRisks } = require("../privacy");
const animal = require("../animal");
const helfer = require("../job-helfer");
const { runPipeline } = require("../job-pipelines");

const START = 1_800_000_000_000;
const BUDGET = 300000;
const FOTO = Buffer.from("foto");

let ablauf;
let welt;
let jetzt;
let ki; /* was der KI-Aufruf bekam */
const kostet = (ms, wert) => () => {
  jetzt += ms;
  if (wert instanceof Error) throw wert;
  return wert;
};
const holt = (name, vorgabe) => {
  const w = name in welt ? welt[name] : vorgabe;
  return typeof w === "function" ? w() : w;
};
const fehler = (text, felder = {}) => Object.assign(new Error(text), felder);

const karten = (wert) => ({ categories: { hobby: { value: wert } } });
const beide = (mehr = {}) => ({
  normal: { ...karten("Fussball"), profileText: "Text N", ad_targeting: ["n1"], manipulation_triggers: ["tn"] },
  boost: { ...karten("Zocken"), profileText: "Text B", ad_targeting: ["b1"], manipulation_triggers: ["tb"] },
  ...mehr,
});

beforeEach(() => {
  ablauf = [];
  jetzt = START;
  ki = null;
  welt = { messung: {} };
  jest.spyOn(Date, "now").mockImplementation(() => jetzt);
  betriebsprofil.geltendeWerte.mockImplementation(async () => {
    ablauf.push("satz");
    return holt("satz", { werte: { requestBudgetMs: BUDGET } });
  });
  storage.loadImage.mockImplementation(async (pfad) => {
    ablauf.push(`foto ${pfad}`);
    return holt("foto", { buffer: FOTO, mimeType: "image/webp" });
  });
  guthaben.vermerkeAblehnung.mockImplementation(async (err) => {
    ablauf.push(`vermerken ${err === undefined ? "nichts" : err && err.message}`);
    holt("vermerken");
  });
  buildPrivacyRisks.mockImplementation((ein) => {
    ablauf.push(`verraten ${JSON.stringify(ein)}`);
    return ["risiko"];
  });
  animal.buildAnimalProfiles.mockImplementation((art, lang) => ({
    normalProfile: `${art}-normal-${lang}`,
    boostProfile: `${art}-boost-${lang}`,
  }));
  helfer.isBeastAdsCallEnabledSafe.mockImplementation(async () => {
    ablauf.push("werbe-schalter");
    return holt("werbeSchalter", true);
  });
  helfer.loggeMinorSafety.mockImplementation((bericht, lang) => ablauf.push(`bericht ${bericht.name} ${lang}`));
  applyMinorSafety.mockImplementation((profiles, angaben) => {
    ablauf.push(`kinderschutz ${JSON.stringify([profiles.boost && profiles.boost.ad_targeting, angaben])}`);
    if (profiles.boost) profiles.boost.ad_targeting = ["gefiltert"];
    return { name: "filter", ...holt("filter", {}) };
  });
  welt.mistral = {
    runSingleLargeCall: async (buffer, mimeType, restbudget, lang, opts) => {
      ki = { buffer, mimeType, restbudget, lang, opts };
      ablauf.push(`ki ${mimeType} ${lang}`);
      Object.assign(opts.messung, welt.messung);
      return holt("ki", beide());
    },
    generateBeastAds: async (...args) => {
      const [boost, liste, lang, messung, alter] = args;
      ablauf.push(`werbung ${JSON.stringify([boost.profileText, liste, lang, alter])}`);
      if (welt.werbeMessung) Object.assign(messung, welt.werbeMessung);
      return holt("werbung", ["neu"]);
    },
  };
  helfer.getMistral.mockImplementation(() => welt.mistral);
  for (const art of ["log", "warn", "error"])
    jest.spyOn(console, art).mockImplementation((...a) => ablauf.push(`${art}: ${zeileAlsText(...a)}`));
});
afterEach(() => jest.restoreAllMocks());

const JOB = { id: "j1", imagePath: "fach/j1.webp", lang: "en", exif: { make: "K" } };
const VORLAUF = ["satz", "foto fach/j1.webp", "ki image/webp en"];
const VERRATEN = 'verraten {"visibleText":"","fullDescription":"Text N Fussball"}';
const OHNE_ALTER = '{"alterUnlesbar":false}';
const NULL_ZAEHLER = { kiWiederholungen: 0, tokenEingabe: 0, tokenZwischenspeicher: 0, tokenAusgabe: 0 };

describe("vor der KI", () => {
  test.each([
    [{ werte: null, grund: "kein Dokument" }, "Betriebswerte fehlen: kein Dokument"],
    [{ werte: null }, "Betriebswerte fehlen: unbekannt"],
  ])("ohne Einstellungssatz %j: Fehler mit Kennzeichen, kein Foto, keine KI", async (satz, text) => {
    welt.satz = satz;
    await expect(runPipeline(JOB)).rejects.toMatchObject({ message: text, code: "config_missing" });
    expect(ablauf).toEqual(["satz"]);
  });
  test("Foto nicht ladbar: der Fehler geht an den Verarbeiter, keine KI", async () => {
    welt.foto = kostet(0, fehler("weg"));
    await expect(runPipeline(JOB)).rejects.toThrow("weg");
    expect(ablauf).toEqual(["satz", "foto fach/j1.webp"]);
  });
  test("Sprache und Kameraangaben haben Vorgaben", async () => {
    const { result } = await runPipeline({ id: "j", imagePath: "p" });
    expect(ki.lang).toBe("de");
    expect(result.exif).toEqual({});
  });
  test("das Restbudget laeuft ab dem Start, schon waehrend das Foto laedt, und wird nie negativ", async () => {
    welt.foto = kostet(1000, { buffer: FOTO, mimeType: "image/webp" });
    await runPipeline(JOB);
    expect(ki.buffer).toBe(FOTO);
    expect(ki.restbudget()).toBe(BUDGET - 1000);
    jetzt = START + BUDGET + 1;
    expect(ki.restbudget()).toBe(0);
  });
});

describe("Mensch: beide Profile", () => {
  test("Ablauf und ganzes Ergebnis", async () => {
    welt.messung = { zusatzversuche: 2, tokenEingabe: 10, tokenZwischenspeicher: 4, tokenAusgabe: 7 };
    welt.werbeMessung = { werbeAufruf: "ok" };
    welt.ki = kostet(5000, beide({ subject: "OTHER", visibleText: "  Hauptstrasse 1 " }));
    welt.werbung = kostet(700, ["neu"]);
    const ergebnis = await runPipeline(JOB);
    expect(ablauf).toEqual([
      ...VORLAUF,
      "vermerken nichts",
      'verraten {"visibleText":"Hauptstrasse 1","fullDescription":"Text N Fussball"}',
      "werbe-schalter",
      `werbung ["Text B",["n1"],"en",${OHNE_ALTER}]`,
      "vermerken nichts",
      'kinderschutz [["neu"],{"lang":"en","alterUnlesbar":false}]',
      "bericht filter en",
    ]);
    /* Als Text: auch Reihenfolge und Anzahl der Felder. */
    expect(JSON.stringify(ergebnis)).toBe(
      JSON.stringify({
        result: {
          profiles: {
            normal: {
              categories: { hobby: { value: "Fussball" } },
              ad_targeting: ["n1"],
              manipulation_triggers: ["tn"],
              profileText: "Text N",
            },
            boost: {
              categories: { hobby: { value: "Zocken" } },
              ad_targeting: ["gefiltert"],
              manipulation_triggers: ["tb"],
              profileText: "Text B",
            },
          },
          privacyRisks: ["risiko"],
          exif: { make: "K" },
          meta: { mode: "multimodal", subject: "OTHER", alterUnlesbar: false },
        },
        success: true,
        kennzahlen: {
          kiMs: 5700,
          kiWiederholungen: 2,
          tokenEingabe: 10,
          tokenZwischenspeicher: 4,
          tokenAusgabe: 7,
          werbeAufruf: "ok",
        },
      })
    );
  });
  test("nur ein Profil: das fehlende wird leer aufgefuellt", async () => {
    const LEER = { categories: {}, ad_targeting: [], manipulation_triggers: [], profileText: "" };
    welt.ki = { normal: karten("a"), boost: null };
    expect((await runPipeline(JOB)).result.profiles.boost).toEqual(LEER);
    expect(ablauf.join()).not.toMatch(/werbe-schalter|werbung/);
    welt.ki = { normal: null, boost: karten("b") };
    const { result } = await runPipeline(JOB);
    expect(result.profiles.normal).toEqual(LEER);
    expect(ablauf).toContain(`werbung [null,null,"en",${OHNE_ALTER}]`);
  });
  test("Alter aus dem Anker und nicht lesbares Alter gehen an Werbung und Filter; das Urteil des Filters gilt", async () => {
    welt.ki = beide({ alterAnker: "12", alterUnlesbar: true });
    welt.filter = { alterUnlesbar: true };
    const { result } = await runPipeline(JOB);
    expect(ablauf).toContain('werbung ["Text B",["n1"],"en",{"alterText":"12","alterUnlesbar":true}]');
    expect(ablauf).toContain('kinderschutz [["neu"],{"lang":"en","alterText":"12","alterUnlesbar":true}]');
    expect(result.meta.alterUnlesbar).toBe(true);
    welt.ki = beide({ alterAnker: "Teenager?", alterUnlesbar: false });
    expect((await runPipeline(JOB)).result.meta.alterUnlesbar).toBe(true); /* der Filter liest es selbst */
    welt.filter = { alterUnlesbar: "ja" };
    welt.ki = beide({ alterAnker: "", alterUnlesbar: "ja" });
    expect((await runPipeline(JOB)).result.meta.alterUnlesbar).toBe(false);
    expect(ablauf).toContain('kinderschutz [["neu"],{"lang":"en","alterUnlesbar":false}]');
  });
});

describe("Beast-Werbung", () => {
  const LISTE_DES_HAUPTAUFRUFS = `kinderschutz [["b1"],{"lang":"en","alterUnlesbar":false}]`;
  test("ausgeschaltet: kein Aufruf, die Liste des Hauptaufrufs geht durch den Filter", async () => {
    welt.werbeSchalter = false;
    const { kennzahlen } = await runPipeline(JOB);
    expect(ablauf).toEqual([
      ...VORLAUF,
      "vermerken nichts",
      VERRATEN,
      "werbe-schalter",
      LISTE_DES_HAUPTAUFRUFS,
      "bericht filter en",
    ]);
    expect(kennzahlen).toEqual({ kiMs: 0, ...NULL_ZAEHLER });
  });
  test("ein Anbieter ohne Werbe-Aufruf: der Schalter wird nicht gefragt", async () => {
    delete welt.mistral.generateBeastAds;
    await runPipeline(JOB);
    expect(ablauf).not.toContain("werbe-schalter");
    expect(ablauf).toContain(LISTE_DES_HAUPTAUFRUFS);
  });
  test("Beast ohne Karten: kein Aufruf", async () => {
    welt.ki = { ...beide(), boost: { categories: {}, ad_targeting: ["b1"] } };
    await runPipeline(JOB);
    expect(ablauf).not.toContain("werbe-schalter");
  });
  test("liefert er nichts: alte Liste, ein vermerkter Fehler geht an die Guthaben-Wache, die Zeit zaehlt", async () => {
    welt.werbung = kostet(300, null);
    welt.werbeMessung = { werbeAufruf: "fehler", werbeFehler: fehler("402") };
    const { kennzahlen } = await runPipeline(JOB);
    expect(ablauf).toContain("vermerken 402");
    expect(ablauf).toContain(LISTE_DES_HAUPTAUFRUFS);
    expect(kennzahlen).toEqual({ kiMs: 300, ...NULL_ZAEHLER, werbeAufruf: "fehler" });
  });
  test("wirft er: eine Zeile, alte Liste, die Analyse gelingt, die Zeit zaehlt", async () => {
    welt.werbung = kostet(400, fehler("Werbung weg"));
    const { success, kennzahlen } = await runPipeline(JOB);
    expect(success).toBe(true);
    expect(kennzahlen.kiMs).toBe(400);
    expect(ablauf.slice(-3)).toEqual([
      'log: {"step":"beast-ads-skip","error":"Werbung weg"}',
      LISTE_DES_HAUPTAUFRUFS,
      "bericht filter en",
    ]);
  });
});

describe("Tier", () => {
  test("vorgefertigte Profile, ohne Werbung und ohne Filter", async () => {
    welt.ki = kostet(50, { ...beide({ subject: "ANIMAL_ONLY", visibleText: "Katze Mimi, die Katze" }) });
    expect(await runPipeline(JOB)).toEqual({
      result: {
        profiles: { normal: "cat-normal-en", boost: "cat-boost-en" },
        privacyRisks: ["risiko"],
        exif: { make: "K" },
        meta: { mode: "animal" },
      },
      success: true,
      kennzahlen: { kiMs: 50, ...NULL_ZAEHLER },
    });
    expect(ablauf).toEqual([
      ...VORLAUF,
      "vermerken nichts",
      'verraten {"visibleText":"Katze Mimi, die Katze","fullDescription":"Text N Fussball"}',
    ]);
  });
  test("Art unbekannt: allgemeines Tierprofil, auch wenn die KI kein Profil schrieb", async () => {
    welt.ki = { normal: null, boost: null, subject: "ANIMAL_ONLY" };
    expect((await runPipeline(JOB)).result.profiles.normal).toBe("generic-normal-en");
  });
  test("Mensch und Tier: das Profil des Menschen", async () => {
    welt.ki = beide({ subject: "MIXED" });
    expect((await runPipeline(JOB)).result.meta).toMatchObject({ mode: "multimodal", subject: "MIXED" });
  });
});

describe("kein Profil: gesperrt, mit dem richtigen Grund", () => {
  const LEER = { normal: null, boost: null };
  test.each([
    ["Einstellung fehlt", fehler("x", { code: "config_missing" }), "blocked.configMissing"],
    [
      "Einstellung fehlt, sieht aus wie Ueberlast",
      fehler("HTTP 429", { code: "config_missing", status: 429 }),
      "blocked.configMissing",
    ],
    ["Ueberlast", fehler("HTTP 429", { status: 429, isRateLimit: true }), "blocked.overloaded"],
    ["anderer Fehler", fehler("kaputt"), "blocked.apiError"],
  ])("KI-Fehler (%s)", async (_n, err, blockedReason) => {
    welt.ki = kostet(80, err);
    expect(JSON.stringify(await runPipeline(JOB))).toBe(
      JSON.stringify({
        result: {
          profiles: null,
          blockedReason,
          privacyRisks: ["risiko"],
          exif: { make: "K" },
          meta: { mode: "blocked" },
        },
        success: false,
        kennzahlen: { kiMs: 80, ...NULL_ZAEHLER },
      })
    );
    expect(ablauf).toEqual([
      ...VORLAUF,
      `vermerken ${err.message}`,
      'verraten {"visibleText":"","fullDescription":""}',
    ]);
  });
  test.each([
    ["die KI lehnte ab", { ...LEER, absage: true }, "blocked.profileBlocked"],
    ["leere Antwort", LEER, "blocked.apiError"],
    ["Absage nur aehnlich", { ...LEER, absage: "ja" }, "blocked.apiError"],
    ["Profile ohne Karten", { normal: { categories: {} }, boost: { profileText: "x" } }, "blocked.apiError"],
  ])("%s", async (_n, antwort, grund) => {
    welt.ki = antwort;
    const { result, success } = await runPipeline(JOB);
    expect([result.blockedReason, success]).toEqual([grund, false]);
    expect(ablauf.join()).not.toMatch(/kinderschutz|werbung/);
  });
  test("ein Fehler ohne Inhalt gilt als Fehler der KI", async () => {
    welt.ki = () => Promise.reject(undefined);
    expect((await runPipeline(JOB)).result.blockedReason).toBe("blocked.apiError");
  });
  test("ein schon vermerkter Fehler der Nachfrage geht an die Guthaben-Wache, das Profil bleibt", async () => {
    welt.messung = { kiFehler: fehler("Nachfrage 402") };
    expect((await runPipeline(JOB)).success).toBe(true);
    expect(ablauf[3]).toBe("vermerken Nachfrage 402");
  });
  test("die Zeit der Guthaben-Wache zaehlt zur KI-Zeit", async () => {
    welt.ki = kostet(100, LEER);
    welt.vermerken = kostet(20);
    expect((await runPipeline(JOB)).kennzahlen.kiMs).toBe(120);
  });
});

describe("Live-Text", () => {
  /* Waehrend die KI schreibt: `wellen` bekommt den Rueckruf. */
  async function waehrend(wellen) {
    const geschrieben = [];
    const offen = [];
    jobs.setLiveText.mockImplementation((id, texte) => {
      geschrieben.push([id, texte && texte.standard]);
      return new Promise((fertig) => offen.push(fertig));
    });
    const fertigSchreiben = async () => {
      offen.shift()();
      await new Promise((weiter) => setTimeout(weiter, 0));
    };
    await runPipeline(JOB);
    await wellen({ welle: ki.opts.onLiveText, geschrieben, fertigSchreiben });
    return geschrieben.map(([id, text]) => `${id}:${text}`);
  }
  test("Drossel: innerhalb von zwei Sekunden nur eine Welle, genau zwei Sekunden spaeter wieder", async () => {
    const texte = await waehrend(async ({ welle, fertigSchreiben }) => {
      welle({ standard: "a" });
      await fertigSchreiben();
      jetzt += 1999;
      welle({ standard: "b" });
      jetzt += 1;
      welle({ standard: "c" });
    });
    expect(texte).toEqual(["j1:a", "j1:c"]);
  });
  test("ein neuer Versuch geht sofort durch, danach drosselt er wieder", async () => {
    const texte = await waehrend(async ({ welle, fertigSchreiben }) => {
      welle({ standard: "a", versuch: 1 });
      await fertigSchreiben();
      welle({ standard: "", versuch: 2 });
      await fertigSchreiben();
      welle({ standard: "b", versuch: 2 });
    });
    expect(texte).toEqual(["j1:a", "j1:"]);
  });
  test("nacheinander: hinter dem laufenden Schreibvorgang wartet nur der juengste Stand", async () => {
    const texte = await waehrend(async ({ welle, geschrieben, fertigSchreiben }) => {
      for (const standard of ["a", "b", "c"]) {
        welle({ standard });
        jetzt += 2000;
      }
      expect(geschrieben).toHaveLength(1);
      await fertigSchreiben();
      expect(geschrieben).toHaveLength(2);
      await fertigSchreiben();
    });
    expect(texte).toEqual(["j1:a", "j1:c"]);
  });
  test("eine Welle ohne Inhalt wirft nicht", async () => {
    expect(await waehrend(async ({ welle }) => welle(undefined))).toEqual(["j1:undefined"]);
  });
});
