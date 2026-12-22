/**
 * einstellungssatz-lesen-wege.test.js — was das Lesen des Einstellungssatzes an
 * jedem Ausgang liefert, merkt und protokolliert (22.12.2026, vor dem Zerlegen
 * von `leseFrisch` geschrieben).
 *
 * Die Uhr ist gestellt; jeder Datenbankzugriff wird von Hand beantwortet.
 */
const mockWelt = { zugriffe: [], sofortWurf: null };
jest.mock("../db", () => ({
  datenbank: () => {
    if (mockWelt.sofortWurf) throw mockWelt.sofortWurf;
    return {
      doc: (pfad) => ({
        get: () =>
          new Promise((antworte, scheitere) =>
            mockWelt.zugriffe.push({
              pfad,
              scheitere,
              mit: (daten) => antworte({ exists: daten !== undefined, data: () => daten }),
              wirftBeimAuspacken: (err) =>
                antworte({
                  exists: true,
                  data: () => {
                    throw err;
                  },
                }),
            })
          ),
      }),
    };
  },
}));

const { MISTRAL_MODEL } = require("../config");
const { SATZ } = require("../test-satz");
const { zeileAlsText } = require("./hilfen/als-text");

const START = 1_800_000_000_000;
let geltendeWerte;
let gescheitert;
let ausgabe;

beforeEach(() => {
  jest.resetModules(); /* jede Pruefung beginnt mit einer frischen Instanz */
  jest.useFakeTimers({ now: START, doNotFake: ["nextTick"] });
  Object.assign(mockWelt, { zugriffe: [], sofortWurf: null });
  ausgabe = [];
  for (const art of ["log", "warn", "error"])
    jest.spyOn(console, art).mockImplementation((...a) => ausgabe.push(`${art}: ${zeileAlsText(...a)}`));
  ({ geltendeWerte, letzterLeseversuchGescheitert: gescheitert } = require("../betriebsprofil"));
});
afterEach(() => {
  expect(jest.getTimerCount()).toBe(0); /* kein Zeitgeber bleibt liegen */
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const spuelen = () => jest.advanceTimersByTimeAsync(0);
const dokument = (mehr = {}, name = "t1") => ({ aktiv: name, profile: { [name]: SATZ }, ...mehr });
/* Ein Aufruf, dessen Datenbankzugriff `antworten` beantwortet. */
async function lies(antworten) {
  const lauf = geltendeWerte();
  await spuelen();
  if (antworten) antworten(mockWelt.zugriffe.at(-1));
  return lauf;
}
const mit = (daten) => (zugriff) => zugriff.mit(daten);
const scheitert = (text) => (zugriff) => zugriff.scheitere(new Error(text));
const zeile = (art, felder) =>
  `${art}: ${JSON.stringify({ step: "betriebsprofil", quelle: "fehlt", profil: null, modell: null, grund: null, ...felder })}`;
const GUT = zeile("log", {
  quelle: "firestore",
  profil: "t1",
  modell: MISTRAL_MODEL,
  zeitgrenzeMs: SATZ.singleLargeTimeoutMs,
  maxTokens: SATZ.singleLargeMaxTokens,
});
const GELESEN = { werte: SATZ, quelle: "firestore", grund: null, profil: "t1", modell: MISTRAL_MODEL };

test("gueltiger Satz: ganze Antwort, eine Zeile, das richtige Dokument", async () => {
  expect(await lies(mit(dokument()))).toEqual({ zeit: START, ...GELESEN });
  expect(ausgabe).toEqual([GUT]);
  expect(mockWelt.zugriffe[0].pfad).toBe("config/betriebsprofil");
  expect(gescheitert()).toBe(false);
});

describe("kein gueltiger Satz: Fehlerzeile mit Grund, vergisst den letzten Stand", () => {
  test.each([
    ["kein Dokument", undefined, "kein Dokument"],
    ["leeres Dokument", null, "kein aktives Profil benannt"],
    ["aktiv ist kein Text", dokument({ aktiv: 7 }), "kein aktives Profil benannt"],
    ["aktiv ist leer", dokument({ aktiv: "" }), "kein aktives Profil benannt"],
    ["aktiv fehlt in der Liste", dokument({ aktiv: "anders" }), 'Profil "anders" ist nicht hinterlegt'],
    ["Liste ist kein Objekt", dokument({ profile: "x" }), 'Profil "t1" ist nicht hinterlegt'],
    [
      "Satz unvollstaendig",
      dokument({ profile: { t1: { ...SATZ, stundenlimit: undefined } } }),
      'Profil "t1" abgelehnt: stundenlimit fehlt — ohne diesen Wert laeuft keine Analyse',
    ],
  ])("%s", async (_n, daten, grund) => {
    await lies(mit(dokument()));
    jest.setSystemTime(START + 30000);
    const jetzt = Date.now();
    expect(await lies(mit(daten))).toEqual({
      zeit: jetzt,
      werte: null,
      quelle: "fehlt",
      grund,
      profil: null,
      modell: null,
    });
    expect(ausgabe).toEqual([GUT, zeile("error", { grund })]);
    expect(gescheitert()).toBe(false);
    /* Ein Lesefehler danach holt den alten Stand nicht zurueck. */
    expect((await lies(scheitert("weg"))).werte).toBeNull();
    expect(gescheitert()).toBe(true);
    expect(ausgabe.at(-1)).toBe(
      `warn: ${JSON.stringify({
        step: "betriebsprofil",
        quelle: "fehlt",
        profil: null,
        modell: null,
        grund: "nicht lesbar: weg",
        severity: "WARNING",
        letzterStand: false,
      })}`
    );
  });
  test("ein nicht erlaubtes Modell geht jedem anderen Mangel vor", async () => {
    const { grund } = await lies(mit({ modell: "erfunden" }));
    expect(grund).toMatch(/erfunden/);
    expect(grund).not.toMatch(/aktives Profil/);
  });
});

describe("gerade nicht lesbar", () => {
  const LETZTER = { ...GELESEN, letzterStand: true };
  const warnung = (grund, standAlterMs) =>
    `warn: ${JSON.stringify({
      step: "betriebsprofil",
      quelle: "fehlt",
      profil: null,
      modell: null,
      grund,
      severity: "WARNING",
      letzterStand: true,
      standAlterMs,
    })}`;

  test.each([
    ["Fehler der Datenbank", scheitert("weg"), "nicht lesbar: weg"],
    ["Fehler beim Auspacken", (z) => z.wirftBeimAuspacken(new Error("krumm")), "nicht lesbar: krumm"],
  ])("%s: der letzte Stand gilt weiter, fuenf Sekunden ohne neuen Zugriff", async (_n, stoerung, grund) => {
    await lies(mit(dokument()));
    jest.setSystemTime(START + 40000);
    expect(await lies(stoerung)).toEqual({ zeit: START + 15000, ...LETZTER });
    expect(ausgabe).toEqual([GUT, warnung(grund, 40000)]);
    expect(gescheitert()).toBe(true);

    jest.setSystemTime(START + 44999);
    expect(await geltendeWerte()).toMatchObject({ letzterStand: true });
    expect(mockWelt.zugriffe).toHaveLength(2);
    jest.setSystemTime(START + 45000);
    expect(await lies(mit(dokument()))).toEqual({ zeit: START + 45000, ...GELESEN });
    expect(ausgabe.at(-1)).toBe(GUT);
    expect(gescheitert()).toBe(false);
  });
  test("das Alter des Standes zaehlt ab dem Beginn des Lesens, nicht ab der Antwort", async () => {
    await lies((zugriff) => {
      jest.setSystemTime(START + 1500);
      zugriff.mit(dokument());
    });
    jest.setSystemTime(START + 40000);
    await lies(scheitert("weg"));
    expect(ausgabe).toEqual([GUT, warnung("nicht lesbar: weg", 40000)]);
  });
  test("schon der Zugriff auf die Datenbank wirft: wie jeder Lesefehler", async () => {
    mockWelt.sofortWurf = new Error("keine Verbindung");
    expect((await geltendeWerte()).grund).toBe("nicht lesbar: keine Verbindung");
    expect(ausgabe).toHaveLength(1);
  });
  test("bleibt die Stoerung gleich, kommt nur eine Zeile; wechselt der Grund, eine neue", async () => {
    for (const text of ["weg", "weg", "anders"]) await lies(scheitert(text));
    expect(ausgabe.map((z) => z.match(/nicht lesbar: \w+/)[0])).toEqual(["nicht lesbar: weg", "nicht lesbar: anders"]);
    expect(mockWelt.zugriffe).toHaveLength(3); /* ohne Stand wird jedes Mal gelesen */
  });
});

describe("Zeitlimit", () => {
  test("erster Lesevorgang fuenf Sekunden, danach zwei; die spaete Antwort meldet nur ihre Dauer", async () => {
    let fertig = false;
    const kalt = geltendeWerte().finally(() => (fertig = true));
    await jest.advanceTimersByTimeAsync(4999);
    expect(fertig).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect((await kalt).grund).toBe("nicht lesbar: Zeitlimit 5000 ms");

    fertig = false;
    const warm = geltendeWerte().finally(() => (fertig = true));
    await jest.advanceTimersByTimeAsync(1999);
    expect(fertig).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect((await warm).grund).toBe("nicht lesbar: Zeitlimit 2000 ms");

    ausgabe = [];
    mockWelt.zugriffe[0].mit(dokument());
    mockWelt.zugriffe[1].scheitere(new Error("doch nicht"));
    await spuelen();
    expect(ausgabe).toEqual(['log: {"step":"betriebsprofil","status":"spaete-antwort","dauerMs":7000}']);
    /* Die verspaetete Antwort gilt nicht nachtraeglich als gelesen. */
    expect((await lies(scheitert("weg"))).werte).toBeNull();
  });
  test("scheitert der erste Lesevorgang sofort, gilt fuer den zweiten schon das kurze Limit", async () => {
    await lies(scheitert("weg"));
    const zweiter = geltendeWerte();
    await jest.advanceTimersByTimeAsync(2000);
    expect((await zweiter).grund).toBe("nicht lesbar: Zeitlimit 2000 ms");
  });
});

describe("gleichzeitige Leser und Zwischenspeicher", () => {
  test("ein Zugriff fuer alle, jeder bekommt eine eigene Kopie", async () => {
    const leser = [geltendeWerte(), geltendeWerte(), geltendeWerte()];
    await spuelen();
    expect(mockWelt.zugriffe).toHaveLength(1);
    mockWelt.zugriffe[0].mit(dokument());
    const [a, b, c] = await Promise.all(leser);
    expect(b).toEqual(a);
    a.werte.stundenlimit = 1;
    b.werte.stundenlimit = 2;
    expect(c.werte.stundenlimit).toBe(SATZ.stundenlimit);
    expect((await geltendeWerte()).werte.stundenlimit).toBe(SATZ.stundenlimit);
  });
  test("dreissig Sekunden ab dem Beginn des Lesens wird nicht neu gelesen", async () => {
    const lauf = geltendeWerte();
    await jest.advanceTimersByTimeAsync(1000);
    mockWelt.zugriffe[0].mit(dokument());
    await lauf;
    jest.setSystemTime(START + 29999);
    await geltendeWerte();
    expect(mockWelt.zugriffe).toHaveLength(1);
    jest.setSystemTime(START + 30000);
    await lies(mit(dokument()));
    expect(mockWelt.zugriffe).toHaveLength(2);
    expect(ausgabe).toEqual([GUT]); /* gleicher Zustand, keine zweite Zeile */
  });
  test("ein anderer gueltiger Satz ist ein Zustandswechsel", async () => {
    await lies(mit(dokument()));
    jest.setSystemTime(START + 30000);
    await lies(mit(dokument({}, "t2")));
    expect(ausgabe).toEqual([GUT, GUT.replace('"t1"', '"t2"')]);
  });
  test("ebenso derselbe Satz mit einem anderen Modell", async () => {
    const { PROFILE, AKTIV } = require("../produktiv-satz"); /* der Testsatz passt nicht zu Large 4 */
    const mitModell = (modell) => mit({ aktiv: AKTIV, profile: PROFILE, modell, modellFreigabe: modell });
    await lies(mitModell(MISTRAL_MODEL));
    jest.setSystemTime(START + 30000);
    expect((await lies(mitModell("mistral-large-4"))).modell).toBe("mistral-large-4");
    expect(ausgabe).toHaveLength(2);
    expect(ausgabe[1]).toBe(ausgabe[0].replace(MISTRAL_MODEL, "mistral-large-4"));
  });
});
