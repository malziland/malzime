/**
 * statusabfrage-wege.test.js — was die Statusabfrage an jedem Ausgang tut, und
 * in welcher Reihenfolge (22.12.2026, vor dem Zerlegen von `beantworte`
 * geschrieben).
 *
 * Datenbankzugriffe, Protokollzeilen und Antwort stehen in EINEM Ablauf und
 * werden als Ganzes verglichen, die Antwort als Text samt Reihenfolge der
 * Felder. So faellt auch ein Feld auf, das ohne Abhol-Ticket dazukaeme.
 */
jest.mock("../betriebsprofil", () => ({ geltendeWerte: jest.fn() }));
jest.mock("../jobs", () => ({
  getJob: jest.fn(),
  getQueuePosition: jest.fn(),
  markFailedIfStale: jest.fn(),
  touchJob: jest.fn(),
  markDelivered: jest.fn(),
  abandonJob: jest.fn(),
}));
jest.mock("../durchsatz", () => ({ dauerJeAnalyse: jest.fn() }));
jest.mock("../feature-flags", () => ({ getFeatureFlags: jest.fn() }));
/* Die Rechnung selbst prueft durchsatz-zwei-bremsen.test.js. */
jest.mock("../warteschlangen-rechnung", () => ({
  wartezeitSekunden: (werte, position, sekunden) => position * sekunden,
}));
jest.mock("../ruecknahme", () => ({ belegtesFreigeben: jest.fn() }));

const { SATZ } = require("../test-satz");
const { sha256Hex } = require("../auth");
const { modellEinstellungen } = require("../config");
const { zeileAlsText } = require("./hilfen/als-text");
const betriebsprofil = require("../betriebsprofil");
const jobs = require("../jobs");
const durchsatz = require("../durchsatz");
const flags = require("../feature-flags");
const ruecknahme = require("../ruecknahme");
const { handleJobStatus } = require("../handle-job-status");

const ID = "Aa1Bb2Cc3Dd4Ee5Ff6Gg";
const TICKET = "richtiges-ticket";
const JETZT = 1_800_000_000_000;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/;
const LARGE_4 = "mistral-large-4";

let ablauf;
let welt;
const tut = (name, vorgabe) =>
  async function (...args) {
    ablauf.push(args.length ? `${name} ${JSON.stringify(args)}` : name);
    const w = name in welt ? welt[name] : vorgabe;
    const wert = typeof w === "function" ? await w(...args) : w;
    if (wert instanceof Error) throw wert;
    return wert;
  };
const fehler = (text, felder = {}) => Object.assign(new Error(text), felder);

beforeEach(() => {
  ablauf = [];
  welt = {};
  jest.spyOn(Date, "now").mockReturnValue(JETZT);
  betriebsprofil.geltendeWerte.mockImplementation(tut("satz", { werte: SATZ }));
  jobs.getJob.mockImplementation(tut("lesen"));
  jobs.getQueuePosition.mockImplementation((job) => tut("position", 3)(job.id));
  jobs.markFailedIfStale.mockImplementation((job) => tut("haengt?", job)(job.id));
  jobs.touchJob.mockImplementation(tut("herzschlag"));
  jobs.markDelivered.mockImplementation(tut("abgeholt"));
  jobs.abandonJob.mockImplementation(tut("verwerfen", true));
  durchsatz.dauerJeAnalyse.mockImplementation(tut("dauer", { sekunden: 60, gemessen: false, frisch: false }));
  flags.getFeatureFlags.mockImplementation(tut("schalter", { useGemesseneDauer: true }));
  ruecknahme.belegtesFreigeben.mockImplementation((job) => tut("freigeben", true)(job.id));
  for (const art of ["log", "warn", "error"])
    jest.spyOn(console, art).mockImplementation((...a) => ablauf.push(`${art}: ${zeileAlsText(...a)}`));
});
afterEach(() => jest.restoreAllMocks());

async function frage(job, { method = "GET", query = { jobId: ID, token: TICKET } } = {}) {
  welt.lesen = job && { id: ID, resultToken: TICKET, ...job };
  const res = {
    code: 200,
    status(code) {
      res.code = code;
      return res;
    },
    json: (rumpf) => ablauf.push(`antwort ${res.code} ${JSON.stringify(rumpf)}`),
  };
  await handleJobStatus({ method, query }, res);
  return ablauf;
}
const LESEN = `lesen ["${ID}"]`;
const SCHALTER = ["schalter", "dauer [true]"];
const ohneTicket = { query: { jobId: ID } };
const falsch = { query: { jobId: ID, token: "falsches-ticket" } };

describe("abgewiesen, bevor etwas gelesen wird", () => {
  test.each([
    ["andere Methode, vor der Nummer", { method: "POST", query: {} }, 'antwort 405 {"error":"Method not allowed"}'],
    ["keine Angaben", { query: null }, 'antwort 400 {"error":"Missing jobId"}'],
    ["Nummer als Liste", { query: { jobId: [ID] } }, 'antwort 400 {"error":"Missing jobId"}'],
    ["Nummer im falschen Format", { query: { jobId: "a/b" } }, 'antwort 400 {"error":"Invalid jobId"}'],
    ["Abmelden mit falschem Format", { method: "DELETE", query: { jobId: "a/b" } }, 'antwort 400 {"error":"Invalid jobId"}'], // prettier-ignore
  ])("%s", async (_name, req, ende) => {
    expect(await frage({ status: "done" }, req)).toEqual([ende]);
  });

  test.each(["GET", "DELETE"])("%s, Auftrag unbekannt", async (method) => {
    expect(await frage(null, { method, query: { jobId: ID, token: TICKET } })).toEqual([
      LESEN,
      'antwort 404 {"error":"Job not found"}',
    ]);
  });
});

describe("wartet", () => {
  const WARTET = ['position ["Aa1Bb2Cc3Dd4Ee5Ff6Gg"]', ...SCHALTER, "satz"];
  const ENDE = 'antwort 200 {"status":"queued","position":3,"etaSeconds":180}';

  /* Nach der Antwort darf die Instanz schlafen: Was dann noch laeuft, kommt
     vielleicht nie an. */
  test("der Herzschlag ist geschrieben, bevor es weitergeht", async () => {
    welt.herzschlag = async () => {
      await new Promise((r) => setTimeout(r, 1));
      ablauf.push("herzschlag geschrieben");
    };
    expect(await frage({ status: "queued" })).toEqual([
      LESEN,
      `herzschlag ["${ID}"]`,
      "herzschlag geschrieben",
      ...WARTET,
      ENDE,
    ]);
  });

  test.each([
    ["nie gesehen", undefined, true],
    ["vor genau 30 Sekunden", JETZT - 30_000, true],
    ["vor knapp 30 Sekunden", JETZT - 29_999, false],
  ])("%s: Herzschlag vor der Position nur, wenn der letzte alt genug ist", async (_name, lastSeenAt, schlaegt) => {
    expect(await frage({ status: "queued", lastSeenAt }, ohneTicket)).toEqual([
      LESEN,
      ...(schlaegt ? [`herzschlag ["${ID}"]`] : []),
      ...WARTET,
      ENDE,
    ]);
  });

  test.each([
    ["gemessen, aber veraltet: keine Zeit, der Satz wird nicht gelesen", { sekunden: 60, gemessen: true, frisch: false }, []], // prettier-ignore
    ["keine Dauer bekannt", { sekunden: null, gemessen: false, frisch: false }, ["satz"]],
  ])("%s", async (_name, dauer, dazu) => {
    welt.dauer = dauer;
    expect(await frage({ status: "queued", lastSeenAt: JETZT })).toEqual([
      LESEN,
      `position ["${ID}"]`,
      ...SCHALTER,
      ...dazu,
      'antwort 200 {"status":"queued","position":3,"etaSeconds":null}',
    ]);
  });

  test("Schalter nicht lesbar: gerechnet wird ohne Messung", async () => {
    welt.schalter = fehler("weg");
    expect(await frage({ status: "queued", lastSeenAt: JETZT })).toEqual([
      LESEN,
      `position ["${ID}"]`,
      "schalter",
      "dauer [false]",
      "satz",
      ENDE,
    ]);
  });
});

describe("laeuft", () => {
  const LAEUFT = [LESEN, `haengt? ["${ID}"]`, ...SCHALTER];
  const NUR_STAND = 'antwort 200 {"status":"processing","position":0,"etaSeconds":60}';
  const voll = {
    status: "processing",
    liveText: "Text",
    liveTextStand: 5,
    liveTextVersuch: 2,
    liveTextBeast: "Beast",
    liveKartenStandard: [1],
    liveKartenBeast: [2],
  };

  test("mit Ticket: alle Vorgriffe in fester Reihenfolge der Felder", async () => {
    const anlauf = modellEinstellungen("mistral-large-2512").tippAnlaufMs;
    expect(await frage(voll)).toEqual([
      ...LAEUFT,
      "satz",
      `antwort 200 {"status":"processing","position":0,"etaSeconds":60,"liveText":"Text","liveTextStand":5,"tippAnlaufMs":${anlauf},"liveTextVersuch":2,"liveTextBeast":"Beast","liveKartenStandard":[1],"liveKartenBeast":[2]}`,
    ]);
  });

  test("Felder der falschen Art fehlen; der Stand wird null", async () => {
    const folge = await frage({
      ...voll,
      liveTextStand: "5",
      liveTextVersuch: "2",
      liveTextBeast: null,
      liveKartenStandard: "x",
      liveKartenBeast: undefined,
    });
    expect(JSON.parse(folge.at(-1).slice("antwort 200 ".length))).toEqual({
      status: "processing",
      position: 0,
      etaSeconds: 60,
      liveText: "Text",
      liveTextStand: null,
      tippAnlaufMs: expect.any(Number),
    });
  });

  test("der Anlauf folgt dem gewaehlten Modell", async () => {
    welt.satz = { werte: SATZ, modell: LARGE_4 };
    const anlauf = modellEinstellungen(LARGE_4).tippAnlaufMs;
    expect(anlauf).not.toBe(modellEinstellungen("mistral-large-2512").tippAnlaufMs);
    expect((await frage(voll)).at(-1)).toContain(`"tippAnlaufMs":${anlauf},`);
  });

  test.each([
    ["ohne Ticket", voll, ohneTicket],
    ["mit falschem Ticket", voll, falsch],
    ["Auftrag ohne Ticket", { ...voll, resultToken: "" }, { query: { jobId: ID, token: "" } }],
    ["noch kein Text", { ...voll, liveText: undefined }, undefined],
  ])("%s: nur der Stand, das Modell wird nicht gelesen", async (_name, job, req) => {
    expect(await frage(job, req)).toEqual([...LAEUFT, NUR_STAND]);
  });

  test("gemessen, aber veraltet: keine Restzeit", async () => {
    welt.dauer = { sekunden: 60, gemessen: true, frisch: false };
    expect((await frage({ status: "processing" })).at(-1)).toBe(
      'antwort 200 {"status":"processing","position":0,"etaSeconds":null}'
    );
  });

  test("haengt zu lange: gescheitert, ohne Dauer zu lesen", async () => {
    welt["haengt?"] = { id: ID, status: "failed", errorReason: "timeout" };
    expect(await frage({ status: "processing" })).toEqual([
      LESEN,
      `haengt? ["${ID}"]`,
      'antwort 200 {"status":"failed","errorReason":"timeout"}',
    ]);
  });

  test("ist er inzwischen fertig, kommt das Ergebnis im selben Aufruf", async () => {
    welt["haengt?"] = { id: ID, status: "done", resultToken: TICKET, result: { a: 1 }, deliveredAt: 5 };
    expect((await frage({ status: "processing" })).at(-1)).toBe('antwort 200 {"status":"done","result":{"a":1}}');
  });
});

describe("fertig", () => {
  const fertig = { status: "done", result: { a: 1 }, finishedAt: JETZT - 700, createdAt: JETZT - 9000 };
  const ABGEHOLT = 'log: {"step":"job-delivered","deliveryGapMs":700,"totalMs":9000}';
  const glatt = (folge) => folge.map((z) => z.replace(UUID, "RC").replace(/[0-9a-f]{64}/, "HASH"));

  test("erstes Abholen: Vermerk samt Pruefsumme des neuen Tickets, Messzeile, dann die Antwort", async () => {
    const folge = await frage({ ...fertig, liveTextVersuch: 2 });
    const { rcTicket } = JSON.parse(folge.at(-1).slice("antwort 200 ".length));
    expect(folge[1]).toBe(`abgeholt ["${ID}","${sha256Hex(rcTicket)}"]`);
    expect(glatt(folge)).toEqual([
      LESEN,
      `abgeholt ["${ID}","HASH"]`,
      ABGEHOLT,
      'antwort 200 {"status":"done","result":{"a":1},"liveTextVersuch":2,"rcTicket":"RC"}',
    ]);
  });

  test("Vermerk scheitert: Warnung mit Code und Art, das Ergebnis kommt trotzdem", async () => {
    welt.abgeholt = fehler(`jobs/${ID}`, { code: 14 });
    expect(glatt(await frage(fertig))).toEqual([
      LESEN,
      `abgeholt ["${ID}","HASH"]`,
      'warn: {"severity":"WARNING","warning":"markDelivered-error","code":14,"art":"Error"}',
      ABGEHOLT,
      'antwort 200 {"status":"done","result":{"a":1},"rcTicket":"RC"}',
    ]);
  });

  test("ohne Zeitangaben und ohne Ergebnis: null statt einer falschen Zahl", async () => {
    const folge = await frage({ status: "done", finishedAt: "x", liveTextVersuch: 1.5 });
    expect(glatt(folge).slice(-2)).toEqual([
      'log: {"step":"job-delivered","deliveryGapMs":null,"totalMs":null}',
      'antwort 200 {"status":"done","result":null,"rcTicket":"RC"}',
    ]);
  });

  test("schon abgeholt: nichts geschrieben, keine Zeile, kein neues Ticket", async () => {
    expect(await frage({ ...fertig, deliveredAt: 5 })).toEqual([
      LESEN,
      'antwort 200 {"status":"done","result":{"a":1}}',
    ]);
  });

  test.each([
    ["ohne Ticket", fertig, ohneTicket],
    ["mit falschem Ticket", { ...fertig, liveTextVersuch: 2 }, falsch],
    ["Ticket als Liste", fertig, { query: { jobId: ID, token: [TICKET] } }],
    ["Auftrag ohne Ticket", { ...fertig, resultToken: undefined }, { query: { jobId: ID } }],
  ])("%s: kein Ergebnis, kein Vermerk, keine Zeile", async (_name, job, req) => {
    expect(await frage(job, req)).toEqual([LESEN, 'antwort 200 {"status":"done","result":null,"tokenRequired":true}']);
  });
});

test.each([
  ["verlassen", { status: "abandoned" }, '{"status":"abandoned"}'],
  ["gescheitert", { status: "failed", errorReason: "timeout" }, '{"status":"failed","errorReason":"timeout"}'],
  ["gescheitert ohne Grund", { status: "failed" }, '{"status":"failed","errorReason":"unknown"}'],
  ["unbekannter Stand", { status: "???" }, '{"status":"failed","errorReason":"unknown"}'],
])("%s: nur die Antwort", async (_name, job, rumpf) => {
  expect(await frage(job)).toEqual([LESEN, `antwort 200 ${rumpf}`]);
});

describe("abmelden", () => {
  const weg = (query = { jobId: ID, token: TICKET }) => ({ method: "DELETE", query });

  test("wartet, mit Ticket: verwerfen, freigeben, antworten; kein Herzschlag", async () => {
    expect(await frage({ status: "queued" }, weg())).toEqual([
      LESEN,
      `verwerfen ["${ID}"]`,
      `freigeben ["${ID}"]`,
      'antwort 200 {"verworfen":true}',
    ]);
  });

  test("ohne Ticket: 403, nichts angefasst", async () => {
    expect(await frage({ status: "queued" }, weg({ jobId: ID }))).toEqual([LESEN, 'antwort 403 {"error":"Forbidden"}']);
  });

  test("laeuft schon: unberuehrt, auch nicht auf Haengen geprueft", async () => {
    expect(await frage({ status: "processing" }, weg())).toEqual([LESEN, 'antwort 200 {"verworfen":false}']);
  });
});

describe("Einstellungssatz fehlt mitten in der Abfrage", () => {
  test("503 und eine Warnung ohne Auftragsnummer", async () => {
    welt.position = fehler("kein Satz", { code: "config_missing" });
    expect(await frage({ status: "queued", lastSeenAt: JETZT })).toEqual([
      LESEN,
      `position ["${ID}"]`,
      'log: {"severity":"WARNING","warning":"job-status-ohne-einstellungssatz"}',
      'antwort 503 {"error":"config_missing"}',
    ]);
  });

  test("jeder andere Fehler geht durch, ohne Antwort", async () => {
    welt.position = fehler("weg");
    await expect(frage({ status: "queued", lastSeenAt: JETZT })).rejects.toThrow("weg");
    expect(ablauf).toEqual([LESEN, `position ["${ID}"]`]);
  });
});
