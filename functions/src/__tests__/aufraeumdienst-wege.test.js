/**
 * aufraeumdienst-wege.test.js — was ein Lauf des Aufraeumdienstes an jedem
 * Ausgang tut, und in welcher Reihenfolge (22.12.2026, vor dem Zerlegen von
 * `reapJobs` geschrieben).
 *
 * Abfragen, Wachen, Loeschungen und Protokollzeilen stehen in EINEM Ablauf.
 */
jest.mock("../jobs", () => ({
  findAbandonedJobs: jest.fn(),
  findUeberfaelligeJobs: jest.fn(),
  findStaleProcessingJobs: jest.fn(),
  findExpiredJobs: jest.fn(),
  findZugestellteJobs: jest.fn(),
  abandonJob: jest.fn(),
  failJob: jest.fn(),
  deleteJob: jest.fn(),
  nachmeldenBeimLoeschen: jest.fn(),
}));
jest.mock("../erinnerungs-waechter", () => ({ pruefeErinnerungsLebenszeichen: jest.fn() }));
jest.mock("../betriebsprofil", () => ({ letzterLeseversuchGescheitert: jest.fn() }));
jest.mock("../queue-storage", () => ({ deleteImage: jest.fn() }));
jest.mock("../ruecknahme", () => ({ belegtesFreigeben: jest.fn() }));
jest.mock("../statistik", () => ({ zaehleVorDemLoeschen: jest.fn() }));
jest.mock("../wartezeit-wache", () => ({ pruefeWartezeit: jest.fn() }));
jest.mock("../werbe-wache", () => ({ pruefeWerbung: jest.fn() }));
jest.mock("../guthaben-wache", () => ({ pruefeGuthaben: jest.fn() }));

const { zeileAlsText } = require("./hilfen/als-text");

let reapJobs;
let ablauf;
let welt;
let zaehlLaeufe;
/* Vorgabe je Schritt; `welt[name]` ersetzt sie: ein Wert, ein Fehler oder eine
   Funktion der Argumente. */
const tut = (name, vorgabe) =>
  async function (...args) {
    ablauf.push(args.length ? `${name} ${JSON.stringify(args)}` : name);
    const w = name in welt ? welt[name] : vorgabe;
    const wert = typeof w === "function" ? await w(...args) : w;
    if (wert instanceof Error) throw wert;
    return wert;
  };
const fehler = (text, felder = {}) => Object.assign(new Error(text), felder);
const auftrag = (id) => ({ id, imagePath: `fach/${id}.jpg` });

beforeEach(() => {
  jest.resetModules(); /* die Zaehlung der Laeufe ohne Betriebswerte lebt im Modul */
  ablauf = [];
  welt = {};
  zaehlLaeufe = [];
  const jobs = require("../jobs");
  jobs.findAbandonedJobs.mockImplementation(tut("suche-verlassen", []));
  jobs.findStaleProcessingJobs.mockImplementation(tut("suche-haengend", []));
  jobs.findUeberfaelligeJobs.mockImplementation(tut("suche-ueberfaellig", []));
  jobs.findZugestellteJobs.mockImplementation(tut("suche-zugestellt", []));
  jobs.findExpiredJobs.mockImplementation(tut("suche-abgelaufen", []));
  jobs.abandonJob.mockImplementation(tut("verwerfen", true));
  jobs.failJob.mockImplementation(tut("scheitern", true));
  jobs.deleteJob.mockImplementation(tut("dokument-weg"));
  jobs.nachmeldenBeimLoeschen.mockImplementation((job) => {
    ablauf.push(`nachmelden ${job.id}`);
    if (welt.nachmelden) throw welt.nachmelden;
  });
  require("../queue-storage").deleteImage.mockImplementation(tut("foto-weg", true));
  require("../ruecknahme").belegtesFreigeben.mockImplementation((job) => tut("freigeben", true)(job.id));
  require("../statistik").zaehleVorDemLoeschen.mockImplementation((liste, lauf) => {
    zaehlLaeufe.push(lauf);
    return tut("zaehlen")(liste.map((j) => j.id));
  });
  require("../wartezeit-wache").pruefeWartezeit.mockImplementation(tut("wartezeit-wache"));
  require("../werbe-wache").pruefeWerbung.mockImplementation(tut("werbe-wache"));
  require("../guthaben-wache").pruefeGuthaben.mockImplementation(tut("guthaben-wache"));
  require("../erinnerungs-waechter").pruefeErinnerungsLebenszeichen.mockImplementation(tut("waechter"));
  require("../betriebsprofil").letzterLeseversuchGescheitert.mockImplementation(() => welt.satzUnlesbar === true);
  for (const art of ["log", "warn", "error"])
    jest.spyOn(console, art).mockImplementation((...a) => ablauf.push(`${art}: ${zeileAlsText(...a)}`));
  ({ reapJobs } = require("../handle-reap"));
});
afterEach(() => jest.restoreAllMocks());

const NICHTS = { abandoned: 0, staleProcessing: 0, expired: 0, ueberfaellig: 0, zugestellt: 0 };
const schluss = (zahlen = {}) => `log: ${JSON.stringify({ step: "reap", ...NICHTS, ...zahlen })}`;
const MELDER = 'wartezeit-wache [{"melder":null}]';
const NACH_DEM_LOESCHEN = ["waechter [5]", MELDER, 'guthaben-wache [{"melder":null}]'];
const WERBUNG = 'werbe-wache [{"melder":null}]';
/* Ein ganzer Lauf: was nach den fuenf Abfragen jeweils geschieht. */
const lauf = ({
  verlassen = [],
  haengend = [],
  ueberfaellig = [],
  zugestellt = [[]],
  abgelaufen = [[]],
  danach = [],
  zahlen,
}) => [
  "suche-verlassen",
  ...verlassen,
  "suche-haengend",
  ...haengend,
  "suche-ueberfaellig",
  ...ueberfaellig,
  WERBUNG,
  "suche-zugestellt",
  `zaehlen ${JSON.stringify([zugestellt[0]])}`,
  ...zugestellt.slice(1),
  "suche-abgelaufen",
  `zaehlen ${JSON.stringify([abgelaufen[0]])}`,
  ...abgelaufen.slice(1),
  ...NACH_DEM_LOESCHEN,
  ...danach,
  schluss(zahlen),
];
const warnzeile = (warning, code = null, art = "Error") =>
  `log: ${JSON.stringify({ step: "reap", warning, code, art })}`;

test("leerer Lauf: Reihenfolge der Abfragen, Wachen und der Schlusszeile", async () => {
  expect(await reapJobs()).toEqual(NICHTS);
  expect(ablauf).toEqual(lauf({}));
});

test("voller Lauf: jede Sorte mit ihren Schritten, gezaehlt vor dem Loeschen", async () => {
  Object.assign(welt, {
    "suche-verlassen": [auftrag("a")],
    "suche-haengend": [auftrag("b")],
    "suche-ueberfaellig": [auftrag("c")],
    "suche-zugestellt": [auftrag("d"), { id: "ohne-foto" }],
    "suche-abgelaufen": [auftrag("e"), { id: "auch-ohne" }],
  });
  const zahlen = { abandoned: 1, staleProcessing: 1, ueberfaellig: 1, zugestellt: 2, expired: 2 };
  expect(await reapJobs()).toEqual(zahlen);
  expect(ablauf).toEqual(
    lauf({
      verlassen: ['verwerfen ["a"]', 'freigeben ["a"]'],
      haengend: ['scheitern ["b","processing_timeout"]', 'foto-weg ["fach/b.jpg"]'],
      ueberfaellig: ['verwerfen ["c"]', 'freigeben ["c"]'],
      zugestellt: [
        ["d", "ohne-foto"],
        'foto-weg ["fach/d.jpg"]',
        'dokument-weg ["d"]',
        "nachmelden d",
        'dokument-weg ["ohne-foto"]',
        "nachmelden ohne-foto",
      ],
      abgelaufen: [
        ["e", "auch-ohne"],
        'foto-weg ["fach/e.jpg"]',
        'dokument-weg ["e"]',
        "nachmelden e",
        'dokument-weg ["auch-ohne"]',
        "nachmelden auch-ohne",
      ],
      zahlen,
    })
  );
  /* Eine Zeitgrenze fuer beide Loeschzweige. */
  expect(zaehlLaeufe[0]).toEqual({});
  expect(zaehlLaeufe[1]).toBe(zaehlLaeufe[0]);
});

test("die Felder der Schlusszeile und der Antwort stehen in fester Reihenfolge", async () => {
  expect(JSON.stringify(await reapJobs())).toBe(JSON.stringify(NICHTS));
});

test("jede Wache bekommt ihren eigenen Versandweg", async () => {
  await reapJobs({ melder: "M", werbeMelder: "W", guthabenMelder: "G" });
  expect(ablauf.filter((z) => z.includes("-wache"))).toEqual([
    'werbe-wache [{"melder":"W"}]',
    'wartezeit-wache [{"melder":"M"}]',
    'guthaben-wache [{"melder":"G"}]',
  ]);
});

describe("ein Schritt scheitert: der naechste Auftrag und die uebrigen Zweige laufen weiter", () => {
  const scheitertBei = (id, err) => (erstes) => (erstes === id ? err : true);

  test.each([
    ["suche-verlassen", "abandoned", "abandon-failed"],
    ["suche-ueberfaellig", "ueberfaellig", "overdue-failed"],
  ])("%s", async (suche, zahl, warnung) => {
    welt[suche] = [auftrag("x"), auftrag("frei-scheitert"), auftrag("verloren"), auftrag("y")];
    welt.verwerfen = (id) => (id === "x" ? fehler("jobs/x", { code: 5 }) : id !== "verloren");
    welt.freigeben = scheitertBei("frei-scheitert", new TypeError("kaputt"));
    expect(await reapJobs()).toEqual({ ...NICHTS, [zahl]: 1 });
    expect(ablauf).toEqual(
      lauf({
        [suche.slice("suche-".length)]: [
          'verwerfen ["x"]',
          warnzeile(warnung, 5),
          'verwerfen ["frei-scheitert"]',
          'freigeben ["frei-scheitert"]',
          warnzeile(warnung, null, "TypeError"),
          'verwerfen ["verloren"]',
          'verwerfen ["y"]',
          'freigeben ["y"]',
        ],
        zahlen: { [zahl]: 1 },
      })
    );
  });

  test("haengend: gescheitertes Setzen laesst das Foto; ein liegengebliebenes Foto zaehlt trotzdem", async () => {
    welt["suche-haengend"] = [auftrag("x"), auftrag("y")];
    welt.scheitern = scheitertBei("x", fehler("jobs/x", { code: "unavailable" }));
    welt["foto-weg"] = false;
    expect(await reapJobs()).toEqual({ ...NICHTS, staleProcessing: 1 });
    expect(ablauf).toEqual(
      lauf({
        haengend: [
          'scheitern ["x","processing_timeout"]',
          warnzeile("fail-stale-failed", "unavailable"),
          'scheitern ["y","processing_timeout"]',
          'foto-weg ["fach/y.jpg"]',
        ],
        zahlen: { staleProcessing: 1 },
      })
    );
  });

  test("zugestellt: bleibt das Foto, bleibt das Dokument; scheitert das Loeschen, wird nichts nachgemeldet", async () => {
    welt["suche-zugestellt"] = [auftrag("foto-bleibt"), auftrag("x"), auftrag("y")];
    welt["foto-weg"] = (pfad) => pfad !== "fach/foto-bleibt.jpg";
    welt["dokument-weg"] = scheitertBei("x", fehler("jobs/x", { code: 14 }));
    expect(await reapJobs()).toEqual({ ...NICHTS, zugestellt: 1 });
    expect(ablauf).toEqual(
      lauf({
        zugestellt: [
          ["foto-bleibt", "x", "y"],
          'foto-weg ["fach/foto-bleibt.jpg"]',
          'foto-weg ["fach/x.jpg"]',
          'dokument-weg ["x"]',
          warnzeile("delete-delivered-failed", 14),
          'foto-weg ["fach/y.jpg"]',
          'dokument-weg ["y"]',
          "nachmelden y",
        ],
        zahlen: { zugestellt: 1 },
      })
    );
  });

  test("abgelaufen: bleibt das Foto, faellt das Dokument trotzdem, mit Fehlerzeile", async () => {
    welt["suche-abgelaufen"] = [auftrag("foto-bleibt"), auftrag("x")];
    welt["foto-weg"] = (pfad) => pfad !== "fach/foto-bleibt.jpg";
    welt["dokument-weg"] = scheitertBei("x", fehler("jobs/x"));
    expect(await reapJobs()).toEqual({ ...NICHTS, expired: 1 });
    expect(ablauf).toEqual(
      lauf({
        abgelaufen: [
          ["foto-bleibt", "x"],
          'foto-weg ["fach/foto-bleibt.jpg"]',
          `error: ${JSON.stringify({
            severity: "ERROR",
            error: "reap-bild-blieb-liegen",
            hinweis: "Dokument wird trotzdem geraeumt; das Bild faellt auf die Lifecycle-Regel zurueck.",
          })}`,
          'dokument-weg ["foto-bleibt"]',
          "nachmelden foto-bleibt",
          'foto-weg ["fach/x.jpg"]',
          'dokument-weg ["x"]',
          warnzeile("delete-expired-failed"),
        ],
        zahlen: { expired: 1 },
      })
    );
  });

  test.each([
    ["suche-zugestellt", "delete-delivered-failed"],
    ["suche-abgelaufen", "delete-expired-failed"],
  ])("%s: scheitert das Nachmelden, zaehlt der Auftrag nicht als geraeumt", async (suche, warnung) => {
    welt[suche] = [auftrag("x")];
    welt.nachmelden = fehler("weg");
    expect(await reapJobs()).toEqual(NICHTS);
    expect(ablauf).toContain(warnzeile(warnung));
  });

  test("ein Fehler ohne Inhalt: Code und Art sind null", async () => {
    welt["suche-verlassen"] = [auftrag("x")];
    welt.verwerfen = () => Promise.reject(null);
    await reapJobs();
    expect(ablauf).toContain(warnzeile("abandon-failed", null, null));
  });
});

describe("eine Abfrage scheitert", () => {
  const NAMEN = [
    ["suche-verlassen", "abandoned"],
    ["suche-haengend", "stale"],
    ["suche-ueberfaellig", "ueberfaellig"],
    ["suche-zugestellt", "zugestellt"],
    ["suche-abgelaufen", "expired"],
  ];
  test.each(NAMEN)("%s: Fehlerzeile mit dem Namen %s, der Lauf geht bis zum Ende", async (suche, name) => {
    welt[suche] = fehler("Index fehlt");
    expect(await reapJobs()).toEqual(NICHTS);
    const zeile = {
      severity: "ERROR",
      step: "reap",
      error: `reap-query-fehlgeschlagen:${name}`,
      message: "Index fehlt",
    };
    const ohne = ablauf.filter((z) => z !== `error: ${JSON.stringify(zeile)}`);
    expect(ohne).toHaveLength(ablauf.length - 1);
    expect(ablauf[ablauf.indexOf(suche) + 1]).toBe(`error: ${JSON.stringify(zeile)}`);
    expect(ohne).toEqual(lauf({}));
  });
  test.each(NAMEN)("%s ohne Betriebswerte: nur eine Warnung mit dem Namen %s", async (suche, name) => {
    welt[suche] = fehler("Betriebswerte fehlen", { code: "config_missing" });
    await reapJobs();
    expect(ablauf[ablauf.indexOf(suche) + 1]).toBe(
      `warn: ${JSON.stringify({
        severity: "WARNING",
        step: "reap",
        warning: `reap-query-ohne-betriebswerte:${name}`,
        message: "Betriebswerte fehlen",
      })}`
    );
    expect(ablauf.filter((z) => z.startsWith("error"))).toEqual([]);
  });
});

describe("Laeufe ohne Betriebswerte in Folge", () => {
  const LETZTER_STAND =
    'warn: {"severity":"WARNING","step":"reap","warning":"reap-query-ohne-betriebswerte:letzter-stand"}';
  const alarm = (laeufeInFolge) =>
    `error: ${JSON.stringify({
      severity: "ERROR",
      step: "reap",
      error: "betriebswerte-wiederholt-nicht-lesbar",
      laeufeInFolge,
      hinweis:
        "Der Aufraeumer kommt seit mehreren Laeufen nicht an die Betriebswerte (config/betriebsprofil). " +
        "Firestore und das Dokument pruefen (RUNBOOK).",
    })}`;
  const laeufe = async (n) => {
    for (let i = 0; i < n; i++) {
      ablauf = [];
      await reapJobs();
    }
    return ablauf.filter((z) => /^(warn|error)/.test(z));
  };

  test("Alarm ab dem fuenften, jeder weitere Lauf erneut, mit steigender Zahl", async () => {
    welt.satzUnlesbar = true;
    expect(await laeufe(4)).toEqual([LETZTER_STAND]);
    expect(await laeufe(1)).toEqual([LETZTER_STAND, alarm(5)]);
    expect(ablauf).toEqual(lauf({ danach: [LETZTER_STAND, alarm(5)] }));
    expect(await laeufe(1)).toEqual([LETZTER_STAND, alarm(6)]);
  });
  test("ein gesunder Lauf setzt die Zaehlung zurueck", async () => {
    welt.satzUnlesbar = true;
    await laeufe(4);
    welt.satzUnlesbar = false;
    await laeufe(1);
    welt.satzUnlesbar = true;
    expect(await laeufe(4)).toEqual([LETZTER_STAND]);
  });
  test("meldete es schon eine Abfrage, kommt die Zeile zum letzten Stand nicht dazu — gezaehlt wird einmal", async () => {
    welt.satzUnlesbar = true;
    welt["suche-haengend"] = fehler("fehlen", { code: "config_missing" });
    const zeilen = await laeufe(5);
    expect(zeilen).toHaveLength(2);
    expect(zeilen[0]).toContain("reap-query-ohne-betriebswerte:stale");
    expect(zeilen[1]).toBe(alarm(5));
  });
});
