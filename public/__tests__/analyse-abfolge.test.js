/**
 * analyse-abfolge.test.js — was ein Durchgang an jedem Ausgang tut, und in
 * welcher Reihenfolge.
 *
 * Geschrieben am 22.12.2026 gegen die noch ungeteilten Funktionen
 * `analyzeImageQueued`, `resumeQueueJob` und `renderQueueResult` (js/api.js),
 * damit deren Zerlegung nichts verliert: Alles, was der Ablauf anfasst, ist
 * hier gestellt und schreibt mit — auch jedes Setzen im gemeinsamen Zustand
 * (`state.…`). Verglichen wird die ganze Spur. Die Wirkung auf der echten
 * Seite pruefen analyse-schritte.test.js und die Browser-Tests.
 *
 * Wer das Verhalten ABSICHTLICH aendert, zieht die betroffene Spur nach. Wer
 * nur umbaut, darf hier nichts aendern muessen.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { setupDOM } from "./setup.js";

const h = vi.hoisted(() => {
  const spur = [];
  const kurz = (w) => {
    if (w === undefined) return "-";
    if (w instanceof Error) return `Fehler:${w.message}`;
    if (w && w.nodeType) return `#${w.id}`;
    if (w instanceof AbortController) return "schalter";
    if (w && w.name === "Aufbereitung") return "aufbereitung";
    if (w && w.profiles) return "ergebnis";
    return typeof w === "string" ? w : JSON.stringify(w);
  };
  /* Weggelassene und als `undefined` mitgegebene letzte Angaben sind dasselbe. */
  const merke = (name, ...werte) => {
    while (werte.length && werte.at(-1) === undefined) werte.pop();
    spur.push([name, ...werte.map(kurz)].join(" | "));
  };
  /* Je Schritt, auf den der Ablauf wartet, bestimmt der Test die Antwort. */
  const plan = {};
  const leise = (...namen) => Object.fromEntries(namen.map((n) => [n, (...a) => merke(n, ...a)]));
  return { spur, merke, plan, leise };
});

vi.mock("../js/state.js", async (original) => {
  const { state } = await original();
  return {
    state: new Proxy(state, {
      set(ziel, name, wert) {
        ziel[name] = wert;
        h.merke(`state.${name}`, name === "lastPollOk" ? "jetzt" : wert);
        return true;
      },
    }),
  };
});
vi.mock("../js/i18n.js", () => ({ t: (k) => `T(${k})`, getLanguage: () => "de", texteAbwarten: async () => {} }));
vi.mock("../js/client-context.js", () => ({ generateTraceId: () => "spur-1" }));
vi.mock("../js/ui.js", () =>
  h.leise(
    "setStatus",
    "textSetzen",
    "startScanAnim",
    "stopScanAnim",
    "showLimitBanner",
    "showMaintenanceModal",
    "resetQueueWaiting"
  )
);
vi.mock("../js/live-anzeige.js", () => ({
  ...h.leise(
    "abbrechen",
    "zuruecksetzen",
    "fortsetzen",
    "fuehrungStarten",
    "augeInsBild",
    "schlusstext",
    "starteEnthuellung"
  ),
  pausieren: () => (h.merke("pausieren"), h.plan.pausiert),
  istPausiert: () => h.plan.pausiert,
  hatLiveGelaufen: () => h.plan.liveGelaufen,
  schnellVorlauf: () => (h.merke("schnellVorlauf"), h.plan.vorlauf()),
}));
vi.mock("../js/realitaets-check.js", () => ({
  zuruecksetzen: () => h.merke("realitaetsCheck.zuruecksetzen"),
  neuesErgebnis: (d) => h.merke("realitaetsCheck.neuesErgebnis", d),
}));
vi.mock("../js/render.js", () => ({
  renderCurrentMode: (d) => (h.merke("renderCurrentMode", d), h.plan.zeichnen()),
  kartenAufbauVerwerfen: () => (document.getElementById("gpsMap").innerHTML = ""),
}));
vi.mock("../js/geocoding.js", () => h.leise("startGeocoding"));
vi.mock("../js/error-logger.js", () => h.leise("logClientError"));
vi.mock("../js/telemetry-logger.js", () => h.leise("logTelemetry"));
vi.mock("../js/foto-vorschau.js", () => h.leise("vorschauAusErgebnisFallsNoetig", "showPhotoDeletedNotice"));
vi.mock("../js/foto-fehler.js", () => h.leise("meldeFotoFehler"));
vi.mock("../js/wake-lock.js", () => ({
  acquireWakeLock: () => (h.merke("acquireWakeLock"), h.plan.wachhalter()),
  releaseWakeLock: () => h.merke("releaseWakeLock"),
  wakeLockStatus: () => "wach",
}));
vi.mock("../js/auftrag-speicher.js", () => ({
  ...h.leise("storeJobId", "markiereErgebnisZustellung"),
  clearStoredJobId: () => (h.merke("clearStoredJobId"), (h.plan.gemerkt = null)),
  ergebnisFristAbgelaufen: () => h.plan.fristVorbei,
  getStoredJobId: () => h.plan.gemerkt,
  getStoredResultToken: () => "ticket-alt",
}));
vi.mock("../js/auftrag-abmelden.js", () => ({
  ...h.leise("meldeAuftragAb", "meldeOffenenAuftragAb", "holeAbmeldungenNach"),
  alsAuftragDesTabs: (id, ticket, abfrage) => (h.merke("alsAuftragDesTabs", id, ticket), abfrage()),
}));
vi.mock("../js/auftrag-abfrage.js", () => ({
  JOB_STATUS_URL: "/status",
  MAX_POLL_DURATION_MS: 1800000,
  pollJob: (...a) => (h.merke("pollJob", ...a), h.plan.abfrage()),
}));
vi.mock("../js/foto-auswahl.js", () => ({
  gelesenesFoto: (datei) => (h.merke("gelesenesFoto", datei.name), h.plan.lesen()),
}));
vi.mock("../js/exif.js", () => ({
  prepareImage: (datei, o) => (h.merke("prepareImage", datei.name, o), h.plan.aufbereiten()),
}));
vi.mock("../js/einreichen.js", () => ({
  reiheEin: ({ abbruch, beiWiederholung, ...rest }) => {
    h.merke("reiheEin", rest);
    h.beiWiederholung = beiWiederholung;
    h.abbruch = abbruch;
    return h.plan.einreihen();
  },
}));
vi.mock("../js/netz-hilfen.js", async (original) => ({
  ...(await original()),
  fetchWithTimeout: (url) => (h.merke("stille Abfrage", url), new Promise(() => {})),
}));

let api, state, elements, geladenUm;
beforeAll(async () => {
  setupDOM();
  document.body.insertAdjacentHTML("beforeend", '<input id="website" /><button id="anderswo"></button>');
  document.getElementById("resultsPanel").tabIndex = -1;
  vi.spyOn(window, "scrollTo").mockImplementation((o) => h.merke("scrollTo", o));
  api = await import("../js/api.js");
  geladenUm = Date.now();
  state = (await import("../js/state.js")).state;
  elements = (await import("../js/dom.js")).elements;
  const { PROFIL_FERTIG } = await import("../js/beast-lockruf.js");
  document.addEventListener(PROFIL_FERTIG, () => h.merke("PROFIL_FERTIG"));
});

/* Ein Schritt, der `ms` dauert (die Uhr rueckt vor) und dann antwortet. */
const nach = (ms, wert) => async () => {
  vi.setSystemTime(Date.now() + ms);
  if (wert instanceof Error) throw wert;
  return wert;
};
const AUFBEREITUNG = (mehr = {}) => ({
  name: "Aufbereitung",
  imageBase64: "QUFB",
  exif: { make: "M" },
  gps: { latitude: 48, longitude: 16 },
  dateTimeOriginal: "2026-06-01",
  mimeType: "image/webp",
  dateiname: "upload.webp",
  ...mehr,
});
const ERGEBNIS = (mehr = {}) => ({
  profiles: { normal: { profileText: "N" }, boost: { profileText: "B" } },
  meta: { mode: "multimodal", subject: "HUMAN" },
  ...mehr,
});
const ZUSAGE = { antwort: { ok: true, status: 200 }, daten: { jobId: "neu-1", resultToken: "ticket-1" }, versuche: 1 };
const ABLEHNUNG = (status, rumpf) => ({
  antwort: { ok: false, status, jsonMitTimeout: async () => rumpf },
  daten: null,
  versuche: 2,
});
const DATEI = { name: "kind.jpg" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(geladenUm + 60000);
  Object.assign(state, {
    isAnalyzing: false,
    uploadLaeuft: false,
    wartetAufVerbindung: false,
    currentAbortController: null,
    lastPrepared: null,
    lastData: null,
    lastFile: DATEI,
    auswahlZeit: 7,
    requestId: 0,
    statsReady: null,
  });
  Object.assign(h.plan, {
    wachhalter: nach(0),
    lesen: nach(40, { byteLength: 3 }),
    aufbereiten: nach(60, AUFBEREITUNG()),
    einreihen: nach(500, ZUSAGE),
    abfrage: nach(3000, { result: ERGEBNIS() }),
    vorlauf: nach(20),
    zeichnen: () => {},
    pausiert: false,
    liveGelaufen: false,
    fristVorbei: false,
    gemerkt: null,
  });
  document.getElementById("website").value = "";
  elements.imagePreview.innerHTML = "<img>";
  elements.liveKarte.classList.remove("active");
  elements.facts.innerHTML = "KARTE";
  document.getElementById("anderswo").focus();
  h.spur.length = 0;
});
afterEach(() => {
  state.requestId += 1;
  vi.useRealTimers();
  delete navigator.onLine;
});

/* Die Spur nach einem Schritt — fuer die Ausgaenge, deren Anfang gleich ist. */
const nachSchritt = (name) => h.spur.slice(h.spur.findIndex((z) => z.startsWith(name)) + 1);
/* Laeuft bis zum Ende, ohne Zeitgeber anzustossen, die erst danach zaehlen. */
const laufe = async (start) => {
  const lauf = start();
  await vi.advanceTimersByTimeAsync(0);
  return lauf;
};
const analysiere = () => laufe(() => api.analyzeImage());

describe("Ein neues Foto", () => {
  it("Erfolg: die ganze Spur von der Auswahl bis zur Erfolgsmeldung", async () => {
    await analysiere();
    expect(h.spur).toEqual([
      "state.requestId | 1",
      "state.currentAbortController | null",
      "state.wartetAufVerbindung | false",
      "meldeOffenenAuftragAb",
      "clearStoredJobId",
      "state.uploadLaeuft | true",
      "setStatus | ",
      "zuruecksetzen",
      "realitaetsCheck.zuruecksetzen",
      "startScanAnim | false",
      "textSetzen | #scanText | T(scan.upload)",
      "state.isAnalyzing | true",
      "state.lastPollOk | jetzt",
      "state.requestId | 2",
      "state.lastTraceId | spur-1",
      "resetQueueWaiting",
      "startScanAnim | false",
      "textSetzen | #scanText | T(scan.upload)",
      "fuehrungStarten",
      "augeInsBild",
      "acquireWakeLock",
      "gelesenesFoto | kind.jpg",
      'prepareImage | kind.jpg | {"auswahlZeit":7,"bytes":{"byteLength":3}}',
      "state.lastPrepared | aufbereitung",
      "vorschauAusErgebnisFallsNoetig | aufbereitung",
      "startGeocoding | 48 | 16",
      "state.currentAbortController | schalter",
      'reiheEin | {"url":"/api/enqueue","zeitgrenzeMs":90000,"rumpf":{"imageBase64":"QUFB","exif":{"make":"M"},"mimeType":"image/webp","filename":"upload.webp","lang":"de","traceId":"spur-1"}}',
      "state.currentAbortController | null",
      "storeJobId | neu-1 | ticket-1",
      "state.uploadLaeuft | false",
      "state.lastPollOk | jetzt",
      "alsAuftragDesTabs | neu-1 | ticket-1",
      "pollJob | neu-1 | 2 | ticket-1 | false | true",
      "stopScanAnim | false",
      "textSetzen | #scanText | ",
      "markiereErgebnisZustellung",
      'schlusstext | {"standard":"N","beast":"B"}',
      "schnellVorlauf",
      "state.lastData | ergebnis",
      "renderCurrentMode | ergebnis",
      "realitaetsCheck.neuesErgebnis | ergebnis",
      "abbrechen",
      "PROFIL_FERTIG",
      "setStatus | ",
      'scrollTo | {"top":0,"behavior":"smooth"}',
      'logTelemetry | analyze-success | {"durationMs":3600,"versuche":1,"timings":{"prepareImageMs":100,"enqueueMs":500,"totalMs":3600,"renderMs":20},"meta":{"subject":"HUMAN","mode":"multimodal","lang":"de","queue":true}}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
  });

  it("schon aufbereitet (Sprachwechsel): weder lesen noch aufbereiten; ohne GPS keine Ortsabfrage", async () => {
    state.lastPrepared = AUFBEREITUNG({ gps: null, mimeType: undefined, dateiname: undefined });
    h.spur.length = 0;
    await analysiere();
    expect(nachSchritt("acquireWakeLock").slice(0, 5)).toEqual([
      "state.lastPrepared | aufbereitung",
      "vorschauAusErgebnisFallsNoetig | aufbereitung",
      "state.currentAbortController | schalter",
      'reiheEin | {"url":"/api/enqueue","zeitgrenzeMs":90000,"rumpf":{"imageBase64":"QUFB","exif":{"make":"M"},"mimeType":"image/jpeg","filename":"upload.jpg","lang":"de","traceId":"spur-1"}}',
      "state.currentAbortController | null",
    ]);
  });

  it("ohne gemerkte Datei gilt die im Eingabefeld", async () => {
    state.lastFile = null;
    Object.defineProperty(elements.fileInput, "files", { configurable: true, value: [{ name: "feld.jpg" }] });
    await analysiere();
    expect(h.spur).toContain("gelesenesFoto | feld.jpg");
  });

  it("nach der Wiederholung des Hochladens steht der Hinweis da — nur beim juengsten Durchgang", async () => {
    h.plan.einreihen = () => new Promise(() => {});
    api.analyzeImage();
    await vi.advanceTimersByTimeAsync(0);
    h.spur.length = 0;
    h.beiWiederholung(2);
    expect(h.spur).toEqual(["textSetzen | #scanText | T(scan.verbindungWackelt)"]);
    state.requestId += 1;
    h.spur.length = 0;
    h.beiWiederholung(3);
    expect(h.spur).toEqual([]);
  });

  it("frisch geladene Seite: erst nach der Mindestzeit geht es weiter", async () => {
    vi.setSystemTime(geladenUm);
    api.analyzeImage();
    await vi.advanceTimersByTimeAsync(1900);
    expect(h.spur).not.toContain("acquireWakeLock");
    await vi.advanceTimersByTimeAsync(150);
    expect(h.spur).toContain("acquireWakeLock");
  });
});

describe("Fruehe Ausgaenge", () => {
  it("keine Datei", async () => {
    state.lastFile = null;
    Object.defineProperty(elements.fileInput, "files", { configurable: true, value: [] });
    h.spur.length = 0;
    await analysiere();
    expect(nachSchritt("augeInsBild")).toEqual([
      "stopScanAnim | true",
      "setStatus | T(error.noFile) | - | error.noFile",
      'logClientError | Fehler:error.noFile | {"phase":"datei-fehlt","wakeLock":"wach","requestId":"2","traceId":"spur-1"}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
  });

  it("Honigtopf: Meldung, und das Feld ist fuer den naechsten Versuch leer", async () => {
    document.getElementById("website").value = "x";
    await analysiere();
    expect(nachSchritt("augeInsBild")).toEqual([
      "stopScanAnim | true",
      "setStatus | T(error.queueFailed) | spur-1 | error.queueFailed",
      'logClientError | Fehler:error.queueFailed | {"phase":"analyse-blockiert","wakeLock":"wach","traceId":"spur-1","errorDetail":"honigtopf"}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
    expect(document.getElementById("website").value).toBe("");
  });

  it("zu gross: genau 25 MB gehen durch, ein Byte mehr nicht", async () => {
    h.plan.lesen = nach(40, { byteLength: 25 * 1024 * 1024 });
    await analysiere();
    expect(h.spur.some((z) => z.startsWith("prepareImage"))).toBe(true);
    state.lastPrepared = null;
    h.spur.length = 0;
    h.plan.lesen = nach(40, { byteLength: 25 * 1024 * 1024 + 1 });
    await analysiere();
    expect(nachSchritt("gelesenesFoto")).toEqual([
      "stopScanAnim | true",
      "setStatus | T(error.fileTooLarge) | - | error.fileTooLarge",
      'logClientError | Fehler:error.fileTooLarge | {"phase":"datei-zu-gross","wakeLock":"wach","requestId":"4","traceId":"spur-1","fileSizeKb":25600}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
  });
});

describe("Der Server nimmt das Foto nicht an", () => {
  it.each([
    ["Stundenlimit", 429, { blocked: "limit", retryAfterSeconds: 90 }, ["showLimitBanner | 90"]],
    ["Stundenlimit ohne Wartezeit", 429, { blocked: "limit" }, ["showLimitBanner | 600"]],
    ["Warteschlange voll", 429, { blocked: "queueFull" }, "error.queueFull"],
    ["zu viele aus einem Netzwerk", 429, {}, "error.rateLimit"],
    ["429 ohne lesbaren Rumpf", 429, null, "error.rateLimit"],
    ["Wartung", 503, { maintenance: true, message: "M" }, ["showMaintenanceModal | M"]],
    [
      "Wartung geht vor",
      503,
      { maintenance: true, message: "M", blocked: "configMissing" },
      ["showMaintenanceModal | M"],
    ],
    ["Einstellungen fehlen", 503, { blocked: "configMissing" }, "blocked.configMissing"],
    ["503 ohne Merkmal", 503, {}, "error.serverBusy"],
    ["503 ohne lesbaren Rumpf", 503, null, "error.serverBusy"],
    ["Merkmal passt nicht zum Status", 503, { blocked: "limit" }, "error.serverBusy"],
    ["zu gross", 413, {}, "error.imageTooLarge"],
    ["falsches Format", 400, {}, "error.invalidFormat"],
    ["Serverfehler", 500, {}, "error.serverBusy"],
  ])("%s", async (_name, status, rumpf, anzeige) => {
    h.plan.einreihen = nach(500, ABLEHNUNG(status, rumpf));
    await analysiere();
    expect(nachSchritt("reiheEin")).toEqual([
      "state.currentAbortController | null",
      "stopScanAnim | true",
      ...(Array.isArray(anzeige) ? anzeige : [`setStatus | T(${anzeige}) | spur-1 | ${anzeige}`]),
      `logClientError | Fehler:enqueue HTTP ${status} | {"phase":"queue-enqueue","durationMs":600,"requestId":"2","traceId":"spur-1","httpStatus":${status},"versuche":2,"wakeLock":"wach"}`,
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
  });

  it("der Rumpf der Ablehnung haengt: solange laeuft die Wartefigur, nach 15 s steht die Meldung da", async () => {
    const haengt = ABLEHNUNG(500);
    haengt.antwort.jsonMitTimeout = () => new Promise(() => {});
    h.plan.einreihen = nach(0, haengt);
    api.analyzeImage();
    await vi.advanceTimersByTimeAsync(14900);
    expect(nachSchritt("reiheEin")).toEqual(["state.currentAbortController | null"]);
    await vi.advanceTimersByTimeAsync(200);
    expect(nachSchritt("reiheEin")).toContain("setStatus | T(error.serverBusy) | spur-1 | error.serverBusy");
  });

  it.each([
    ["leere Zusage", {}],
    ["Zusage ohne Rumpf", null],
  ])("%s: keine Auftragsnummer", async (_name, daten) => {
    h.plan.einreihen = nach(500, { ...ZUSAGE, daten, versuche: 3 });
    await analysiere();
    expect(nachSchritt("reiheEin")).toEqual([
      "state.currentAbortController | null",
      "stopScanAnim | true",
      "setStatus | T(error.queueFailed) | spur-1 | error.queueFailed",
      'logClientError | Fehler:error.queueFailed | {"phase":"einreihen-ohne-auftrag","wakeLock":"wach","requestId":"2","traceId":"spur-1","httpStatus":200,"versuche":3,"durationMs":600}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
  });

  it("Zusage ohne Abhol-Ticket: der Auftrag wird trotzdem abgeholt", async () => {
    h.plan.einreihen = nach(500, { ...ZUSAGE, daten: { jobId: "neu-1" } });
    await analysiere();
    expect(h.spur).toContain("storeJobId | neu-1 | null");
    expect(h.spur).toContain("pollJob | neu-1 | 2 | null | false | true");
  });
});

describe("Die Abfrage endet ohne Ergebnis", () => {
  async function mitAusgang(ausgang) {
    h.plan.abfrage = nach(3000, ausgang);
    await analysiere();
    return nachSchritt("pollJob");
  }

  it("nichts (abgeloest, ohne dass die Nummer weiterlief): leise aus", async () => {
    const lauf = mitAusgang(null);
    elements.facts.innerHTML = "KARTE";
    expect(await lauf).toEqual([
      "stopScanAnim | true",
      "textSetzen | #scanText | ",
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
    expect(elements.facts.innerHTML).toBe("KARTE");
  });

  it("verworfen", async () => {
    const lauf = mitAusgang({ abandoned: true });
    elements.facts.innerHTML = "KARTE";
    expect(await lauf).toEqual([
      "stopScanAnim | true",
      "textSetzen | #scanText | ",
      "abbrechen",
      "realitaetsCheck.zuruecksetzen",
      "state.lastData | null",
      "clearStoredJobId",
      "setStatus | T(error.queueAbandoned) | spur-1 | error.queueAbandoned",
      'logClientError | Fehler:error.queueAbandoned | {"phase":"auftrag-verworfen","wakeLock":"wach","requestId":"2","traceId":"spur-1","durationMs":3600}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
    expect(elements.facts.innerHTML).toBe("");
  });

  it("gescheitert: mit Grund und ohne", async () => {
    const lauf = mitAusgang({ error: "error.queueFailed", reason: "mistral_error" });
    elements.facts.innerHTML = "KARTE";
    expect(await lauf).toEqual([
      "stopScanAnim | true",
      "textSetzen | #scanText | ",
      "abbrechen",
      "realitaetsCheck.zuruecksetzen",
      "state.lastData | null",
      "state.wartetAufVerbindung | false",
      "clearStoredJobId",
      "setStatus | T(error.queueFailed) | spur-1 | error.queueFailed",
      'logClientError | Fehler:mistral_error | {"phase":"queue-poll","durationMs":3600,"requestId":"2","traceId":"spur-1","wakeLock":"wach"}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
    expect(elements.facts.innerHTML).toBe("");
    h.spur.length = 0;
    expect((await mitAusgang({ error: "error.timeout" })).find((z) => z.startsWith("logClientError"))).toContain(
      "Fehler:queue_failed"
    );
  });

  it("Verbindung abgerissen: anhalten statt abraeumen, Nummer behalten, nach 12 s still nachpruefen", async () => {
    const lauf = mitAusgang({ error: "error.connectionLost", transient: true });
    elements.facts.innerHTML = "KARTE";
    expect(await lauf).toEqual([
      "stopScanAnim | true",
      "textSetzen | #scanText | ",
      "pausieren",
      "state.wartetAufVerbindung | true",
      "setStatus | T(error.connectionLost) | spur-1 | error.connectionLost",
      'logClientError | Fehler:queue_failed | {"phase":"queue-poll","durationMs":3600,"requestId":"2","traceId":"spur-1","wakeLock":"wach"}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
    expect(elements.facts.innerHTML).toBe("KARTE");
    h.plan.gemerkt = "neu-1";
    h.spur.length = 0;
    await vi.advanceTimersByTimeAsync(11900);
    expect(h.spur).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(h.spur).toEqual(["stille Abfrage | /status?jobId=neu-1"]);
  });
});

describe("Ein Schritt scheitert", () => {
  it.each([
    ["lesen", "read_failed", true, "image-read", "error.readFailed"],
    ["aufbereiten", "image_decode_failed", true, "image-decode", "error.decodeFailed"],
    ["einreihen", "Failed to fetch", false, "offline", "error.offline"],
    ["einreihen", "Failed to fetch", true, "queue-network", "error.networkError"],
    ["lesen", "read_failed", false, "image-read", "error.readFailed"],
  ])("%s: %s (online: %s)", async (schritt, fehler, online, phase, schluessel) => {
    Object.defineProperty(navigator, "onLine", { value: online, configurable: true });
    h.plan[schritt] = nach(10, new Error(fehler));
    const lauf = analysiere();
    elements.facts.innerHTML = "KARTE";
    await lauf;
    const ende = h.spur.slice(h.spur.indexOf("abbrechen"));
    expect(ende.map((z) => z.replace(/"durationMs":\d+/, '"durationMs":0'))).toEqual([
      "abbrechen",
      "realitaetsCheck.zuruecksetzen",
      "state.lastData | null",
      "stopScanAnim | true",
      "textSetzen | #scanText | ",
      `setStatus | T(${schluessel}) | spur-1 | ${schluessel}`,
      `meldeFotoFehler | Fehler:${fehler} | {"phase":"${phase}","durationMs":0,"requestId":"2","traceId":"spur-1","wakeLock":"wach"}`,
      ...(schritt === "einreihen" ? ["state.currentAbortController | null"] : []),
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
    expect(elements.facts.innerHTML).toBe("");
  });

  it("das Anzeigen des Ergebnisses scheitert: Meldung mit Dauer und Zahl der Versuche", async () => {
    h.plan.zeichnen = () => {
      throw new Error("kaputt");
    };
    await analysiere();
    expect(nachSchritt("renderCurrentMode")).toEqual([
      "abbrechen",
      "realitaetsCheck.zuruecksetzen",
      "state.lastData | null",
      "stopScanAnim | true",
      "textSetzen | #scanText | ",
      "setStatus | T(error.networkError) | spur-1 | error.networkError",
      'meldeFotoFehler | Fehler:kaputt | {"phase":"queue-network","versuche":1,"durationMs":3620,"requestId":"2","traceId":"spur-1","wakeLock":"wach"}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
  });

  it("abgebrochen, ohne dass schon ein Nachfolger zaehlt: keine Meldung, aber aufgeraeumt", async () => {
    h.plan.einreihen = async () => {
      h.abbruch.abort();
      throw new DOMException("x", "AbortError");
    };
    await analysiere();
    expect(nachSchritt("reiheEin")).toEqual([
      "state.currentAbortController | null",
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
  });
});

/* ── Abloesung an JEDER Wartestelle ─────────────────────────────────────── */

/* Haelt einen Schritt an, loest den Durchgang ab und laesst den Schritt dann
   zu Ende gehen. Zurueck kommt nur, was der Abgeloeste DANACH noch tut. */
async function abgeloest(schritt, wert, start) {
  let weiter, scheitere;
  h.plan[schritt] = () => new Promise((ja, nein) => ((weiter = ja), (scheitere = nein)));
  const lauf = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(weiter, `${schritt} wurde nicht erreicht`).toBeTypeOf("function");
  state.requestId += 1;
  h.spur.length = 0;
  if (wert instanceof Error) scheitere(wert);
  else weiter(wert);
  await vi.advanceTimersByTimeAsync(0);
  await lauf;
  return [...h.spur];
}

describe("Abgeloest waehrend des Wartens: der Alte fasst nichts mehr an", () => {
  const neu = () => api.analyzeImage();
  const AUS = "state.currentAbortController | null";

  it.each([
    /* Hier prueft der Ablauf nicht eigens: Er liest noch, und danach ist Schluss. */
    ["Bildschirm-Wachhalter da", "wachhalter", undefined, ["gelesenesFoto | kind.jpg"]],
    ["Lesen fertig", "lesen", { byteLength: 3 }, []],
    ["Lesen fertig, zu gross", "lesen", { byteLength: 26 * 1024 * 1024 }, []],
    ["Lesen gescheitert", "lesen", new Error("read_failed"), []],
    ["Aufbereitung fertig", "aufbereiten", AUFBEREITUNG(), []],
    ["Aufbereitung gescheitert", "aufbereiten", new Error("image_decode_failed"), []],
    ["Zusage: der Auftrag wird abgemeldet", "einreihen", ZUSAGE, [AUS, "meldeAuftragAb | neu-1 | ticket-1"]],
    ["Ablehnung", "einreihen", ABLEHNUNG(500, {}), [AUS]],
    ["Hochladen gescheitert", "einreihen", new Error("Failed to fetch"), [AUS]],
    ["Ergebnis da", "abfrage", { result: ERGEBNIS() }, []],
    ["verworfen", "abfrage", { abandoned: true }, []],
    ["Verbindung weg", "abfrage", { error: "error.connectionLost", transient: true }, []],
    ["Restlicher Text getippt", "vorlauf", undefined, []],
  ])("%s", async (_name, schritt, wert, danach) => {
    expect(await abgeloest(schritt, wert, neu)).toEqual(danach);
  });

  it("waehrend der Mindestzeit auf einer frisch geladenen Seite", async () => {
    vi.setSystemTime(geladenUm);
    const lauf = neu();
    await vi.advanceTimersByTimeAsync(100);
    state.requestId += 1;
    h.spur.length = 0;
    await vi.advanceTimersByTimeAsync(2000);
    await lauf;
    expect(h.spur).toEqual(["acquireWakeLock", "gelesenesFoto | kind.jpg"]);
  });

  it("waehrend der Rumpf einer Ablehnung gelesen wird", async () => {
    let rumpfDa;
    const ablehnung = ABLEHNUNG(429);
    ablehnung.antwort.jsonMitTimeout = () => new Promise((r) => (rumpfDa = r));
    h.plan.einreihen = nach(0, ablehnung);
    const lauf = neu();
    await vi.advanceTimersByTimeAsync(0);
    state.requestId += 1;
    h.spur.length = 0;
    rumpfDa({ blocked: "limit" });
    await lauf;
    expect(h.spur).toEqual([]);
  });

  it("der Abbruch-Schalter des Nachfolgers bleibt stehen", async () => {
    let weiter;
    h.plan.einreihen = () => new Promise((r) => (weiter = r));
    const lauf = neu();
    await vi.advanceTimersByTimeAsync(0);
    const fremd = new AbortController();
    state.currentAbortController = fremd;
    state.requestId += 1;
    weiter(ZUSAGE);
    await lauf;
    expect(state.currentAbortController).toBe(fremd);
  });

  it("schon beim Warten auf /api/stats: Ein laufender Durchgang wird nicht verdoppelt", async () => {
    let frei;
    state.statsReady = new Promise((r) => (frei = r));
    const lauf = neu();
    state.isAnalyzing = true;
    h.spur.length = 0;
    frei();
    await lauf;
    expect(h.spur).toEqual([]);
  });

  const alt = () => {
    h.plan.gemerkt = "alt-1";
    return api.resumeQueueJob({ force: true });
  };
  it.each([
    ["Ergebnis da", "abfrage", { result: ERGEBNIS() }],
    ["verworfen", "abfrage", { abandoned: true }],
    ["Verbindung weg", "abfrage", { error: "error.connectionLost", transient: true }],
    ["Abfrage gescheitert", "abfrage", new Error("x")],
    ["Restlicher Text getippt", "vorlauf", undefined],
  ])("Wiederaufnahme, %s", async (_name, schritt, wert) => {
    expect(await abgeloest(schritt, wert, alt)).toEqual([]);
  });
});

/* ── Wiederaufnahme ─────────────────────────────────────────────────────── */

describe("Wiederaufnahme", () => {
  const nimmWiederAuf = (optionen) => {
    h.plan.gemerkt = "alt-1";
    return laufe(() => api.resumeQueueJob(optionen));
  };

  it("tut nichts ohne Nummer, bei laufender Analyse ohne `force`; nach der Frist wird nur aufgeraeumt", async () => {
    await api.resumeQueueJob({ force: true });
    expect(h.spur).toEqual([]);
    h.plan.fristVorbei = true;
    await nimmWiederAuf({ force: true });
    expect(h.spur).toEqual(["clearStoredJobId"]);
    h.plan.fristVorbei = false;
    state.isAnalyzing = true;
    h.spur.length = 0;
    await nimmWiederAuf();
    expect(h.spur).toEqual([]);
  });

  it("nach einem Neuladen, Erfolg: die ganze Spur", async () => {
    elements.imagePreview.innerHTML = "";
    await nimmWiederAuf();
    expect(h.spur).toEqual([
      "state.isAnalyzing | true",
      "acquireWakeLock",
      "state.wartetAufVerbindung | false",
      "state.requestId | 1",
      "zuruecksetzen",
      "setStatus | ",
      "resetQueueWaiting",
      "startScanAnim | false",
      "textSetzen | #scanText | T(scan.resume)",
      "alsAuftragDesTabs | alt-1 | ticket-alt",
      "pollJob | alt-1 | 1 | ticket-alt | true | false",
      "stopScanAnim | false",
      "textSetzen | #scanText | ",
      "showPhotoDeletedNotice",
      "markiereErgebnisZustellung",
      "schnellVorlauf",
      "state.lastData | ergebnis",
      "renderCurrentMode | ergebnis",
      "realitaetsCheck.neuesErgebnis | ergebnis",
      "abbrechen",
      "PROFIL_FERTIG",
      "setStatus | ",
      'scrollTo | {"top":0,"behavior":"smooth"}',
      'logTelemetry | analyze-success | {"durationMs":3000,"timings":{"totalMs":3000,"renderMs":20},"meta":{"subject":"HUMAN","mode":"multimodal","lang":"de","queue":true}}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
  });

  it("die Seite lief durch: Foto bleibt, Ort und Aufnahmedatum kommen wieder ins Ergebnis", async () => {
    state.lastPrepared = AUFBEREITUNG();
    await nimmWiederAuf({ force: true });
    expect(h.spur).not.toContain("showPhotoDeletedNotice");
    expect(state.lastData.exif).toEqual({
      gpsLatitude: 48,
      gpsLongitude: 16,
      dateTimeOriginal: "2026-06-01",
    });
  });

  it("ohne angehaltenen Text: halb gefuellte Karten verschwinden, sobald das Abholen beginnt", async () => {
    h.plan.abfrage = () => new Promise(() => {});
    h.plan.gemerkt = "alt-1";
    api.resumeQueueJob({ force: true });
    expect(elements.facts.innerHTML).toBe("");
  });

  it.each([
    ["die Wiederaufnahme", () => api.resumeQueueJob({ force: true })],
    ["ein neues Foto", () => api.analyzeImage()],
  ])("%s stellt die Uhr des stillen Nachpruefens ab", async (_name, start) => {
    h.plan.abfrage = nach(100, { error: "error.connectionLost", transient: true });
    await analysiere();
    expect(vi.getTimerCount()).toBe(1);
    h.plan.abfrage = h.plan.lesen = () => new Promise(() => {});
    h.plan.gemerkt = "neu-1";
    state.lastPrepared = null;
    start();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("angehaltener Live-Text mit sichtbarer Karte: tippt weiter, nichts wird zurueckgesetzt", async () => {
    h.plan.pausiert = true;
    state.wartetAufVerbindung = true;
    elements.liveKarte.classList.add("active");
    h.spur.length = 0;
    const lauf = nimmWiederAuf({ force: true });
    expect(elements.facts.innerHTML).toBe("KARTE");
    await lauf;
    expect(h.spur.slice(0, 9)).toEqual([
      "state.isAnalyzing | true",
      "acquireWakeLock",
      "state.wartetAufVerbindung | false",
      "state.requestId | 1",
      "fortsetzen",
      "setStatus | ",
      "alsAuftragDesTabs | alt-1 | ticket-alt",
      "pollJob | alt-1 | 1 | ticket-alt | true | true",
      "stopScanAnim | false",
    ]);
  });

  it("angehaltener Live-Text, noch nichts getippt: die Wartefigur zeigt, dass etwas geschieht", async () => {
    h.plan.pausiert = true;
    await nimmWiederAuf({ force: true });
    expect(nachSchritt("fortsetzen").slice(0, 3)).toEqual([
      "setStatus | ",
      "startScanAnim | false | true",
      "textSetzen | #scanText | T(scan.resume)",
    ]);
  });

  it.each([
    ["mit angehaltenem Text", true, []],
    ["ohne: die Wartefigur laeuft weiter", false, ["startScanAnim | false"]],
  ])("Verbindung erneut weg, %s", async (_name, pausiert, figur) => {
    h.plan.pausiert = pausiert;
    h.plan.abfrage = nach(100, { error: "error.connectionLost", transient: true });
    await nimmWiederAuf();
    expect(nachSchritt("pollJob")).toEqual([
      "stopScanAnim | true",
      "textSetzen | #scanText | ",
      "pausieren",
      ...figur,
      "state.wartetAufVerbindung | true",
      "setStatus | T(error.connectionLost) | spur-1 | error.connectionLost",
      'logClientError | Fehler:error.connectionLost | {"phase":"resume-verbindung","wakeLock":"wach","requestId":"1","traceId":"spur-1"}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
    h.spur.length = 0;
    await vi.advanceTimersByTimeAsync(12100);
    expect(h.spur).toEqual(["stille Abfrage | /status?jobId=alt-1"]);
  });

  const VERWORFEN = { abandoned: true };
  const GESCHEITERT = { error: "error.queueFailed" };
  it.each([
    ["Seitenstart, verworfen: still", VERWORFEN, {}, false, null],
    ["Seitenstart, gescheitert: still", GESCHEITERT, {}, false, null],
    ["Seitenstart, nichts: still", null, {}, false, null],
    [
      "Seitenstart, von der Seite aufgegeben",
      { ...VERWORFEN, aufgegeben: true },
      {},
      false,
      ["error.queueAbandoned", "resume-aufgegeben"],
    ],
    [
      "Seitenstart, Hoechstdauer",
      { error: "error.timeout", aufgegeben: true },
      {},
      false,
      ["error.timeout", "resume-aufgegeben"],
    ],
    [
      "aus dem Hintergrund, verworfen",
      VERWORFEN,
      { force: true },
      false,
      ["error.queueAbandoned", "resume-aus-hintergrund"],
    ],
    ["aus dem Hintergrund, nichts", null, { force: true }, false, ["error.queueFailed", "resume-aus-hintergrund"]],
    ["nach Abriss, gescheitert", GESCHEITERT, { force: true }, true, ["error.queueFailed", "resume-nach-abriss"]],
    ["nach Abriss ohne force", GESCHEITERT, {}, true, ["error.queueFailed", "resume-nach-abriss"]],
  ])("%s", async (_name, ausgang, optionen, nachAbriss, meldung) => {
    state.wartetAufVerbindung = nachAbriss;
    h.plan.abfrage = nach(100, ausgang);
    const lauf = nimmWiederAuf(optionen);
    elements.facts.innerHTML = "KARTE";
    await lauf;
    const [schluessel, phase] = meldung || [];
    expect(nachSchritt("pollJob")).toEqual([
      "stopScanAnim | true",
      "textSetzen | #scanText | ",
      "abbrechen",
      "realitaetsCheck.zuruecksetzen",
      "state.lastData | null",
      "clearStoredJobId",
      ...(meldung
        ? [
            `setStatus | T(${schluessel}) | spur-1 | ${schluessel}`,
            `logClientError | Fehler:${schluessel} | {"phase":"${phase}","wakeLock":"wach","requestId":"1","traceId":"spur-1"}`,
          ]
        : ["setStatus | "]),
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
    expect(elements.facts.innerHTML).toBe("");
  });

  /* Beim Seitenstart still. Hat das Kind gewartet, bekommt es eine Antwort (22.12.2026). */
  const wege = [
    ["Seitenstart: still", {}, false, "setStatus | "],
    ["App gewechselt", { force: true }, false, "setStatus | T(error.queueFailed) | spur-1 | error.queueFailed"],
    ["Verbindung abgerissen", {}, true, "setStatus | T(error.queueFailed) | spur-1 | error.queueFailed"],
  ];
  const ende = (status) => [
    "clearStoredJobId",
    "abbrechen",
    "realitaetsCheck.zuruecksetzen",
    "state.lastData | null",
    "stopScanAnim | true",
    "textSetzen | #scanText | ",
    status,
    'logClientError | Fehler:kaputt | {"phase":"queue-resume","requestId":"1","traceId":"spur-1"}',
    "state.isAnalyzing | false",
    "state.uploadLaeuft | false",
    "releaseWakeLock",
  ];

  it.each(wege)("ein unerwarteter Fehler wird gemeldet, %s", async (_name, optionen, nachAbriss, status) => {
    state.wartetAufVerbindung = nachAbriss;
    h.plan.abfrage = nach(100, new Error("kaputt"));
    await nimmWiederAuf(optionen);
    expect(nachSchritt("pollJob")).toEqual(ende(status));
    expect(elements.facts.innerHTML).toBe("");
  });

  it.each(wege)("das Anzeigen scheitert, %s", async (_name, optionen, nachAbriss, status) => {
    state.wartetAufVerbindung = nachAbriss;
    h.plan.zeichnen = () => {
      throw new Error("kaputt");
    };
    await nimmWiederAuf(optionen);
    expect(nachSchritt("renderCurrentMode")).toEqual(ende(status));
  });
});

/* ── Ergebnis zeigen ────────────────────────────────────────────────────── */

describe("Das Ergebnis", () => {
  const mitErgebnis = (ergebnis) => {
    h.plan.abfrage = nach(3000, { result: ergebnis });
    return analysiere();
  };

  it("nach Live-Text: Enthuellung statt Sprung nach oben, und PROFIL_FERTIG meldet sie selbst", async () => {
    h.plan.liveGelaufen = true;
    await mitErgebnis(ERGEBNIS());
    expect(nachSchritt("realitaetsCheck.neuesErgebnis").slice(0, 3)).toEqual([
      "starteEnthuellung",
      "setStatus | ",
      'logTelemetry | analyze-success | {"durationMs":3600,"versuche":1,"timings":{"prepareImageMs":100,"enqueueMs":500,"totalMs":3600,"renderMs":20},"meta":{"subject":"HUMAN","mode":"multimodal","lang":"de","queue":true}}',
    ]);
    expect(h.spur).not.toContain("PROFIL_FERTIG");
    expect(h.spur.some((z) => z.startsWith("scrollTo"))).toBe(false);
  });

  it("Tierprofil: kein Schlusstext, keine Enthuellung, auch nach Live-Text", async () => {
    h.plan.liveGelaufen = true;
    await mitErgebnis(ERGEBNIS({ meta: { mode: "animal", subject: "ANIMAL" } }));
    expect(nachSchritt("markiereErgebnisZustellung").slice(0, 7)).toEqual([
      "schnellVorlauf",
      "state.lastData | ergebnis",
      "renderCurrentMode | ergebnis",
      "realitaetsCheck.neuesErgebnis | ergebnis",
      "abbrechen",
      "PROFIL_FERTIG",
      "setStatus | ",
    ]);
  });

  it("gesperrt: kein Schlusstext, und die Meldung nennt den Grund, ersatzweise den allgemeinen", async () => {
    await mitErgebnis(ERGEBNIS({ blockedReason: "blocked.apiError", meta: { mode: "blocked" } }));
    expect(h.spur.some((z) => z.startsWith("schlusstext"))).toBe(false);
    expect(h.spur.slice(h.spur.findIndex((z) => z.startsWith("scrollTo")) + 1)).toEqual([
      'logClientError | Fehler:blocked.apiError | {"phase":"analyse-blockiert","durationMs":3600,"requestId":"2","traceId":"spur-1","wakeLock":"wach"}',
      'logTelemetry | analyze-success | {"durationMs":3600,"versuche":1,"timings":{"prepareImageMs":100,"enqueueMs":500,"totalMs":3600,"renderMs":20},"meta":{"mode":"blocked","lang":"de","queue":true}}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
    h.spur.length = 0;
    await mitErgebnis(ERGEBNIS({ meta: { mode: "blocked" } }));
    expect(h.spur.some((z) => z.startsWith("logClientError | Fehler:blocked.generic"))).toBe(true);
  });

  it("ohne Profile und ohne Angaben zur Art: gezeigt, ohne Schlusstext und ohne Enthuellung", async () => {
    h.plan.liveGelaufen = true;
    await mitErgebnis({ exif: { make: "Server" } });
    expect(h.spur.some((z) => z.startsWith("schlusstext"))).toBe(false);
    expect(h.spur).not.toContain("starteEnthuellung");
    expect(state.lastData).toEqual({
      exif: { make: "Server", gpsLatitude: 48, gpsLongitude: 16, dateTimeOriginal: "2026-06-01" },
    });
    expect(h.spur.find((z) => z.startsWith("logTelemetry"))).toContain('"meta":{"lang":"de","queue":true}');
  });

  it("ein Ausgang ohne Ergebnis und ohne Fehler: Meldung statt leerem Bildschirm", async () => {
    h.plan.abfrage = nach(3000, {});
    const lauf = analysiere();
    elements.facts.innerHTML = "KARTE";
    await lauf;
    expect(nachSchritt("markiereErgebnisZustellung")).toEqual([
      "abbrechen",
      "realitaetsCheck.zuruecksetzen",
      "state.lastData | null",
      "setStatus | T(error.queueFailed) | spur-1 | error.queueFailed",
      'logClientError | Fehler:error.queueFailed | {"phase":"ergebnis-leer","wakeLock":"wach","traceId":"spur-1","requestId":"2"}',
      "state.isAnalyzing | false",
      "state.uploadLaeuft | false",
      "releaseWakeLock",
    ]);
    expect(elements.facts.innerHTML).toBe("");
  });

  it("der Fokus geht nach 300 ms auf das Ergebnis — nur, wenn ihn niemand bewegt hat", async () => {
    await analysiere();
    await vi.advanceTimersByTimeAsync(290);
    expect(document.activeElement.id).toBe("anderswo");
    await vi.advanceTimersByTimeAsync(20);
    expect(document.activeElement.id).toBe("resultsPanel");
    await analysiere();
    document.getElementById("website").focus();
    await vi.advanceTimersByTimeAsync(400);
    expect(document.activeElement.id).toBe("website");
  });

  it("verschwindet das Element mit dem Fokus, geht er trotzdem auf das Ergebnis — ohne die Seite zu verschieben", async () => {
    const fokus = vi.spyOn(elements.resultsPanel, "focus");
    await analysiere();
    document.activeElement.blur();
    expect(document.activeElement).toBe(document.body);
    await vi.advanceTimersByTimeAsync(310);
    expect(document.activeElement.id).toBe("resultsPanel");
    expect(fokus.mock.calls).toEqual([[{ preventScroll: true }]]);
    fokus.mockRestore();
  });

  it("das Zeigen wartet auf den restlichen Live-Text", async () => {
    let getippt;
    h.plan.vorlauf = () => new Promise((r) => (getippt = r));
    const lauf = api.analyzeImage();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.spur.at(-1)).toBe("schnellVorlauf");
    getippt();
    await lauf;
    expect(h.spur.some((z) => z.startsWith("renderCurrentMode"))).toBe(true);
  });
});
