/**
 * verarbeiter-wege.test.js — was der Verarbeiter an jedem Ausgang tut, und in
 * welcher Reihenfolge (22.12.2026, vor dem Zerlegen von `handleProcessJob`
 * geschrieben).
 *
 * Datenbank, Speicher, Zaehler, Protokoll und Antwort stehen in EINEM Ablauf.
 * Der Analyseweg selbst ist eine Attrappe (analyseweg-wege.test.js).
 */
jest.mock("../config", () => ({ isLocalQueueMode: jest.fn(), localQueueConcurrency: jest.fn() }));
jest.mock("../job-helfer", () => ({ loggeMinorSafety: jest.fn() }));
jest.mock("../job-pipelines", () => ({ runPipeline: jest.fn() }));
jest.mock("../counter", () => ({ incrementTotals: jest.fn(), zaehlerNachtragen: jest.fn() }));
jest.mock("../ruecknahme", () => ({ belegtesFreigeben: jest.fn() }));
jest.mock("../jobs", () => ({
  getJob: jest.fn(),
  claimJob: jest.fn(),
  ergebnisSpeichern: jest.fn(),
  ersatzErgebnisSpeichern: jest.fn(),
  isAbandoned: jest.fn(),
  abandonJob: jest.fn(),
  countProcessingJobs: jest.fn(),
}));
jest.mock("../betriebsprofil", () => ({ geltendeWerte: jest.fn() }));
jest.mock("../queue-storage", () => ({ deleteImage: jest.fn() }));
jest.mock("../cloud-tasks", () => ({ redispatchJobLocal: jest.fn() }));
jest.mock("../durchsatz", () => ({ merkeDauer: jest.fn() }));

const { zeileAlsText } = require("./hilfen/als-text");
const config = require("../config");
const jobs = require("../jobs");
const counter = require("../counter");
const { runPipeline } = require("../job-pipelines");
const { handleProcessJob } = require("../handle-process-job");

const START = 1_800_000_000_000;
const ID = "auftrag-1234";
const JOB = { id: ID, status: "queued", createdAt: START - 3000, imagePath: "fach/geheim.jpg", traceId: "spur-99" };

let ablauf;
let welt;
let jetzt;
const tut = (name, vorgabe) =>
  async function (...args) {
    ablauf.push(args.length ? `${name} ${JSON.stringify(args)}` : name);
    const w = name in welt ? welt[name] : vorgabe;
    const wert = typeof w === "function" ? await w(...args) : w;
    if (wert instanceof Error) throw wert;
    return wert;
  };
const fehler = (text, felder = {}) => Object.assign(new Error(text), felder);
const FERTIG = { result: { meta: { mode: "multimodal" } }, success: true, kennzahlen: { kiMs: 9 } };
const GESPERRT = { result: { blockedReason: "blocked.apiError", meta: { mode: "blocked" } }, success: false };

beforeEach(() => {
  ablauf = [];
  welt = {};
  jetzt = START;
  jest.spyOn(Date, "now").mockImplementation(() => jetzt);
  config.isLocalQueueMode.mockImplementation(() => welt.lokal === true);
  config.localQueueConcurrency.mockReturnValue(2);
  jobs.getJob.mockImplementation(tut("lesen", JOB));
  jobs.claimJob.mockImplementation(tut("claim", true));
  jobs.ergebnisSpeichern.mockImplementation(tut("speichern", true));
  jobs.ersatzErgebnisSpeichern.mockImplementation((id, job, grund) => tut("ersatz")(id, job.id, grund));
  jobs.isAbandoned.mockImplementation((job, frist) => {
    ablauf.push(`verlassen? ${job.id} ${frist}`);
    return welt.verlassen === true;
  });
  jobs.abandonJob.mockImplementation(tut("verwerfen", true));
  jobs.countProcessingJobs.mockImplementation(tut("in-arbeit", 0));
  require("../betriebsprofil").geltendeWerte.mockImplementation(tut("satz", { werte: { livenessGnadenfristMs: 77 } }));
  require("../queue-storage").deleteImage.mockImplementation(tut("foto-weg", true));
  require("../ruecknahme").belegtesFreigeben.mockImplementation((job) => tut("freigeben")(job.id));
  require("../cloud-tasks").redispatchJobLocal.mockImplementation((id) => ablauf.push(`vertagen ${id}`));
  require("../durchsatz").merkeDauer.mockImplementation(tut("dauer"));
  counter.incrementTotals.mockImplementation(tut("zaehlen"));
  counter.zaehlerNachtragen.mockImplementation(tut("nachtragen"));
  runPipeline.mockImplementation((job) =>
    tut("analyse", () => {
      jetzt += 4500;
      return FERTIG;
    })(job.id)
  );
  for (const art of ["log", "warn", "error"])
    jest.spyOn(console, art).mockImplementation((...a) => ablauf.push(`${art}: ${zeileAlsText(...a)}`));
});
afterEach(() => jest.restoreAllMocks());

async function rufe(anfrage = {}) {
  const res = {
    code: 200,
    status(code) {
      res.code = code;
      return res;
    },
    json: (rumpf) => ablauf.push(`antwort ${res.code} ${JSON.stringify(rumpf)}`),
  };
  await handleProcessJob({ method: "POST", body: { jobId: ID }, ...anfrage }, res);
  return ablauf;
}
const zeile = (status, mehr = {}) => `log: ${JSON.stringify({ step: "process-job", jobId: ID, status, ...mehr })}`;
const VORLAUF = [`lesen ["${ID}"]`, "satz", `verlassen? ${ID} 77`];
const BIS_ANALYSE = [...VORLAUF, `claim ["${ID}"]`, `analyse ["${ID}"]`];
const FOTO_WEG = 'foto-weg ["fach/geheim.jpg"]';
const OK = 'antwort 200 {"ok":true}';
const schluss = (felder) => `log: ${JSON.stringify({ step: "process-job", ...felder })}`;

describe("vor dem Claim", () => {
  test("kein POST: 405, sonst nichts", async () => {
    expect(await rufe({ method: "GET" })).toEqual(['antwort 405 {"error":"Method not allowed"}']);
  });
  test.each([[undefined], [{}], [{ jobId: "" }], [{ jobId: 7 }]])(
    "Rumpf %j: bestaetigt, nichts gelesen",
    async (body) => {
      expect(await rufe({ body })).toEqual([
        'log: {"step":"process-job","status":"missing-jobId"}',
        'antwort 200 {"ok":false,"reason":"missing_jobId"}',
      ]);
    }
  );
  test("Auftrag gibt es nicht", async () => {
    welt.lesen = null;
    expect(await rufe()).toEqual([
      `lesen ["${ID}"]`,
      zeile("job-not-found"),
      'antwort 200 {"ok":false,"reason":"job_not_found"}',
    ]);
  });
  test("ohne Einstellungssatz: 503 mit Fehlerzeile, der Auftrag bleibt unberuehrt", async () => {
    welt.satz = { werte: null, grund: "kein Dokument" };
    expect(await rufe()).toEqual([
      `lesen ["${ID}"]`,
      "satz",
      zeile("kein-einstellungssatz", { grund: "kein Dokument" }).replace("log", "error"),
      'antwort 503 {"ok":false,"reason":"config_missing"}',
    ]);
  });
  test("Lesen oder Claim scheitert: der Fehler geht an Cloud Tasks, keine Antwort, kein Loeschen", async () => {
    welt.lesen = fehler("weg");
    await expect(rufe()).rejects.toThrow("weg");
    delete welt.lesen;
    welt.claim = fehler("claim weg");
    await expect(rufe()).rejects.toThrow("claim weg");
    expect(ablauf.join()).not.toMatch(/antwort|foto-weg/);
  });

  describe("Verdacht auf einen abgestuerzten Vorgaenger", () => {
    const verdacht = (retryCount) =>
      `warn: ${JSON.stringify({
        severity: "WARNING",
        step: "process-job",
        jobId: ID,
        error: "worker-abgestuerzt-verdacht",
        retryCount,
        hinweis:
          "Task-Wiederholung traf einen noch verarbeitenden Job - der vorige Worker ist vermutlich abgestuerzt. Der Nutzer wartet sonst bis zur Stale-Grenze auf failed.",
      })}`;
    const wiederholung = (n) => ({ headers: { "x-cloudtasks-taskretrycount": n } });
    test("Wiederholung trifft einen Auftrag in Arbeit: Warnung vor allem anderen, dann der normale Weg", async () => {
      welt.lesen = { ...JOB, status: "processing" };
      welt.claim = false;
      expect(await rufe(wiederholung("1"))).toEqual([
        VORLAUF[0],
        verdacht(1),
        ...VORLAUF.slice(1),
        `claim ["${ID}"]`,
        zeile("already-claimed", { jobStatus: "processing" }),
        'antwort 200 {"ok":false,"reason":"already_claimed"}',
      ]);
    });
    test.each([
      ["erster Versuch", "processing", wiederholung("0")],
      ["ohne Kopfzeile", "processing", { headers: {} }],
      ["ohne Kopfzeilen", "processing", {}],
      ["Auftrag wartet noch", "queued", wiederholung("3")],
    ])("%s: keine Warnung", async (_n, status, anfrage) => {
      welt.lesen = { ...JOB, status };
      await rufe(anfrage);
      expect(ablauf.join()).not.toContain("verdacht");
    });
  });

  test("verlassen: verwerfen, freigeben, melden — keine Analyse", async () => {
    welt.verlassen = true;
    expect(await rufe()).toEqual([
      ...VORLAUF,
      `verwerfen ["${ID}"]`,
      `freigeben ["${ID}"]`,
      zeile("abandoned"),
      'antwort 200 {"ok":false,"reason":"abandoned"}',
    ]);
  });
  test("verlassen, aber ein anderer war schneller: nichts freigeben", async () => {
    welt.verlassen = true;
    welt.verwerfen = false;
    expect(await rufe()).toEqual([
      ...VORLAUF,
      `verwerfen ["${ID}"]`,
      zeile("abandon-raced"),
      'antwort 200 {"ok":false,"reason":"abandoned"}',
    ]);
  });
  test("lokal, alle Plaetze belegt: vertagt", async () => {
    Object.assign(welt, { lokal: true, "in-arbeit": 2 });
    expect(await rufe()).toEqual([
      ...VORLAUF,
      "in-arbeit",
      `vertagen ${ID}`,
      zeile("deferred", { processing: 2 }),
      'antwort 200 {"ok":false,"reason":"deferred"}',
    ]);
  });
  test("lokal, ein Platz frei oder der Auftrag wartet nicht mehr: weiter zum Claim", async () => {
    Object.assign(welt, { lokal: true, "in-arbeit": 1, claim: false });
    await rufe();
    expect(ablauf.slice(3, 5)).toEqual(["in-arbeit", `claim ["${ID}"]`]);
    ablauf = [];
    welt.lesen = { ...JOB, status: "processing" };
    await rufe();
    expect(ablauf).not.toContain("in-arbeit");
  });
  test.each([
    ["queued", false],
    ["processing", false],
    ["done", true],
    ["failed", true],
    ["abandoned", true],
  ])("schon vergeben, Stand %s: Foto geloescht: %s", async (status, geloescht) => {
    welt.lesen = { ...JOB, status };
    welt.claim = false;
    expect(await rufe()).toEqual([
      ...VORLAUF,
      `claim ["${ID}"]`,
      ...(geloescht ? [FOTO_WEG] : []),
      zeile("already-claimed", { jobStatus: status }),
      'antwort 200 {"ok":false,"reason":"already_claimed"}',
    ]);
  });
});

describe("nach dem Claim", () => {
  const GEZAEHLT = [`speichern ["${ID}",${JSON.stringify(FERTIG.result)},{"kiMs":9}]`, "zaehlen"];
  const DONE = schluss({ status: "done", mode: "multimodal", queueWaitMs: 3000, totalMs: 4500 });

  test("Erfolg: speichern, zaehlen, melden, Dauer merken, Foto loeschen, antworten", async () => {
    expect(await rufe()).toEqual([...BIS_ANALYSE, ...GEZAEHLT, DONE, "dauer [4.5]", FOTO_WEG, OK]);
  });
  test("ohne Anlagezeit ist die Wartezeit unbekannt", async () => {
    welt.lesen = { ...JOB, createdAt: undefined };
    expect(await rufe()).toContain(DONE.replace("3000", "null"));
  });
  test.each([
    ["blocked.apiError", GESPERRT],
    [null, { ...GESPERRT, result: { meta: { mode: "blocked" } } }],
  ])("gesperrt (%s): Grund im Protokoll, weder gezaehlt noch Dauer gemerkt", async (blockedReason, analyse) => {
    welt.analyse = analyse;
    expect(await rufe()).toEqual([
      ...BIS_ANALYSE,
      `speichern ["${ID}",${JSON.stringify(analyse.result)},null]`,
      schluss({ status: "blocked", blockedReason, mode: "blocked", queueWaitMs: 3000, totalMs: 0 }),
      FOTO_WEG,
      OK,
    ]);
  });
  test("war der Auftrag schon beendet: Warnung ohne Kennung, eine Antwort, Foto trotzdem weg", async () => {
    welt.speichern = false;
    expect(await rufe()).toEqual([
      ...BIS_ANALYSE,
      GEZAEHLT[0],
      `warn: ${JSON.stringify({
        severity: "WARNING",
        step: "process-job",
        error: "ergebnis-verworfen-job-bereits-terminal",
        hinweis:
          "completeJob gab false - der Job war nicht mehr processing (Reaper/markFailedIfStale war schneller). Ergebnis wird NICHT gezaehlt.",
      })}`,
      'antwort 200 {"ok":false,"reason":"already_terminal"}',
      FOTO_WEG,
    ]);
  });
  test("scheitert das Zaehlen: eine Zeile ohne Kennung, der Rest laeuft weiter", async () => {
    welt.zaehlen = fehler(`weg: projects/p/databases/d/jobs/${ID}, ${ID} spur-99 fach/geheim.jpg`);
    expect(await rufe()).toEqual([
      ...BIS_ANALYSE,
      ...GEZAEHLT,
      'log: {"warning":"incrementTotals-error","error":"weg: ‹pfad›, ‹kennung› ‹kennung› ‹kennung›"}',
      DONE,
      "dauer [4.5]",
      FOTO_WEG,
      OK,
    ]);
  });

  describe("die Analyse oder das Speichern wirft", () => {
    const FEHLER = (error, totalMs) => schluss({ status: "error", error, totalMs });
    test("Analyse: Ersatz-Ergebnis ohne Meldegrund, Foto weg, Antwort 200", async () => {
      welt.analyse = fehler(`Foto fach/geheim.jpg von ${ID} weg`, { code: "irgendwas" });
      expect(await rufe()).toEqual([
        ...BIS_ANALYSE,
        FEHLER("Foto ‹kennung› von ‹kennung› weg", 0),
        `ersatz ["${ID}","${ID}",null]`,
        FOTO_WEG,
        OK,
      ]);
    });
    test("Speichern: der Meldegrund nennt das Speichern", async () => {
      welt.speichern = fehler("", { code: "ergebnis_speichern" });
      expect(await rufe()).toEqual([
        ...BIS_ANALYSE,
        GEZAEHLT[0],
        FEHLER("", 4500),
        `ersatz ["${ID}","${ID}","ergebnis_speichern"]`,
        FOTO_WEG,
        OK,
      ]);
    });
    test("auch das Ersatz-Ergebnis scheitert: eine Zeile, Foto weg, Antwort 200", async () => {
      welt.analyse = fehler("a");
      welt.ersatz = fehler(`jobs/${ID} weg`);
      expect((await rufe()).slice(-3)).toEqual([
        'log: {"warning":"completeJob-error","error":"jobs/‹kennung› weg"}',
        FOTO_WEG,
        OK,
      ]);
    });
    test("ein Auftrag ohne Zufallsnummer und Foto: nichts wird ersetzt, was leer ist", async () => {
      welt.lesen = { ...JOB, traceId: "", imagePath: null };
      welt.analyse = fehler("kaputt");
      expect(await rufe()).toContain(FEHLER("kaputt", 0));
    });
  });

  describe("bestellter Nachtrag des Stundenzaehlers", () => {
    beforeEach(() => {
      welt.lesen = { ...JOB, zaehlerNachtrag: true, zaehlerStempel: 5.5 };
    });
    test("beginnt vor der Analyse, abgewartet nach dem Loeschen und vor der Antwort", async () => {
      let fertig;
      counter.zaehlerNachtragen.mockImplementation((stempel) => {
        ablauf.push(`nachtragen ${stempel}`);
        return new Promise((r) => (fertig = r));
      });
      const lauf = rufe();
      for (let i = 0; i < 50; i++) await Promise.resolve();
      expect(ablauf.slice(4, 6)).toEqual(["nachtragen 5.5", `analyse ["${ID}"]`]);
      expect(ablauf.at(-1)).toBe(FOTO_WEG);
      fertig();
      expect((await lauf).at(-1)).toBe(OK);
    });
    test("auch wenn die Analyse scheitert", async () => {
      welt.analyse = fehler("a");
      expect(await rufe()).toContain("nachtragen [5.5]");
    });
    test("nur bei genau `true`", async () => {
      welt.lesen = { ...JOB, zaehlerNachtrag: 1, zaehlerStempel: 5.5 };
      expect((await rufe()).join()).not.toContain("nachtragen");
    });
  });
});
