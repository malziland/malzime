/**
 * einlass-wege.test.js — was der Einlass an jedem Ausgang tut, und in welcher
 * Reihenfolge (22.12.2026, vor dem Zerlegen von handleEnqueue geschrieben).
 *
 * Jede Umgebungsfunktion schreibt in EIN gemeinsames Protokoll, ebenso jede
 * Protokollzeile, jede Kopfzeile und die Antwort. Verglichen wird die ganze
 * Folge: Eine vertauschte Pruefung, ein doppelt gezogener Stundenplatz, ein
 * vergessenes Zuruecknehmen oder ein zusaetzliches Feld im Protokoll faellt
 * auf, auch wenn die Antwort stimmt. Echt sind Rumpf-Verarbeitung, Pruefung des
 * Fotos, einreichung.js und ruecknahme.js.
 */
jest.mock("../betriebsprofil", () => ({ geltendeWerte: jest.fn() }));
jest.mock("../counter", () => ({
  getMaintenanceStatus: jest.fn(),
  checkAndIncrement: jest.fn(),
  limitGemeldet: jest.fn(),
  releaseHourlySlot: jest.fn(),
}));
jest.mock("../middleware", () => ({ getClientIp: jest.fn(), checkRateLimit: jest.fn() }));
jest.mock("../jobs", () => ({
  createJob: jest.fn(),
  failJob: jest.fn(),
  abandonJob: jest.fn(),
  getJob: jest.fn(),
  countQueuedJobs: jest.fn(),
  platzBestaetigen: jest.fn(),
  alsEingereihtMarkieren: jest.fn(),
  meldeGescheiterteAnalyse: jest.fn(),
}));
jest.mock("../queue-storage", () => ({ neuerBildPfad: jest.fn(), storeImage: jest.fn(), deleteImage: jest.fn() }));
jest.mock("../cloud-tasks", () => ({ enqueueJob: jest.fn() }));
jest.mock("../notify", () => ({ notifyLimitReached: jest.fn() }));
/* Die Rechnung selbst pruefen durchsatz-zwei-bremsen.test.js und einlassgrenze-profil.test.js. */
jest.mock("../warteschlangen-rechnung", () => ({ einlassgrenzeFuer: async (werte) => (werte ? 140 : 0) }));
jest.mock("../statistik", () => ({ zaehleAbweisung: jest.fn() }));

const { SATZ } = require("../test-satz");
const { MAX_UPLOAD_BYTES } = require("../config");
const { auftragsNummerFuer } = require("../einreichung");
const { zeileAlsText } = require("./hilfen/als-text");
const betriebsprofil = require("../betriebsprofil");
const counter = require("../counter");
const middleware = require("../middleware");
const jobs = require("../jobs");
const storage = require("../queue-storage");
const tasks = require("../cloud-tasks");
const notify = require("../notify");
const statistik = require("../statistik");
const { handleEnqueue } = require("../handle-enqueue");

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
const GIF = Buffer.concat([Buffer.from("GIF8"), Buffer.alloc(20)]);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;
const ZAHL = "e1n2r3e4-i5c6h7u8n9g0"; /* Zufallszahl `einreichung`, kein UUID-Format */
const NUMMER = auftragsNummerFuer(ZAHL);
const GRENZE = 140; /* Einlassgrenze aus der Attrappe oben */
const SECRETS = {
  ntfyUrl: { value: () => "url" },
  ntfyTopic: { value: () => "thema" },
  adminSecret: { value: () => "geheim" },
};

let ablauf;
/* Je Name eine Antwort der Umgebung: Wert, Error (wirft) oder Funktion. */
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
const wartend = (mehr = {}) => ({ id: "auftrag", status: "queued", createdAt: 1, ...mehr });

/* Nacheinander verschiedene Antworten; die letzte bleibt. */
const nacheinander = (...werte) => {
  let i = 0;
  return () => werte[Math.min(i++, werte.length - 1)];
};

beforeEach(() => {
  ablauf = [];
  welt = {};
  counter.getMaintenanceStatus.mockImplementation(tut("wartung?", { enabled: false, message: "" }));
  middleware.getClientIp.mockImplementation(() => {
    ablauf.push("adresse");
    return "1.2.3.4";
  });
  betriebsprofil.geltendeWerte.mockImplementation(tut("satz", { werte: SATZ }));
  middleware.checkRateLimit.mockImplementation((ip, limit, fenster) => {
    ablauf.push(`adresslimit ${ip === "1.2.3.4" && limit === SATZ.adressLimit && fenster === SATZ.adressfensterMs}`);
    return "adresslimit" in welt ? welt.adresslimit : true;
  });
  jobs.countQueuedJobs.mockImplementation(tut("wartende", 0));
  counter.checkAndIncrement.mockImplementation(
    tut("stundenplatz", { allowed: true, justReached: false, count: 1, limit: 500, stempel: 77.5 })
  );
  notify.notifyLimitReached.mockImplementation(tut("push", true));
  counter.limitGemeldet.mockImplementation(tut("push-vermerk"));
  storage.neuerBildPfad.mockImplementation((typ) => {
    ablauf.push(`pfad ${typ}`);
    return "queue-uploads/x.jpg";
  });
  jobs.createJob.mockImplementation(tut("anlegen", "auftrag"));
  storage.storeImage.mockImplementation((bytes, typ, pfad) => tut("speichern")(bytes.length, typ, pfad));
  jobs.getJob.mockImplementation(tut("lesen", () => wartend()));
  jobs.platzBestaetigen.mockImplementation((job, grenze) => tut("platz", true)(job.id, grenze));
  tasks.enqueueJob.mockImplementation(tut("einreihen", "t"));
  jobs.alsEingereihtMarkieren.mockImplementation(tut("vermerk"));
  jobs.failJob.mockImplementation(tut("scheitern", true));
  jobs.abandonJob.mockImplementation(tut("verwerfen", true));
  jobs.meldeGescheiterteAnalyse.mockImplementation((grund) => ablauf.push(`alarm ${grund}`));
  storage.deleteImage.mockImplementation(tut("loeschen", true));
  counter.releaseHourlySlot.mockImplementation(tut("platz-frei"));
  statistik.zaehleAbweisung.mockImplementation(tut("zaehlt"));
  for (const art of ["log", "warn", "error"])
    jest.spyOn(console, art).mockImplementation((...a) => ablauf.push(`${art}: ${zeileAlsText(...a)}`));
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function antwort() {
  const res = {
    code: 200,
    status(code) {
      res.code = code;
      return res;
    },
    json(rumpf) {
      ablauf.push(`antwort ${res.code} ${JSON.stringify(rumpf)}`);
      return res;
    },
    setHeader: (name, wert) => ablauf.push(`kopf ${name}=${wert}`),
  };
  return res;
}

/* `body` als Getter: So steht im Ablauf, WANN der Rumpf angefasst wird. */
function anfrage(rumpf = {}, kopf = {}, mehr = {}) {
  const inhalt = { imageBase64: JPEG.toString("base64"), mimeType: "image/jpeg", lang: "de", ...rumpf };
  return {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://malzi.me", ...kopf },
    get body() {
      if (ablauf.at(-1) !== "rumpf") ablauf.push("rumpf");
      return inhalt;
    },
    ...mehr,
  };
}

function formular(felder, datei = JPEG, typ = "image/jpeg") {
  const G = "grenze123";
  const teile = Object.entries(felder).map(
    ([n, w]) => `--${G}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${w}\r\n`
  );
  const kopf = `--${G}\r\nContent-Disposition: form-data; name="image"; filename="f"\r\nContent-Type: ${typ}\r\n\r\n`;
  return {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${G}`, origin: "https://malzi.me" },
    on() {},
    rawBody: Buffer.concat([Buffer.from(teile.join("") + kopf), datei, Buffer.from(`\r\n--${G}--\r\n`)]),
  };
}

/* Zufaellige Kennungen ersetzen: requestId in den Zeilen, Ticket als UUID. */
const glatt = (z) => z.replace(/"requestId":"[a-z0-9]{1,8}"/, '"requestId":"R"').replace(UUID, "TICKET");
async function einlass(req) {
  await handleEnqueue(req, antwort(), SECRETS);
  return ablauf.map(glatt);
}

const BIS_ADRESSLIMIT = ["wartung?", "adresse", "satz", "adresslimit true"];
const BIS_RUMPF = [...BIS_ADRESSLIMIT, "rumpf"];
const BIS_ZAEHLEN = [...BIS_RUMPF, "satz", "wartende"];
const BIS_PLATZ = [...BIS_ZAEHLEN, "stundenplatz"];
const anlegen = (mehr = {}) =>
  `anlegen ${JSON.stringify([
    {
      lang: "de",
      imagePath: "queue-uploads/x.jpg",
      exif: {},
      resultToken: "TICKET",
      zaehlerStempel: 77.5,
      zaehlerNachtrag: false,
      jobId: null,
      ...mehr,
    },
  ])}`;
const BIS_ANGELEGT = [...BIS_PLATZ, "pfad image/jpeg", anlegen()];
const SPEICHERN = 'speichern [24,"image/jpeg","queue-uploads/x.jpg"]';
const BIS_EINREIHEN = [
  ...BIS_ANGELEGT,
  SPEICHERN,
  'lesen ["auftrag"]',
  `platz ["auftrag",${GRENZE}]`,
  'einreihen ["auftrag"]',
];
const FREIGABE = ['loeschen ["queue-uploads/x.jpg"]', "platz-frei [77.5]"];
const OK_ZEILE = 'log: {"requestId":"R","step":"enqueue","status":"ok"}';
const ERFOLG = ['vermerk ["auftrag"]', OK_ZEILE, 'antwort 200 {"jobId":"auftrag","resultToken":"TICKET"}'];
const VOLL =
  'antwort 429 {"blocked":"queueFull","retryAfterSeconds":300,"message":"Gerade warten sehr viele Analysen — bitte in ein paar Minuten nochmal."}';
const TYP = 'antwort 400 {"error":"Invalid file type. Allowed: JPEG, PNG, WEBP, GIF"}';
const ZU_GROSS = 'antwort 413 {"error":"File too large"}';

describe("Erfolg", () => {
  test("JSON: die ganze Folge, genau ein Stundenplatz, keine Kennung im Protokoll", async () => {
    expect(await einlass(anfrage())).toEqual([...BIS_EINREIHEN, ...ERFOLG]);
  });

  test("Formular: dieselbe Folge, Sprache und Zufallsnummer kommen aus den Feldern", async () => {
    welt.anlegen = NUMMER;
    welt.lesen = nacheinander(null, wartend({ id: NUMMER }));
    const folge = await einlass(formular({ lang: "en", traceId: "spur_1", einreichung: ZAHL }));
    expect(folge).toEqual([
      ...BIS_ADRESSLIMIT,
      "kopf X-Trace-Id=spur_1",
      `lesen ["${NUMMER}"]`,
      "satz",
      "wartende",
      "stundenplatz",
      "pfad image/jpeg",
      anlegen({ lang: "en", jobId: NUMMER }),
      SPEICHERN,
      `lesen ["${NUMMER}"]`,
      `platz ["${NUMMER}",${GRENZE}]`,
      `einreihen ["${NUMMER}"]`,
      `vermerk ["${NUMMER}"]`,
      OK_ZEILE,
      `antwort 200 {"jobId":"${NUMMER}","resultToken":"TICKET"}`,
    ]);
  });

  test("ohne Browser-Herkunft: nur eine Zeile, vor dem Rumpf, sonst nichts anders", async () => {
    expect(await einlass(anfrage({}, { origin: "https://fremd.example" }))).toEqual([
      ...BIS_ADRESSLIMIT,
      'log: {"requestId":"R","warning":"no-browser-origin"}',
      ...BIS_EINREIHEN.slice(BIS_ADRESSLIMIT.length),
      ...ERFOLG,
    ]);
  });

  test("die Herkunft darf auch nur im Referer stehen", async () => {
    const req = anfrage({}, { origin: undefined, referer: "https://malzi.me/index.html" });
    expect(await einlass(req)).toEqual([...BIS_EINREIHEN, ...ERFOLG]);
  });

  test("ohne Typangabe gilt JPEG, Kameradaten nur make und model, Nachtrag nur bei genau true", async () => {
    welt.stundenplatz = { allowed: true, justReached: false, stempel: 5, nachtragNoetig: true };
    const exif = { make: "M", model: 7, gps: "48.2", dateTimeOriginal: "2026" };
    const folge = await einlass(anfrage({ mimeType: undefined, exif }));
    expect(folge).toContain(anlegen({ exif: { make: "M" }, zaehlerStempel: 5, zaehlerNachtrag: true }));
    expect(folge.at(-1)).toBe(ERFOLG.at(-1));
  });
});

describe("Abweisung vor dem Stundenplatz: in fester Reihenfolge, gezaehlt vor der Antwort, nichts angelegt", () => {
  test("falsche Methode: nur die Antwort", async () => {
    expect(await einlass(anfrage({}, {}, { method: "GET" }))).toEqual(['antwort 405 {"error":"Method not allowed"}']);
  });

  test("Wartung", async () => {
    welt["wartung?"] = { enabled: true, message: "Pause" };
    expect(await einlass(anfrage())).toEqual([
      "wartung?",
      'zaehlt ["wartung"]',
      'antwort 503 {"maintenance":true,"message":"Pause"}',
    ]);
  });

  test.each([
    ["fehlt", { werte: null }],
    ["nicht lesbar", fehler("weg")],
  ])("Einstellungssatz %s: vor dem Adresslimit", async (_name, satz) => {
    welt.satz = satz;
    expect(await einlass(anfrage())).toEqual([
      "wartung?",
      "adresse",
      "satz",
      'log: {"requestId":"R","warning":"kein-einstellungssatz","stelle":"vor-ratenbegrenzung"}',
      'zaehlt ["satzFehlt"]',
      'antwort 503 {"blocked":"configMissing","retryAfterSeconds":300}',
    ]);
  });

  test("Adresslimit: ohne Protokollzeile", async () => {
    welt.adresslimit = false;
    expect(await einlass(anfrage({}, { "content-length": "999999999" }))).toEqual([
      ...BIS_ADRESSLIMIT,
      'zaehlt ["adresslimit"]',
      'antwort 429 {"error":"Rate limit exceeded"}',
    ]);
  });

  test("Kopfzeile meldet zu viel: der Rumpf wird nicht angefasst", async () => {
    const grenze = Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 64 * 1024;
    expect(await einlass(anfrage({}, { "content-length": String(grenze + 1) }))).toEqual([
      ...BIS_ADRESSLIMIT,
      `log: {"requestId":"R","warning":"body-too-large","bytes":${grenze + 1}}`,
      'zaehlt ["zuGross"]',
      ZU_GROSS,
    ]);
    ablauf = [];
    expect((await einlass(anfrage({}, { "content-length": String(grenze) }))).at(-1)).toBe(ERFOLG.at(-1));
  });

  test("Fremdzeichen im Bildtext: vor Kopfzeile und Honigtopf", async () => {
    expect(await einlass(anfrage({ imageBase64: "!!!!", traceId: "spur", website: "x" }))).toEqual([
      ...BIS_RUMPF,
      'zaehlt ["ungueltig"]',
      'antwort 400 {"error":"Invalid image data"}',
    ]);
  });

  test("Bildtext zu lang: vor Kopfzeile und Honigtopf; genau auf der Grenze noch nicht", async () => {
    const lang = "A".repeat(Math.floor((MAX_UPLOAD_BYTES * 4) / 3));
    expect(await einlass(anfrage({ imageBase64: `${lang}AA`, traceId: "spur", website: "x" }))).toEqual([
      ...BIS_RUMPF,
      'zaehlt ["zuGross"]',
      ZU_GROSS,
    ]);
    ablauf = [];
    expect((await einlass(anfrage({ imageBase64: lang }))).at(-1)).toBe('antwort 400 {"error":"Invalid image data"}');
  });

  test("Honigtopf: nach der Kopfzeile, vor der Pruefung des Fotos", async () => {
    expect(await einlass(anfrage({ traceId: "spur", website: "x", imageBase64: undefined }))).toEqual([
      ...BIS_RUMPF,
      "kopf X-Trace-Id=spur",
      'zaehlt ["honeypot"]',
      'antwort 403 {"error":"Forbidden"}',
    ]);
  });

  test("Honigtopf im Formular", async () => {
    expect((await einlass(formular({ website: "x" }))).slice(-2)).toEqual([
      'zaehlt ["honeypot"]',
      'antwort 403 {"error":"Forbidden"}',
    ]);
  });

  test("ungueltige Zufallsnummer: keine Kopfzeile, kein Hinweis", async () => {
    expect(await einlass(anfrage({ traceId: "mit leerzeichen" }))).toEqual([...BIS_EINREIHEN, ...ERFOLG]);
  });

  test.each([
    ["kein Foto", { imageBase64: undefined, mimeType: "image/tiff" }, [], 'antwort 400 {"error":"Missing image"}'],
    ["Art nicht erlaubt", { mimeType: "image/tiff", imageBase64: "AAAA" }, [], TYP],
    ["kein Bild", { imageBase64: "AAAA" }, [], 'antwort 400 {"error":"Invalid image data"}'],
    [
      "Inhalt passt nicht zur Angabe",
      { imageBase64: GIF.toString("base64") },
      ['log: {"requestId":"R","warning":"mime-mismatch","behauptet":"image/jpeg","erkannt":"image/gif"}'],
      TYP,
    ],
  ])("Foto: %s", async (_name, rumpf, zeilen, ende) => {
    expect(await einlass(anfrage(rumpf))).toEqual([...BIS_RUMPF, ...zeilen, 'zaehlt ["ungueltig"]', ende]);
  });

  test("der Satz verschwindet bis zur Einlassgrenze: 503 mit Text, ohne zu zaehlen, wie viele warten", async () => {
    welt.satz = nacheinander({ werte: SATZ }, { werte: null });
    expect(await einlass(anfrage())).toEqual([
      ...BIS_RUMPF,
      "satz",
      'log: {"requestId":"R","warning":"kein-einstellungssatz"}',
      'zaehlt ["satzFehlt"]',
      'antwort 503 {"blocked":"configMissing","retryAfterSeconds":300,"message":"Bei uns stimmt gerade eine Einstellung nicht — bitte in ein paar Minuten nochmal."}',
    ]);
  });

  test("Warteschlange voll", async () => {
    welt.wartende = GRENZE;
    expect(await einlass(anfrage())).toEqual([
      ...BIS_ZAEHLEN,
      `log: {"requestId":"R","warning":"queue-too-deep","wartende":${GRENZE},"grenze":${GRENZE}}`,
      'zaehlt ["schlangeVoll"]',
      VOLL,
    ]);
  });
});

describe("Einlassgrenze nicht pruefbar: durchlassen", () => {
  test("die Wartenden sind nicht zaehlbar: die zweite Stufe prueft trotzdem mit der Grenze", async () => {
    welt.wartende = fehler("Zeitgrenze");
    expect(await einlass(anfrage())).toEqual([
      ...BIS_ZAEHLEN,
      'log: {"requestId":"R","warning":"einlassgrenze-nicht-ermittelbar","error":"Zeitgrenze"}',
      ...BIS_EINREIHEN.slice(BIS_ZAEHLEN.length),
      ...ERFOLG,
    ]);
  });

  test("die Grenze selbst ist nicht lesbar: die zweite Stufe faellt aus", async () => {
    welt.satz = nacheinander({ werte: SATZ }, fehler("weg"));
    expect(await einlass(anfrage())).toEqual([
      ...BIS_RUMPF,
      "satz",
      'log: {"requestId":"R","warning":"einlassgrenze-nicht-ermittelbar","error":"weg"}',
      "stundenplatz",
      "pfad image/jpeg",
      anlegen(),
      SPEICHERN,
      'einreihen ["auftrag"]',
      ...ERFOLG,
    ]);
  });
});

describe("Stundenlimit", () => {
  const PUSH = `push ${JSON.stringify([
    { ntfyUrl: "url", ntfyTopic: "thema", adminSecret: "geheim", count: 500, limit: 500 },
  ])}`;
  const erreicht = { allowed: true, justReached: true, count: 500, limit: 500, stempel: 77.5 };

  test("voll: Absage mit Wartezeit, nichts angelegt, nichts zurueckzugeben", async () => {
    welt.stundenplatz = { allowed: false, justReached: false, retryAfterSeconds: 60 };
    expect(await einlass(anfrage())).toEqual([
      ...BIS_PLATZ,
      'zaehlt ["stundenlimit"]',
      'antwort 429 {"blocked":"limit","retryAfterSeconds":60,"message":"Stundenlimit erreicht"}',
    ]);
  });

  test("voll und zu melden: erst die Nachricht samt Vermerk, dann die Absage", async () => {
    welt.stundenplatz = { ...erreicht, allowed: false, retryAfterSeconds: 60 };
    expect((await einlass(anfrage())).slice(BIS_PLATZ.length)).toEqual([
      PUSH,
      "push-vermerk [500]",
      'zaehlt ["stundenlimit"]',
      'antwort 429 {"blocked":"limit","retryAfterSeconds":60,"message":"Stundenlimit erreicht"}',
    ]);
  });

  test.each([
    ["versandt: vermerkt", {}, ["push-vermerk [500]"]],
    ["nicht versandt: kein Vermerk, keine Zeile", { push: false }, []],
    ["Versand wirft: Zeile, kein Vermerk", { push: fehler("aus") }, ['log: {"warning":"ntfy-error","error":"aus"}']],
    [
      "Vermerk wirft: Zeile",
      { "push-vermerk": fehler("db") },
      ["push-vermerk [500]", 'log: {"warning":"ntfy-error","error":"db"}'],
    ],
  ])("letzter Platz, Nachricht %s; der Upload laeuft weiter", async (_name, anders, dazwischen) => {
    Object.assign(welt, { stundenplatz: erreicht }, anders);
    expect(await einlass(anfrage())).toEqual([
      ...BIS_PLATZ,
      PUSH,
      ...dazwischen,
      ...BIS_EINREIHEN.slice(BIS_PLATZ.length),
      ...ERFOLG,
    ]);
  });

  test("die Nachricht haengt: nach genau zwei Sekunden geht es weiter", async () => {
    jest.useFakeTimers();
    Object.assign(welt, { stundenplatz: erreicht, push: () => new Promise(() => {}) });
    const fertig = einlass(anfrage());
    await jest.advanceTimersByTimeAsync(1999);
    expect(ablauf.at(-1)).toBe(PUSH);
    await jest.advanceTimersByTimeAsync(1);
    expect((await fertig).at(-1)).toBe(ERFOLG.at(-1));
  });
});

describe("Scheitern ab dem gezogenen Stundenplatz: alles zurueck, dann die Antwort", () => {
  const speicherFehler = (mehr = "") =>
    `log: {"requestId":"R","traceId":null,${mehr}"warning":"store-or-create-failed","error":"weg"}`;
  const UNGESPEICHERT = 'antwort 503 {"error":"Queue unavailable","code":"store_failed"}';

  test("Anlegen scheitert: Alarm, Zaehlung, Platz frei, kein Foto angefasst", async () => {
    welt.anlegen = fehler("weg");
    expect(await einlass(anfrage())).toEqual([
      ...BIS_ANGELEGT,
      speicherFehler(),
      "alarm store_failed",
      'zaehlt ["anlegenGescheitert"]',
      "platz-frei [77.5]",
      UNGESPEICHERT,
    ]);
  });

  test("Code 6 ohne feste Nummer ist ein gewoehnlicher Fehler", async () => {
    welt.anlegen = fehler("weg", { code: 6 });
    expect((await einlass(anfrage())).at(-1)).toBe(UNGESPEICHERT);
  });

  test("Speichern scheitert: Auftrag beendet, Foto und Platz zurueck, keine zweite Zaehlung", async () => {
    welt.speichern = fehler("weg");
    expect(await einlass(anfrage())).toEqual([
      ...BIS_ANGELEGT,
      SPEICHERN,
      speicherFehler(),
      'scheitern ["auftrag","store_failed"]',
      ...FREIGABE,
      UNGESPEICHERT,
    ]);
  });

  test("Warteschlange nachtraeglich voll: verworfen, ohne Alarm", async () => {
    welt.platz = false;
    expect(await einlass(anfrage())).toEqual([
      ...BIS_EINREIHEN.slice(0, -1),
      'log: {"requestId":"R","traceId":null,"warning":"queue-too-deep-nachtraeglich"}',
      'verwerfen ["auftrag","einlass"]',
      ...FREIGABE,
      'zaehlt ["schlangeVoll"]',
      VOLL,
    ]);
  });

  test("Einreihen scheitert: beendet, zurueck, Zeile mit der Zufallsnummer des Browsers", async () => {
    welt.einreihen = fehler("aus");
    expect(await einlass(anfrage({ traceId: "spur" }))).toEqual([
      ...BIS_RUMPF,
      "kopf X-Trace-Id=spur",
      ...BIS_EINREIHEN.slice(BIS_RUMPF.length),
      'log: {"requestId":"R","traceId":"spur","jobId":"auftrag","warning":"enqueue-failed","error":"aus"}',
      'scheitern ["auftrag","enqueue_failed"]',
      ...FREIGABE,
      'antwort 503 {"error":"Queue unavailable","code":"enqueue_failed"}',
    ]);
  });
});

describe("dasselbe Foto noch einmal: vor Einlassgrenze und Stundenlimit, nie ein zweiter Platz", () => {
  const steckt = (mehr = {}) => ({
    id: NUMMER,
    status: "queued",
    resultToken: "altes-ticket",
    imagePath: "queue-uploads/alt.jpg",
    zaehlerStempel: 11.5,
    ...mehr,
  });
  const BIS_BLICK = [...BIS_RUMPF, `lesen ["${NUMMER}"]`];
  const UEBERNOMMEN = 'log: {"requestId":"R","step":"enqueue","status":"wiederholung-uebernommen"}';
  const WEITER = [
    "satz",
    'speichern [24,"image/jpeg","queue-uploads/alt.jpg"]',
    `lesen ["${NUMMER}"]`,
    `platz ["${NUMMER}",${GRENZE}]`,
    `einreihen ["${NUMMER}"]`,
    `vermerk ["${NUMMER}"]`,
    OK_ZEILE,
    `antwort 200 {"jobId":"${NUMMER}","resultToken":"altes-ticket"}`,
  ];

  test("eingereiht: derselbe Auftrag samt Ticket", async () => {
    welt.lesen = steckt({ eingereihtAm: 1 });
    expect(await einlass(anfrage({ einreichung: ZAHL }))).toEqual([
      ...BIS_BLICK,
      'log: {"requestId":"R","step":"enqueue","status":"wiederholung"}',
      `antwort 200 {"jobId":"${NUMMER}","resultToken":"altes-ticket"}`,
    ]);
  });

  test("steckengeblieben: zu Ende gefuehrt mit altem Pfad, altem Ticket, ohne neuen Platz", async () => {
    welt.lesen = steckt();
    expect(await einlass(anfrage({ einreichung: ZAHL }))).toEqual([...BIS_BLICK, UEBERNOMMEN, ...WEITER]);
  });

  test("steckengeblieben, Einreihen scheitert: der Platz des ERSTEN Versuchs kommt zurueck", async () => {
    welt.lesen = steckt();
    welt.einreihen = fehler("aus");
    const folge = await einlass(anfrage({ einreichung: ZAHL, traceId: "spur" }));
    expect(folge.slice(-5)).toEqual([
      `log: {"requestId":"R","traceId":"spur","jobId":"${NUMMER}","warning":"enqueue-failed","error":"aus"}`,
      `scheitern ["${NUMMER}","enqueue_failed"]`,
      'loeschen ["queue-uploads/alt.jpg"]',
      "platz-frei [11.5]",
      'antwort 503 {"error":"Queue unavailable","code":"enqueue_failed"}',
    ]);
  });

  test("steckengeblieben, Grenze nicht lesbar: ohne zweite Stufe zu Ende gefuehrt", async () => {
    welt.lesen = steckt();
    welt.satz = nacheinander({ werte: SATZ }, fehler("weg"));
    expect(await einlass(anfrage({ einreichung: ZAHL }))).toEqual([
      ...BIS_BLICK,
      UEBERNOMMEN,
      ...WEITER.filter((z) => !/^(lesen|platz)/.test(z)),
    ]);
  });

  test("beim Anlegen verloren: eigener Platz zurueck, dann den Auftrag des anderen zu Ende fuehren", async () => {
    welt.lesen = nacheinander(null, steckt());
    welt.anlegen = fehler("schon da", { code: 6 });
    expect(await einlass(anfrage({ einreichung: ZAHL }))).toEqual([
      ...BIS_BLICK,
      ...BIS_PLATZ.slice(BIS_RUMPF.length),
      "pfad image/jpeg",
      anlegen({ jobId: NUMMER }),
      "platz-frei [77.5]",
      `lesen ["${NUMMER}"]`,
      UEBERNOMMEN,
      ...WEITER,
    ]);
  });

  test("ein ungueltiges Foto mit bekannter Zahl bekommt kein Ticket", async () => {
    welt.lesen = steckt({ eingereihtAm: 1 });
    expect((await einlass(anfrage({ einreichung: ZAHL, imageBase64: "AAAA" }))).at(-1)).toBe(
      'antwort 400 {"error":"Invalid image data"}'
    );
  });

  test("die Zufallszahl steht in keiner Zeile", async () => {
    welt.einreihen = fehler("aus");
    const folge = await einlass(anfrage({ einreichung: ZAHL }));
    expect(folge.join("\n")).not.toContain(ZAHL);
  });
});

describe("Grenzen der Eingabe (Abnahme 22.12.2026)", () => {
  test("die Groesse zaehlt in Bytes, nicht in Zeichen des Textes", async () => {
    const gross = Buffer.concat([JPEG, Buffer.alloc(20 * 1024 * 1024)]);
    const rumpf = gross.toString("base64");
    expect(rumpf.length).toBeGreaterThan(MAX_UPLOAD_BYTES);
    const folge = await einlass(anfrage({ imageBase64: rumpf }));
    expect(folge).toContain(`speichern [${gross.length},"image/jpeg","queue-uploads/x.jpg"]`);
    expect(folge.at(-1)).toMatch(/^antwort 200 /);
  });

  test("ein Bild braucht mindestens 12 Byte", async () => {
    const mit = (n) => anfrage({ imageBase64: JPEG.subarray(0, n).toString("base64") });
    expect((await einlass(mit(11))).at(-1)).toBe('antwort 400 {"error":"Invalid image data"}');
    ablauf.length = 0;
    expect((await einlass(mit(12))).at(-1)).toMatch(/^antwort 200 /);
  });

  test("fremde Zeichen fallen in den ersten 256 Zeichen auf", async () => {
    const text = Buffer.concat([JPEG, Buffer.alloc(300)]).toString("base64");
    const mit = (stelle) => anfrage({ imageBase64: `${text.slice(0, stelle)}!${text.slice(stelle)}` });
    expect((await einlass(mit(255))).at(-1)).toBe('antwort 400 {"error":"Invalid image data"}');
    ablauf.length = 0;
    expect((await einlass(mit(256))).at(-1)).toMatch(/^antwort 200 /);
  });

  test("gemeldet wird das Limit, nicht der Stand", async () => {
    welt.stundenplatz = { allowed: true, justReached: true, count: 503, limit: 500, stempel: 77.5 };
    expect(await einlass(anfrage())).toContain("push-vermerk [500]");
  });
});

describe("unerwartete Fehler", () => {
  test("Serverfehler: Zeile, Alarm, Zaehlung, 500", async () => {
    welt.stundenplatz = fehler("kaputt");
    expect(await einlass(anfrage({ traceId: "spur" }))).toEqual([
      ...BIS_RUMPF,
      "kopf X-Trace-Id=spur",
      ...BIS_PLATZ.slice(BIS_RUMPF.length),
      'log: {"requestId":"R","traceId":"spur","status":"error","code":"unknown_error","error":"kaputt"}',
      "alarm enqueue_unerwartet",
      'zaehlt ["unerwartet"]',
      'antwort 500 {"error":"Enqueue failed","code":"unknown_error"}',
    ]);
  });

  test("schon die Wartungsabfrage wirft", async () => {
    welt["wartung?"] = fehler("kaputt", { code: "x" });
    expect(await einlass(anfrage())).toEqual([
      "wartung?",
      'log: {"requestId":"R","traceId":null,"status":"error","code":"x","error":"kaputt"}',
      "alarm enqueue_unerwartet",
      'zaehlt ["unerwartet"]',
      'antwort 500 {"error":"Enqueue failed","code":"x"}',
    ]);
  });

  test("Eingabefehler des Formulars: eigener Status, kein Alarm, keine Zufallsnummer", async () => {
    const req = { ...formular({ traceId: "spur" }), rawBody: Buffer.from("kaputt") };
    const folge = await einlass(req);
    expect(folge.slice(0, 4)).toEqual(BIS_ADRESSLIMIT);
    expect(folge[4]).toMatch(/^log: \{"requestId":"R","traceId":null,"status":"error","code":"bad_multipart",/);
    expect(folge.slice(5)).toEqual([
      'zaehlt ["ungueltig"]',
      'antwort 400 {"error":"Enqueue failed","code":"bad_multipart"}',
    ]);
  });

  test("das Lesen eines Zugangswerts scheitert: Nur die Nachricht faellt aus, das Foto geht durch", async () => {
    const platz = { allowed: true, count: 500, limit: 500, stempel: 77.5 };
    welt.stundenplatz = platz;
    const normal = (await einlass(anfrage())).slice(BIS_PLATZ.length);
    expect(normal.at(-1)).toMatch(/^antwort 200 /);

    ablauf.length = 0;
    welt.stundenplatz = { ...platz, justReached: true };
    const ohne = { ...SECRETS, ntfyUrl: { value: () => { throw fehler("kein Wert"); } } }; // prettier-ignore
    await handleEnqueue(anfrage(), antwort(), ohne);
    expect(ablauf.map(glatt).slice(BIS_PLATZ.length)).toEqual([
      'log: {"warning":"ntfy-error","error":"kein Wert"}',
      ...normal,
    ]);
  });
});
