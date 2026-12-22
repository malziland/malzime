/* Tests für handle-enqueue.js — Annahme-Endpoint der Queue-Architektur.
   Die externen Module (Counter, Storage, Cloud Tasks, Jobs) sind gemockt;
   getestet wird die Validierungs-Logik und der Annahme-Ablauf des Handlers. */

/* Der Einstellungssatz als Kulisse: Dieser Test prueft etwas anderes, braucht
   aber Betriebswerte in der Kette. Was OHNE Satz passiert, prueft
   ohne-einstellungssatz.test.js — an EINER Stelle, fuer alle Wege. */
/* geltendeWerte als Jest-Attrappe, damit einzelne Faelle den Satz entziehen
   koennen — der Standardmock liefert eine normale Funktion. */
jest.mock("../betriebsprofil", () => {
  const m = require("../test-satz").betriebsprofilMock();
  return { ...m, geltendeWerte: jest.fn(m.geltendeWerte) };
});
const betriebsprofil = require("../betriebsprofil");

jest.mock("../counter", () => ({
  getMaintenanceStatus: jest.fn(),
  checkAndIncrement: jest.fn(),
  limitGemeldet: jest.fn(() => Promise.resolve()),
  releaseHourlySlot: jest.fn(() => Promise.resolve()),
}));
jest.mock("../middleware", () => ({
  getClientIp: jest.fn(() => "1.2.3.4"),
  checkRateLimit: jest.fn(() => true),
}));
jest.mock("../jobs", () => ({
  createJob: jest.fn(),
  failJob: jest.fn(),
  countQueuedJobs: jest.fn(() => Promise.resolve(0)),
  /* ZWEITE STUFE der Einlassgrenze. Diese drei fehlten zuerst — die Tests
     liefen dadurch NICHT durch die neue Pruefung, sondern in ihren
     Notfallpfad, und meldeten trotzdem gruen. Ein Mock, der eine Funktion
     nicht kennt, prueft den Weg dahinter nicht. */
  platzBestaetigen: jest.fn(async () => true),
  getJob: jest.fn(async (id) => ({ id, status: "queued", createdAt: Date.now() })),
  abandonJob: jest.fn(async () => true),
  alsEingereihtMarkieren: jest.fn(async () => {}),
  meldeGescheiterteAnalyse: jest.fn(),
}));
/* OHNE DIESE ZWEI scheiterte die Ermittlung der Einlassgrenze still (echtes
   Firestore nicht erreichbar), der Code fiel in seinen Notfallpfad, und die
   Vorpruefung wurde nie erreicht — der Test meldete 200 statt 429 und ich
   suchte den Fehler im Produktivcode. */
jest.mock("../feature-flags", () => ({
  getFeatureFlags: jest.fn(async () => ({ useGemesseneDauer: false })),
}));
jest.mock("../durchsatz", () => ({
  dauerJeAnalyse: jest.fn(async () => ({ sekunden: 65, gemessen: false, frisch: false })),
}));
jest.mock("../queue-storage", () => ({
  neuerBildPfad: jest.fn(),
  storeImage: jest.fn(),
  deleteImage: jest.fn(),
}));
jest.mock("../cloud-tasks", () => ({
  enqueueJob: jest.fn(),
}));
jest.mock("../notify", () => ({
  notifyLimitReached: jest.fn(() => Promise.resolve()),
}));
/* Die Zaehlung der Abweisungen prueft abweisungen-zaehlen.test.js; hier stumm. */
jest.mock("../statistik", () => ({ zaehleAbweisung: jest.fn(async () => {}) }));

const { handleEnqueue, detectImageType } = require("../handle-enqueue");
const counter = require("../counter");
const middleware = require("../middleware");
const jobs = require("../jobs");
const storage = require("../queue-storage");
const tasks = require("../cloud-tasks");
const { zeileAlsText } = require("./hilfen/als-text");

const VALID_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);

const SECRETS = {
  ntfyUrl: { value: () => "url" },
  ntfyTopic: { value: () => "topic" },
  adminSecret: { value: () => "secret" },
};

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    setHeader(key, value) {
      this.headers[key] = value;
    },
  };
}

function jsonReq(bodyOverrides = {}) {
  return {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://malzi.me" },
    body: {
      imageBase64: VALID_JPEG.toString("base64"),
      mimeType: "image/jpeg",
      lang: "de",
      ...bodyOverrides,
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  counter.getMaintenanceStatus.mockResolvedValue({ enabled: false, message: "" });
  counter.checkAndIncrement.mockResolvedValue({ allowed: true, justReached: false, count: 1, limit: 1500 });
  middleware.checkRateLimit.mockReturnValue(true);
  /* createJob liefert die jobId (Signatur unveraendert — siehe Abwaegung in jobs.js)



     */
  jobs.createJob.mockResolvedValue("job-abc");
  jobs.failJob.mockResolvedValue();
  /* Der Pfad steht fest, BEVOR gespeichert wird (PRIV-2026-10-03-28): Der
     Einlass legt erst den Auftrag mit diesem Pfad an und speichert dann. */
  storage.neuerBildPfad.mockReset().mockReturnValue("queue-uploads/test.jpg");
  storage.storeImage.mockResolvedValue("queue-uploads/test.jpg");
  storage.deleteImage.mockResolvedValue();
  tasks.enqueueJob.mockResolvedValue("projects/p/locations/l/queues/q/tasks/t");
  /* Reihenfolge-unabhaengig (01.10.2026, gefunden mit --randomize):
     clearAllMocks loescht nur die Aufrufe, nicht ein in einem Test gesetztes
     Verhalten. Eine dauerhaft werfende Warteschlangen-Zaehlung aus einem
     frueheren Test liess spaetere mit 429 statt 200 enden. */
  jobs.countQueuedJobs.mockReset().mockResolvedValue(0);
  jobs.platzBestaetigen.mockReset().mockResolvedValue(true);
  jobs.getJob.mockReset().mockImplementation(async (id) => ({ id, status: "queued", createdAt: Date.now() }));
  jobs.abandonJob.mockReset().mockResolvedValue(true);
  betriebsprofil.geltendeWerte
    .mockReset()
    .mockImplementation(require("../test-satz").betriebsprofilMock().geltendeWerte);
});

/* ── detectImageType (Magic Bytes) ───────────────────────────────── */

describe("detectImageType", () => {
  test("erkennt JPEG, PNG, GIF und WEBP", () => {
    expect(detectImageType(Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(20)]))).toBe("image/jpeg");
    expect(detectImageType(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)]))).toBe("image/png");
    expect(detectImageType(Buffer.concat([Buffer.from("GIF8"), Buffer.alloc(20)]))).toBe("image/gif");
    expect(detectImageType(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]))).toBe(
      "image/webp"
    );
  });

  test("lehnt zu kurze und unbekannte Buffer ab", () => {
    expect(detectImageType(Buffer.from([0xff, 0xd8]))).toBeNull();
    expect(detectImageType(Buffer.alloc(20))).toBeNull();
    expect(detectImageType(null)).toBeNull();
  });
});

/* ── Frühe Abweisungen ───────────────────────────────────────────── */

describe("handleEnqueue — Abweisungen", () => {
  test("nicht-POST → 405", async () => {
    const res = makeRes();
    await handleEnqueue({ method: "GET", headers: {} }, res, SECRETS);
    expect(res.statusCode).toBe(405);
  });

  test("Maintenance-Modus → 503", async () => {
    counter.getMaintenanceStatus.mockResolvedValue({ enabled: true, message: "Wartung" });
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(503);
    expect(res.body.maintenance).toBe(true);
  });

  test("Rate-Limit überschritten → 429", async () => {
    middleware.checkRateLimit.mockReturnValue(false);
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(429);
  });

  /* UX-2026-10-03-47: Der Browser zeigt je nach Grund einen anderen Text. Er
     erkennt die drei Faelle "zu viele Anfragen" am Rumpf: Die Sperre je
     Netzwerk-Adresse traegt KEIN Merkmal `blocked`, das Stundenlimit `limit`,
     die volle Warteschlange `queueFull`. Aendert sich einer dieser Ruempfe,
     zeigt der Browser den falschen Text — deshalb hier woertlich. */
  test("die drei Antworten 429 sind am Rumpf unterscheidbar", async () => {
    middleware.checkRateLimit.mockReturnValue(false);
    const adresse = makeRes();
    await handleEnqueue(jsonReq(), adresse, SECRETS);
    middleware.checkRateLimit.mockReturnValue(true);

    counter.checkAndIncrement.mockResolvedValue({ allowed: false, retryAfterSeconds: 120 });
    const stundenlimit = makeRes();
    await handleEnqueue(jsonReq(), stundenlimit, SECRETS);
    counter.checkAndIncrement.mockResolvedValue({ allowed: true, justReached: false, count: 1, limit: 1500 });

    jobs.countQueuedJobs.mockResolvedValue(100000);
    const schlange = makeRes();
    await handleEnqueue(jsonReq(), schlange, SECRETS);

    expect([adresse.statusCode, stundenlimit.statusCode, schlange.statusCode]).toEqual([429, 429, 429]);
    expect(adresse.body).toEqual({ error: "Rate limit exceeded" });
    expect(stundenlimit.body).toEqual({ blocked: "limit", retryAfterSeconds: 120, message: "Stundenlimit erreicht" });
    expect(schlange.body).toEqual({
      blocked: "queueFull",
      retryAfterSeconds: 300,
      message: "Gerade warten sehr viele Analysen — bitte in ein paar Minuten nochmal.",
    });
  });

  test("Honeypot ausgefüllt → 403", async () => {
    const res = makeRes();
    await handleEnqueue(jsonReq({ website: "spam" }), res, SECRETS);
    expect(res.statusCode).toBe(403);
    expect(jobs.createJob).not.toHaveBeenCalled();
  });

  test("fehlendes Bild → 400", async () => {
    const res = makeRes();
    await handleEnqueue(jsonReq({ imageBase64: undefined }), res, SECRETS);
    expect(res.statusCode).toBe(400);
  });

  test("ungültige Magic Bytes → 400", async () => {
    const res = makeRes();
    const bogus = Buffer.alloc(40).toString("base64");
    await handleEnqueue(jsonReq({ imageBase64: bogus }), res, SECRETS);
    expect(res.statusCode).toBe(400);
    expect(storage.storeImage).not.toHaveBeenCalled();
  });

  test("Stundenlimit erreicht → 429 blocked:limit, kein Job angelegt", async () => {
    counter.checkAndIncrement.mockResolvedValue({ allowed: false, retryAfterSeconds: 120 });
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(429);
    expect(res.body.blocked).toBe("limit");
    expect(jobs.createJob).not.toHaveBeenCalled();
  });
});

/* ── Erfolgsfall ─────────────────────────────────────────────────── */

describe("handleEnqueue — Erfolgsfall", () => {
  test("gültige Anfrage → 200 mit jobId, Bild gespeichert, Job eingereiht", async () => {
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(res.body.jobId).toBe("job-abc");
    /* PRIV-003: enqueue gibt zusätzlich ein Abhol-Ticket zurück. */
    expect(typeof res.body.resultToken).toBe("string");
    expect(res.body.resultToken.length).toBeGreaterThan(0);
    expect(storage.storeImage).toHaveBeenCalledTimes(1);
    expect(storage.storeImage).toHaveBeenCalledWith(expect.any(Buffer), "image/jpeg", "queue-uploads/test.jpg");
    /* Erst der Auftrag, dann das Foto. */
    expect(jobs.createJob.mock.invocationCallOrder[0]).toBeLessThan(storage.storeImage.mock.invocationCallOrder[0]);
    expect(jobs.createJob).toHaveBeenCalledWith(
      expect.objectContaining({
        lang: "de",
        imagePath: "queue-uploads/test.jpg",
        exif: {},
      })
    );
    expect(tasks.enqueueJob).toHaveBeenCalledWith("job-abc");
  });

  test("Kamera-EXIF (make/model) wird sanitisiert an den Job durchgereicht", async () => {
    const res = makeRes();
    await handleEnqueue(jsonReq({ exif: { make: "Apple", model: "iPhone 15", gps: "geheim" } }), res, SECRETS);
    expect(jobs.createJob).toHaveBeenCalledWith(
      expect.objectContaining({ exif: { make: "Apple", model: "iPhone 15" } })
    );
  });

  /* PRIV-2026-10-03-39: Die Zufallsnummer des Browsers kommt in der
     Antwort-Kopfzeile zurueck, geht aber nicht in den gespeicherten Auftrag. */
  test("gültige Trace-ID: in der Antwort-Kopfzeile, nicht im Auftrag", async () => {
    const res = makeRes();
    await handleEnqueue(jsonReq({ traceId: "abc123XYZ" }), res, SECRETS);
    expect(res.headers["X-Trace-Id"]).toBe("abc123XYZ");
    /* Erfolgsweg: Der Auftrag wird angelegt, mit Sprache und Bildpfad. */
    expect(jobs.createJob).toHaveBeenCalledTimes(1);
    const auftrag = jobs.createJob.mock.calls[0][0];
    expect(auftrag).toEqual(expect.objectContaining({ lang: "de", imagePath: expect.any(String) }));
    expect(auftrag).not.toHaveProperty("traceId");
    expect(JSON.stringify(auftrag)).not.toContain("abc123XYZ");
  });

  /* 27.09.2026: Der Auftrag und die Antwort an den Browser tragen die
     Vorgangskennung weiter (siehe oben) — das Log nicht. Auf dem Weg eines
     erfolgreichen Auftrags traegt keine Logzeile eine Kennung (Begruendung in
     handle-process-job.js, "AB HIER KEINE KENNUNG IM LOG"). Gesucht wird in
     ALLEN Ausgaben des Aufrufs, auch auf den Warnwegen, nach denen der
     Einlass weiterlaeuft. */
  test.each([
    ["Normalfall", () => {}, '"status":"ok"'],
    [
      "Einlassgrenze nicht ermittelbar",
      () => jobs.countQueuedJobs.mockRejectedValueOnce(new Error("zeitgrenze")),
      "einlassgrenze-nicht-ermittelbar",
    ],
    [
      "Platzbestaetigung gescheitert",
      /* Fehlertext mit Dokumentpfad samt jobId, wie Firestore ihn liefern kann. */
      () =>
        jobs.platzBestaetigen.mockRejectedValueOnce(
          Object.assign(new Error("No document to update: projects/p/databases/d/documents/jobs/job-abc"), {
            code: 5,
          })
        ),
      "platz-bestaetigung-fehlgeschlagen",
    ],
    [
      "Limit-Benachrichtigung gescheitert",
      () => {
        counter.checkAndIncrement.mockResolvedValueOnce({ allowed: true, justReached: true, count: 500, limit: 500 });
        /* Verzoegert ablehnen, damit die Warnung erst entsteht, wenn der
           Auftrag schon angelegt ist — sonst koennte eine jobId darin gar
           nicht auffallen. */
        require("../notify").notifyLimitReached.mockImplementationOnce(
          () => new Promise((_, ablehnen) => setTimeout(() => ablehnen(new Error("ntfy weg")), 5))
        );
      },
      "ntfy-error",
    ],
  ])("%s: keine Ausgabe traegt Vorgangs- oder Auftragskennung", async (_name, vorbereiten, erwarteteZeile) => {
    vorbereiten();
    const ausgaben = [];
    const spies = ["log", "warn", "error", "info"].map((art) =>
      jest.spyOn(console, art).mockImplementation((...a) => ausgaben.push(zeileAlsText(...a)))
    );
    const res = makeRes();
    await handleEnqueue(jsonReq({ traceId: "abc123XYZ" }), res, SECRETS);
    /* Nebenlaeufige Warnungen (Benachrichtigung) abwarten. */
    await new Promise((r) => setTimeout(r, 30));
    spies.forEach((s) => s.mockRestore());
    expect(res.statusCode).toBe(200);
    expect(res.body.jobId).toBe("job-abc");
    expect(ausgaben.join("\n")).toContain('"status":"ok"');
    /* Positivkontrolle: Der gepruefte Weg wurde wirklich durchlaufen. */
    expect(ausgaben.join("\n")).toContain(erwarteteZeile);
    expect(ausgaben.join("\n")).not.toContain("abc123XYZ");
    expect(ausgaben.join("\n")).not.toContain("job-abc");
  });
});

/* ── Stundenzähler: die Marke des Einlasses reist mit dem Auftrag ── */

describe("handleEnqueue — Marke des Stundenzählers (11.09.2026)", () => {
  test("Normalfall: der Auftrag trägt die Marke, ein Nachtrag ist nicht bestellt", async () => {
    counter.checkAndIncrement.mockResolvedValue({ allowed: true, count: 1, limit: 500, stempel: 1789000000000.25 });
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(jobs.createJob).toHaveBeenCalledWith(
      expect.objectContaining({ zaehlerStempel: 1789000000000.25, zaehlerNachtrag: false })
    );
  });

  test("Zähler ausgewichen, das Netz ließ ein: der Auftrag bestellt den Nachtrag", async () => {
    counter.checkAndIncrement.mockResolvedValue({
      allowed: true,
      count: 3,
      limit: 500,
      notbremse: true,
      stempel: 1789000000000.5,
      nachtragNoetig: true,
    });
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(jobs.createJob).toHaveBeenCalledWith(
      expect.objectContaining({ zaehlerStempel: 1789000000000.5, zaehlerNachtrag: true })
    );
  });

  test("scheitert das Ablegen, fällt genau der eigene Eintrag", async () => {
    counter.checkAndIncrement.mockResolvedValue({ allowed: true, count: 1, limit: 500, stempel: 1789000000000.75 });
    storage.storeImage.mockRejectedValue(new Error("gcs down"));
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(503);
    expect(counter.releaseHourlySlot).toHaveBeenCalledWith(1789000000000.75);
  });
});

/* ── Cloud-Tasks-Ausfall ─────────────────────────────────────────── */

describe("handleEnqueue — Cloud-Tasks-Ausfall", () => {
  test("schlägt enqueueJob fehl → 503, Job auf failed gesetzt, Bild gelöscht", async () => {
    tasks.enqueueJob.mockRejectedValue(new Error("tasks unavailable"));
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe("enqueue_failed");
    expect(jobs.failJob).toHaveBeenCalledWith("job-abc", "enqueue_failed");
    expect(storage.deleteImage).toHaveBeenCalledWith("queue-uploads/test.jpg");
  });
});

/* ── Storage-/Firestore-Ausfall nach gezogenem Stunden-Slot ──────── */

describe("handleEnqueue — Ausfall zwischen Slot und Task", () => {
  /* Seit PRIV-2026-10-03-28 legt der Einlass erst den Auftrag an und speichert
     dann das Foto. Scheitert das Speichern, gibt es den Auftrag schon: Er endet
     als gescheitert, und was der Speicher trotz Fehler geschrieben haben
     koennte, wird geloescht. */
  test("schlägt storeImage fehl → 503, Slot zurückgegeben, Auftrag gescheitert, Bild gelöscht", async () => {
    storage.storeImage.mockRejectedValue(new Error("gcs down"));
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe("store_failed");
    expect(counter.releaseHourlySlot).toHaveBeenCalledTimes(1);
    expect(jobs.failJob).toHaveBeenCalledWith("job-abc", "store_failed");
    expect(storage.deleteImage).toHaveBeenCalledWith("queue-uploads/test.jpg");
    expect(tasks.enqueueJob).not.toHaveBeenCalled();
  });

  test("schlägt createJob fehl → 503, Slot zurückgegeben, das Bild wird gar nicht erst gespeichert", async () => {
    jobs.createJob.mockRejectedValue(new Error("firestore blip"));
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe("store_failed");
    expect(counter.releaseHourlySlot).toHaveBeenCalledTimes(1);
    expect(storage.storeImage).not.toHaveBeenCalled();
    expect(storage.deleteImage).not.toHaveBeenCalled();
    expect(jobs.failJob).not.toHaveBeenCalled();
    expect(tasks.enqueueJob).not.toHaveBeenCalled();
  });
});

/* Befund W-03 (Gegenpruefung 01.10.2026): Scheitert das Einreihen, sieht das
   Kind "Die KI ist gerade ueberlastet". Wie bei enqueue_failed (jobs.failJob)
   kommt dann EINE Nachricht "Analyse gescheitert" — auch auf den zwei Wegen,
   auf denen es noch keinen Auftrag gibt. Eingabefehler (4xx) nicht. */
describe("handleEnqueue — Nachricht bei gescheitertem Einreihen", () => {
  /* Scheitert das Speichern, gibt es den Auftrag schon; seinen Uebergang auf
     "gescheitert" meldet jobs.js selbst (echte Module: foto-nach-absturz.test.js).
     Der Einlass meldet nur, wenn es keinen Auftrag gibt oder der Uebergang nicht
     gelang — so bleibt es bei genau einer Meldung. */
  test.each([
    ["Datenbank weg (kein Auftrag)", () => jobs.createJob.mockRejectedValue(new Error("firestore blip"))],
    [
      "Speicher weg, und der Auftrag laesst sich nicht auf gescheitert setzen",
      () => {
        storage.storeImage.mockRejectedValue(new Error("gcs down"));
        jobs.failJob.mockRejectedValue(new Error("firestore blip"));
      },
    ],
  ])("%s → genau eine Meldung store_failed vom Einlass", async (_fall, stoerung) => {
    stoerung();
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(503);
    expect(jobs.meldeGescheiterteAnalyse.mock.calls).toEqual([["store_failed"]]);
  });

  test("Speicher weg, ein anderer Versuch hat den Auftrag schon beendet → keine zweite Meldung", async () => {
    storage.storeImage.mockRejectedValue(new Error("gcs down"));
    jobs.failJob.mockResolvedValue(false);
    jobs.getJob.mockResolvedValue({ id: "job-abc", status: "failed", resultToken: "t" });
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(503);
    expect(jobs.meldeGescheiterteAnalyse).not.toHaveBeenCalled();
  });

  test("Speicher weg, und der Auftrag ist verschwunden → der Einlass meldet", async () => {
    storage.storeImage.mockRejectedValue(new Error("gcs down"));
    jobs.failJob.mockResolvedValue(false);
    jobs.getJob.mockResolvedValue(null);
    await handleEnqueue(jsonReq(), makeRes(), SECRETS);
    expect(jobs.meldeGescheiterteAnalyse.mock.calls).toEqual([["store_failed"]]);
  });

  test("Speicher weg → der Uebergang des Auftrags meldet, der Einlass nicht noch einmal", async () => {
    storage.storeImage.mockRejectedValue(new Error("gcs down"));
    jobs.failJob.mockResolvedValue(true);
    await handleEnqueue(jsonReq(), makeRes(), SECRETS);
    expect(jobs.failJob.mock.calls).toEqual([["job-abc", "store_failed"]]);
    expect(jobs.meldeGescheiterteAnalyse).not.toHaveBeenCalled();
  });

  test("unerwarteter Serverfehler (5xx) → eine Meldung enqueue_unerwartet", async () => {
    counter.checkAndIncrement.mockRejectedValue(new Error("unerwartet"));
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(jobs.meldeGescheiterteAnalyse.mock.calls).toEqual([["enqueue_unerwartet"]]);
  });

  test("Eingabefehler (400) → keine Meldung", async () => {
    const res = makeRes();
    await handleEnqueue(jsonReq({ imageBase64: undefined }), res, SECRETS);
    expect(res.statusCode).toBe(400);
    expect(jobs.meldeGescheiterteAnalyse).not.toHaveBeenCalled();
  });

  test("Erfolg → keine Meldung", async () => {
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(jobs.meldeGescheiterteAnalyse).not.toHaveBeenCalled();
  });
});

/* ══════════════════════════════════════════════════════════════════════
   Audit 2026-08-10 — SEC-002 und ARCH-001
   ══════════════════════════════════════════════════════════════════════ */

describe("SEC-002 — Größe aus der Kopfzeile", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    counter.getMaintenanceStatus.mockResolvedValue({ enabled: false });
    counter.checkAndIncrement.mockResolvedValue({ allowed: true, count: 1, limit: 500 });
    jobs.platzBestaetigen.mockResolvedValue(true);
    middleware.checkRateLimit.mockReturnValue(true);
  });

  test("übergroßer Rumpf wird mit 413 abgelehnt, bevor gezählt oder gespeichert wird", async () => {
    /* Die Laufzeit liest den Rumpf VORAB vollständig ein — gemessen rund
       170 MB Arbeitsspeicher je gleichzeitiger Anfrage bei 512 MiB Grenze.
       Die Prüfung weiter unten kommt dafür zu spät. */
    const req = jsonReq();
    req.headers["content-length"] = String(40 * 1024 * 1024); /* 40 MB */
    const res = makeRes();
    await handleEnqueue(req, res, SECRETS);

    expect(res.statusCode).toBe(413);
    expect(counter.checkAndIncrement).not.toHaveBeenCalled();
    expect(storage.storeImage).not.toHaveBeenCalled();
  });

  test("normale Größe geht durch (Positivkontrolle)", async () => {
    const req = jsonReq();
    req.headers["content-length"] = String(200 * 1024);
    jobs.createJob.mockResolvedValue({ id: "job-1", resultToken: "tok" });
    storage.neuerBildPfad.mockReturnValue("pfad.jpg");
    tasks.enqueueJob.mockResolvedValue();
    const res = makeRes();
    await handleEnqueue(req, res, SECRETS);

    expect(res.statusCode).not.toBe(413);
    expect(counter.checkAndIncrement).toHaveBeenCalled();
  });
});

describe("ARCH-001 — Warteschlangen-Tiefe", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    counter.getMaintenanceStatus.mockResolvedValue({ enabled: false });
    counter.checkAndIncrement.mockResolvedValue({ allowed: true, count: 1, limit: 500 });
    middleware.checkRateLimit.mockReturnValue(true);
    storage.neuerBildPfad.mockReturnValue("pfad.jpg");
    jobs.createJob.mockResolvedValue({ id: "job-1", resultToken: "tok" });
    tasks.enqueueJob.mockResolvedValue();
  });

  test("bei zu tiefer Warteschlange wird ehrlich abgelehnt — ohne Stunden-Platz zu verbrauchen", async () => {
    /* Ohne diese Bremse nimmt der Einlass Aufträge an, die den 30-Minuten-
       Deckel des Browsers garantiert überschreiten: Der Teilnehmer sieht einen
       Timeout, der Job läuft trotzdem und kostet Geld. */
    /* Die VORPRUEFUNG lehnt ab — bevor ein Bild gespeichert wird.
       Datenschutz: Ein Foto, das nie analysiert wird, soll nie auf unserem
       Speicher liegen. */
    /* Die Grenze wird aus der gemessenen Dauer gerechnet und ist im Test
       nicht zwingend warteschlangeTiefe. Ein absurd hoher Zaehlerstand liegt
       sicher darueber — geprueft wird die ABLEHNUNG, nicht die genaue Zahl. */
    jobs.countQueuedJobs.mockResolvedValue(99999);
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);

    expect(res.statusCode).toBe(429);
    expect(res.body.blocked).toBe("queueFull");
    expect(counter.checkAndIncrement).not.toHaveBeenCalled();
    expect(storage.storeImage).not.toHaveBeenCalled();
  });

  /* BEFUND 01.09.2026 (Runde 7, K-6): Der 503-Riegel fuer "kein
     Einstellungssatz" stand hinter `countQueuedJobs()` im selben try-Block.
     Wirft die Zaehlung — Zeitgrenze, Firestore-Stoerung —, wurde er
     uebersprungen: HTTP 200, Auftrag angelegt, Bild gespeichert. Und das fuer
     einen Auftrag, den ohne Satz niemand analysieren kann. Ein Foto, das nie
     analysiert wird, soll nie auf unserem Speicher liegen. */
  test("ohne Einstellungssatz haelt der Riegel auch dann, wenn die Zaehlung wirft", async () => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    betriebsprofil.geltendeWerte.mockResolvedValue({ werte: null, grund: "kein Satz" });
    jobs.countQueuedJobs.mockRejectedValue(new Error("DEADLINE_EXCEEDED"));
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    console.log.mockRestore();

    expect(res.statusCode).toBe(503);
    expect(res.body.blocked).toBe("configMissing");
    /* Kein Bild, kein Auftrag — nichts, was hinterher aufzuraeumen waere. */
    expect(storage.storeImage).not.toHaveBeenCalled();
    expect(jobs.createJob).not.toHaveBeenCalled();
    betriebsprofil.geltendeWerte.mockReset();
    const { betriebsprofilMock } = require("../test-satz");
    betriebsprofil.geltendeWerte.mockImplementation(betriebsprofilMock().geltendeWerte);
  });

  test("knapp unter der Grenze geht durch (Positivkontrolle)", async () => {
    jobs.countQueuedJobs.mockResolvedValue(0);
    jobs.platzBestaetigen.mockResolvedValue(true);
    ({});
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);

    expect(res.body && res.body.blocked).not.toBe("queueFull");
    expect(counter.checkAndIncrement).toHaveBeenCalled();
  });

  test("klemmt die Abfrage, wird angenommen statt blockiert (fail-open)", async () => {
    /* Eine Kapazitätsbremse darf nie zum Ausfall eskalieren. */
    jobs.platzBestaetigen.mockRejectedValue(new Error("Firestore weg"));
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);

    expect(res.body && res.body.blocked).not.toBe("queueFull");
    expect(counter.checkAndIncrement).toHaveBeenCalled();
  });
});

/* ══════════════════════════════════════════════════════════════════════
   TEST-002 (Audit 2026-08-10) — mit v2.10.0 verlorene Zusicherungen.

   Der Abbau des synchronen Pfads hat `index.test.js` (595 Zeilen) ersatzlos
   entfernt. Ein Teil der dortigen Prüfungen betraf aber Verhalten, das in
   handle-enqueue.js UNVERÄNDERT weiterlebt: Zeichensatz-Prüfung des Base64,
   413-Grenze, MIME-Liste, 100-Zeichen-Kappung der EXIF-Werte und die
   Reihenfolge „Honeypot vor Zähler". Suchbefehle über den gesamten übrigen
   Testbestand ergaben für jede dieser Zusicherungen null Treffer — sie sind
   hier nachgezogen.
   ══════════════════════════════════════════════════════════════════════ */

describe("TEST-002 — nachgezogene Upload-Prüfungen", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    counter.getMaintenanceStatus.mockResolvedValue({ enabled: false });
    counter.checkAndIncrement.mockResolvedValue({ allowed: true, count: 1, limit: 500 });
    jobs.platzBestaetigen.mockResolvedValue(true);
    jobs.createJob.mockResolvedValue({ id: "job-1", resultToken: "tok" });
    middleware.checkRateLimit.mockReturnValue(true);
    storage.neuerBildPfad.mockReturnValue("pfad.jpg");
    tasks.enqueueJob.mockResolvedValue();
  });

  test("Base64 mit Fremdzeichen → 400, nichts wird gezählt", async () => {
    const req = jsonReq({ imageBase64: "<script>alert(1)</script>" });
    const res = makeRes();
    await handleEnqueue(req, res, SECRETS);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe("Invalid image data");
    expect(counter.checkAndIncrement).not.toHaveBeenCalled();
  });

  test("überlanges Base64 → 413", async () => {
    const req = jsonReq({ imageBase64: "A".repeat(40 * 1024 * 1024) });
    const res = makeRes();
    await handleEnqueue(req, res, SECRETS);
    expect(res.statusCode).toBe(413);
    expect(res.body.error).toBe("File too large");
  });

  test("nicht erlaubter MIME-Typ → 400", async () => {
    const req = jsonReq({ mimeType: "image/tiff" });
    const res = makeRes();
    await handleEnqueue(req, res, SECRETS);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain("Invalid file type");
  });

  /* SEC-2026-08-12-19: Der erkannte Typ wurde nur auf "irgendein Bild" geprüft
     und dann verworfen — die Behauptung des Aufrufers reiste ungeprüft weiter,
     bis in die Daten-URL an die KI. */
  test("GIF-Bytes mit der Behauptung image/jpeg → 400, nichts wird gezählt", async () => {
    const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(20)]);
    const req = jsonReq({ imageBase64: gif.toString("base64"), mimeType: "image/jpeg" });
    const res = makeRes();
    await handleEnqueue(req, res, SECRETS);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain("Invalid file type");
    expect(counter.checkAndIncrement).not.toHaveBeenCalled();
    expect(storage.storeImage).not.toHaveBeenCalled();
  });

  test("PNG-Bytes mit der Behauptung image/webp → 400", async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)]);
    const req = jsonReq({ imageBase64: png.toString("base64"), mimeType: "image/webp" });
    const res = makeRes();
    await handleEnqueue(req, res, SECRETS);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain("Invalid file type");
  });

  test("Gegenprobe: passt der Typ zu den Bytes, läuft es durch", async () => {
    /* Ohne diese Probe wäre auch eine Prüfung grün, die ALLES ablehnt — und der
       eigene Upload-Weg wäre tot, ohne dass ein Test es bemerkt. */
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)]);
    const req = jsonReq({ imageBase64: png.toString("base64"), mimeType: "image/png" });
    const res = makeRes();
    await handleEnqueue(req, res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(storage.storeImage).toHaveBeenCalled();
  });

  test("EXIF-Werte werden auf 100 Zeichen gekappt (SEC-006 aus dem Juni-Audit)", async () => {
    const req = jsonReq({ exif: { make: "M".repeat(500), model: "X".repeat(500) } });
    const res = makeRes();
    await handleEnqueue(req, res, SECRETS);
    const uebergeben = jobs.createJob.mock.calls[0][0].exif;
    expect(uebergeben.make).toHaveLength(100);
    expect(uebergeben.model).toHaveLength(100);
  });

  test("Honeypot läuft VOR dem Zähler — ein Bot verbraucht kein Budget", async () => {
    /* Bräche die Reihenfolge, verbrennt jeder Bot-Aufruf einen Platz des
       Stundenlimits. Ein einziger Scanner-Lauf könnte damit ein
       Workshop-Kontingent leeren, bevor die erste Klasse hochlädt. */
    const req = jsonReq({ website: "ich-bin-ein-bot" });
    const res = makeRes();
    await handleEnqueue(req, res, SECRETS);
    expect(res.statusCode).toBe(403);
    expect(counter.checkAndIncrement).not.toHaveBeenCalled();
    expect(storage.storeImage).not.toHaveBeenCalled();
  });
});

describe("Einlassgrenze, zweite Stufe (BUG-2026-08-30-14)", () => {
  /* Die atomare Reservierung fängt den Normalbetrieb ab. Unter echtem Andrang
   * scheitert sie an einer Firestore-Eigenschaft — ein einzelnes Dokument
   * verträgt etwa einen Schreibvorgang pro Sekunde, und bei 170 gleichzeitigen
   * Anfragen wirft die Datenbank ABORTED. Im Simulator geschah das 167 Mal,
   * und die Notbremse ließ alle durch: 177 Wartende bei Grenze 155.
   *
   * Die zweite Stufe zählt nur und kennt deshalb keine Kollisionen. Sie ist
   * der Grund, warum die Grenze jetzt hält — und sie war bis zu diesem Test
   * im Zusammenspiel ungeprüft. */
  beforeEach(() => {
    jest.clearAllMocks();
    counter.checkAndIncrement.mockResolvedValue({ allowed: true, count: 1, limit: 500 });
    middleware.checkRateLimit.mockReturnValue(true);
    storage.neuerBildPfad.mockReturnValue("pfad.jpg");
    jobs.createJob.mockResolvedValue("job-abc");
    /* Die zweite Stufe laeuft bei JEDEM Upload (DOC-2026-09-01-04: eine
       80-%-Schwelle stand hier nur im Kommentar, nie im Code). */
    jobs.getJob.mockResolvedValue({ id: "job-abc", status: "queued", createdAt: Date.now() });
    tasks.enqueueJob.mockResolvedValue();
  });

  test("zu spät gekommen: der Auftrag wird zurückgenommen, nicht durchgelassen", async () => {
    jobs.platzBestaetigen.mockResolvedValue(false);
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);

    expect(res.statusCode).toBe(429);
    expect(res.body.blocked).toBe("queueFull");
    /* Und es bleibt nichts liegen: */
    /* Mit der Marke "einlass": Er zaehlt als Abweisung, nicht als in der
       Schlange verworfen (statistik.js). */
    expect(jobs.abandonJob).toHaveBeenCalledWith("job-abc", "einlass");
    expect(storage.deleteImage).toHaveBeenCalledWith("pfad.jpg");
    expect(counter.releaseHourlySlot).toHaveBeenCalled();
    /* Vor allem: Der Auftrag wird NICHT in die Verarbeitung geschickt. */
    expect(tasks.enqueueJob).not.toHaveBeenCalled();
  });

  test("rechtzeitig: der Auftrag läuft normal weiter", async () => {
    jobs.platzBestaetigen.mockResolvedValue(true);
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);

    expect(res.statusCode).toBe(200);
    expect(tasks.enqueueJob).toHaveBeenCalledWith("job-abc");
    expect(jobs.abandonJob).not.toHaveBeenCalled();
  });

  test("die Stufe wird WIRKLICH durchlaufen — nicht stillschweigend übersprungen", async () => {
    /* Der Riegel gegen den blinden Fleck von vorhin: Fehlte getJob im Mock,
       lief der Code in seinen Notfallpfad und der Test blieb grün, ohne die
       Prüfung je berührt zu haben. */
    jobs.platzBestaetigen.mockResolvedValue(true);
    await handleEnqueue(jsonReq(), makeRes(), SECRETS);
    expect(jobs.platzBestaetigen).toHaveBeenCalled();
    expect(jobs.getJob).toHaveBeenCalledWith("job-abc");
  });

  test("bei einem Fehler in der Stufe wird eingelassen, nicht blockiert", async () => {
    /* Fail-open: Eine Kapazitätsbremse darf nie zum Totalausfall werden.
       Der Fehler geht laut ins Protokoll, der Nutzer bekommt seine Analyse. */
    const fehler = [];
    jest.spyOn(console, "error").mockImplementation((z) => fehler.push(String(z)));
    jobs.platzBestaetigen.mockRejectedValue(new Error("Firestore weg"));
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);

    expect(res.statusCode).toBe(200);
    expect(fehler.join(" ")).toContain("platz-bestaetigung-fehlgeschlagen");
    jest.restoreAllMocks();
  });
});

/* STRUCT-2026-10-03-36: Vier Wege des Einlasses betrat bis dahin kein Test
   (Abdeckungslauf des Audits vom 03.10.2026). Jeder ist ein Riegel oder eine
   Ausnahme von einer Regel — still ausgebaut, bliebe alles gruen. */
describe("STRUCT-2026-10-03-36 — vier bisher ungepruefte Wege", () => {
  const satz = () => require("../test-satz").betriebsprofilMock().geltendeWerte();

  test("der Einstellungssatz verschwindet zwischen den zwei Riegeln: 503 mit Text, nichts angelegt", async () => {
    /* Erster Zugriff (Riegel vor der Ratenbegrenzung): Satz da. Zweiter
       (Einlassgrenze): kein Satz mehr — die Einlassgrenze ist dann null. */
    betriebsprofil.geltendeWerte
      .mockReset()
      .mockImplementationOnce(satz)
      .mockResolvedValue({ werte: null, quelle: "fehlt", profil: null, grund: "kein Dokument" });
    const res = makeRes();

    await handleEnqueue(jsonReq(), res, SECRETS);

    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual({
      blocked: "configMissing",
      retryAfterSeconds: 300,
      message: "Bei uns stimmt gerade eine Einstellung nicht — bitte in ein paar Minuten nochmal.",
    });
    expect(jobs.countQueuedJobs).not.toHaveBeenCalled();
    expect(counter.checkAndIncrement).not.toHaveBeenCalled();
    expect(jobs.createJob).not.toHaveBeenCalled();
    expect(storage.storeImage).not.toHaveBeenCalled();
  });

  test("die Einlassgrenze ist nicht ermittelbar: die zweite Stufe wird uebersprungen — ohne Fehlerzeile", async () => {
    /* Der zweite Zugriff auf den Satz scheitert ganz: Die Grenze bleibt
       unbekannt. Das ist kein Fehler der Platzbestaetigung und darf nicht als
       einer im Protokoll stehen, sonst geht der echte im Rauschen unter. */
    betriebsprofil.geltendeWerte.mockReset().mockImplementationOnce(satz).mockRejectedValueOnce(new Error("weg"));
    betriebsprofil.geltendeWerte.mockImplementation(satz);
    const fehler = jest.spyOn(console, "error").mockImplementation(() => {});
    const res = makeRes();

    await handleEnqueue(jsonReq(), res, SECRETS);

    expect(res.statusCode).toBe(200);
    expect(jobs.getJob).not.toHaveBeenCalled();
    expect(jobs.platzBestaetigen).not.toHaveBeenCalled();
    expect(tasks.enqueueJob).toHaveBeenCalledWith("job-abc");
    expect(fehler).not.toHaveBeenCalled();
    fehler.mockRestore();
  });

  test("meldet die Rumpf-Verarbeitung eine Datei ueber der Grenze, haelt der Einlass selbst dagegen: 413", async () => {
    /* Zwei Riegel liegen davor (Base64-Laenge, Grenze der Multipart-Lesung).
       Dieser dritte prueft die gemeldete Groesse selbst — erreichbar nur, wenn
       die beiden davor nachgeben. Deshalb hier mit nachgestellter Lesung. */
    const { MAX_UPLOAD_BYTES } = require("../config");
    let einlass;
    jest.isolateModules(() => {
      jest.doMock("../upload", () => ({
        parseJsonBody: () => null,
        parseMultipart: async () => ({
          fields: {},
          file: { buffer: VALID_JPEG, mimeType: "image/jpeg", filename: "x.jpg", size: MAX_UPLOAD_BYTES + 1 },
        }),
      }));
      einlass = require("../handle-enqueue").handleEnqueue;
    });
    jest.dontMock("../upload");
    const res = makeRes();

    await einlass({ method: "POST", headers: { "content-type": "multipart/form-data; boundary=x" } }, res, SECRETS);

    expect(res.statusCode).toBe(413);
    expect(res.body).toEqual({ error: "File too large" });
  });

  test("genau auf der Grenze geht dieselbe Meldung durch (Grenze einschliesslich)", async () => {
    const { MAX_UPLOAD_BYTES } = require("../config");
    let einlass;
    jest.isolateModules(() => {
      jest.doMock("../upload", () => ({
        parseJsonBody: () => null,
        parseMultipart: async () => ({
          fields: {},
          file: { buffer: VALID_JPEG, mimeType: "image/jpeg", filename: "x.jpg", size: MAX_UPLOAD_BYTES },
        }),
      }));
      einlass = require("../handle-enqueue").handleEnqueue;
    });
    jest.dontMock("../upload");
    const res = makeRes();

    await einlass({ method: "POST", headers: { "content-type": "multipart/form-data; boundary=x" } }, res, SECRETS);

    expect(res.statusCode).toBe(200);
  });

  test("ein Eingabefehler der Rumpf-Verarbeitung (4xx) bekommt seinen Status — und loest keine Meldung aus", async () => {
    /* Weder JSON noch Multipart: Die Rumpf-Verarbeitung wirft 400. Der
       Fangblock gibt den Status weiter; "Analyse gescheitert" meldet er nur
       bei Serverfehlern (5xx), sonst koennte jeder von aussen Nachrichten
       ausloesen. */
    const res = makeRes();

    await handleEnqueue({ method: "POST", headers: { "content-type": "text/plain" }, body: "x" }, res, SECRETS);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Enqueue failed", code: "unsupported_content_type" });
    expect(jobs.meldeGescheiterteAnalyse).not.toHaveBeenCalled();
    expect(counter.checkAndIncrement).not.toHaveBeenCalled();
  });
});

/* 07.10.2026: Die Nachricht "Stundenlimit erreicht" ist das Signal fuer den
   Boost. Sie lief neben der Antwort her und konnte ausbleiben, sobald die
   Antwort draussen war. Jetzt wartet der Einlass auf sie — hoechstens zwei
   Sekunden, und nur bei der einen Anfrage, die das Limit erreicht. */
describe("Nachricht „Stundenlimit erreicht“ wird abgewartet", () => {
  const notify = require("../notify");
  const erreicht = { allowed: true, justReached: true, count: 500, limit: 500 };

  afterEach(() => {
    jest.useRealTimers();
  });

  test("die Antwort geht erst hinaus, wenn die Nachricht versandt ist", async () => {
    counter.checkAndIncrement.mockResolvedValueOnce(erreicht);
    let versandt = false;
    notify.notifyLimitReached.mockImplementationOnce(
      () =>
        new Promise((fertig) =>
          setTimeout(() => {
            versandt = true;
            fertig();
          }, 40)
        )
    );
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(notify.notifyLimitReached).toHaveBeenCalledWith(expect.objectContaining({ count: 500, limit: 500 }));
    expect(versandt).toBe(true);
  });

  test("antwortet der Benachrichtigungsdienst nicht, geht es nach zwei Sekunden trotzdem weiter", async () => {
    jest.useFakeTimers();
    counter.checkAndIncrement.mockResolvedValueOnce(erreicht);
    notify.notifyLimitReached.mockImplementationOnce(() => new Promise(() => {}));
    const res = makeRes();
    let fertig = false;
    const lauf = handleEnqueue(jsonReq(), res, SECRETS).then(() => {
      fertig = true;
    });
    await jest.advanceTimersByTimeAsync(1900);
    expect(fertig).toBe(false);
    await jest.advanceTimersByTimeAsync(200);
    await lauf;
    expect(res.statusCode).toBe(200);
    expect(res.body.jobId).toBe("job-abc");
  });

  /* P5-K05: Erst der gelungene Versand gilt als gemeldet. */
  test.each([
    ["gelungen (kein Rueckgabewert)", async () => undefined, 1],
    ["gelungen (true)", async () => true, 1],
    ["nicht angekommen (false)", async () => false, 0],
    ["Fehler", async () => Promise.reject(new Error("weg")), 0],
  ])("Versand %s, auch bei einer Abweisung", async (_name, versand, vermerke) => {
    counter.limitGemeldet.mockClear();
    counter.checkAndIncrement.mockResolvedValueOnce({ ...erreicht, allowed: false, retryAfterSeconds: 60 });
    notify.notifyLimitReached.mockImplementationOnce(versand);
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(429);
    expect(notify.notifyLimitReached).toHaveBeenCalledTimes(1);
    expect(counter.limitGemeldet.mock.calls).toEqual(Array(vermerke).fill([500]));
  });

  test("ohne erreichtes Limit wartet der Einlass auf nichts (Erfolgsweg)", async () => {
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(notify.notifyLimitReached).not.toHaveBeenCalled();
  });
});

/* ── DASSELBE FOTO NUR EINMAL (17.12.2026) ──────────────────────────────
   Der Browser wiederholt ein abgerissenes Hochladen mit derselben Zahl
   `einreichung`. Kam der erste Versuch doch an, darf weder ein zweiter
   Auftrag entstehen noch ein zweiter Platz im Stundenlimit gezaehlt werden. */
describe("Wiederholung desselben Fotos", () => {
  const { auftragsNummerFuer } = require("../einreichung");
  const statistik = require("../statistik");
  const EINREICHUNG = "3f2b9c1e-8a4d-4c6e-9b7a-1d2e3f4a5b6c";
  const NUMMER = auftragsNummerFuer(EINREICHUNG);

  beforeEach(() => {
    jobs.getJob.mockImplementation(async () => null);
  });
  /* clearAllMocks setzt Implementierungen nicht zurueck: ohne das hier saehe
     jeder spaetere Test (zufaellige Reihenfolge) einen leeren getJob. */
  afterEach(() => {
    jobs.getJob.mockImplementation(async (id) => ({ id, status: "queued", createdAt: Date.now() }));
  });

  test("die Nummer ist fest, hat das Format der Statusabfrage und haengt an der Zahl", () => {
    expect(NUMMER).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(auftragsNummerFuer(EINREICHUNG)).toBe(NUMMER);
    expect(auftragsNummerFuer("3f2b9c1e-8a4d-4c6e-9b7a-1d2e3f4a5b6d")).not.toBe(NUMMER);
  });

  test("erster Versuch: legt den Auftrag unter der abgeleiteten Nummer an (Erfolgsweg)", async () => {
    const res = makeRes();
    await handleEnqueue(jsonReq({ einreichung: EINREICHUNG }), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ jobId: NUMMER }));
    expect(counter.checkAndIncrement).toHaveBeenCalledTimes(1);
    expect(storage.storeImage).toHaveBeenCalledTimes(1);
    expect(tasks.enqueueJob).toHaveBeenCalledTimes(1);
    /* erst NACH dem Einreihen vermerkt (Abnahme 17.12.2026, Befund 3) */
    expect(jobs.alsEingereihtMarkieren).toHaveBeenCalledWith(tasks.enqueueJob.mock.calls[0][0]);
    expect(tasks.enqueueJob.mock.invocationCallOrder[0]).toBeLessThan(
      jobs.alsEingereihtMarkieren.mock.invocationCallOrder[0]
    );
  });

  test("Einreihen scheitert: kein Vermerk als eingereiht", async () => {
    tasks.enqueueJob.mockRejectedValueOnce(new Error("tasks down"));
    const res = makeRes();
    await handleEnqueue(jsonReq({ einreichung: EINREICHUNG }), res, SECRETS);
    expect(res.statusCode).toBe(503);
    expect(jobs.alsEingereihtMarkieren).not.toHaveBeenCalled();
  });

  /* Bis 21.12.2026 beendete die Wiederholung einen solchen Auftrag nach 60 s
     (ohne Foto und Platz freizugeben, P2-K01) und gab davor ein Ticket fuer
     einen Auftrag heraus, den niemand einreihte (P2-K04). Jetzt fuehrt sie ihn
     zu Ende. Mit echten Modulen: einlass-wiederholung-echt.test.js. */
  test.each([
    ["eben erst angelegt", 0],
    ["ueber die Laufzeitgrenze des ersten Versuchs hinaus", 61 * 1000],
  ])("Wiederholung, Auftrag nie eingereiht, %s: sie reiht ihn selbst ein", async (_name, alterMs) => {
    jobs.getJob.mockImplementation(async (id) => ({
      id,
      status: "queued",
      resultToken: "ticket-1",
      imagePath: "queue-uploads/des-ersten.jpg",
      createdAt: Date.now() - alterMs,
    }));
    const res = makeRes();
    await handleEnqueue(jsonReq({ einreichung: EINREICHUNG }), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ jobId: NUMMER, resultToken: "ticket-1" });
    expect(storage.storeImage).toHaveBeenCalledWith(expect.any(Buffer), "image/jpeg", "queue-uploads/des-ersten.jpg");
    expect(tasks.enqueueJob).toHaveBeenCalledWith(NUMMER);
    expect(jobs.alsEingereihtMarkieren).toHaveBeenCalledWith(NUMMER);
    expect(jobs.abandonJob).not.toHaveBeenCalled();
    expect(jobs.createJob).not.toHaveBeenCalled();
    expect(counter.checkAndIncrement).not.toHaveBeenCalled();
    expect(statistik.zaehleAbweisung).not.toHaveBeenCalled();
  });

  test("der Vermerk haelt den Einlass hoechstens VERMERK_HOECHSTENS_MS auf (Fund b)", async () => {
    const einreichung = require("../einreichung");
    jest.useFakeTimers();
    try {
      jobs.alsEingereihtMarkieren.mockImplementationOnce(() => new Promise(() => {})); /* Firestore haengt */
      let fertig = false;
      const lauf = einreichung.alsEingereihtMarkieren("x").then(() => (fertig = true));
      await jest.advanceTimersByTimeAsync(einreichung.VERMERK_HOECHSTENS_MS - 1);
      expect(fertig).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await lauf;
      expect(fertig).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test("Wiederholung, Auftrag eingereiht und alt: derselbe Auftrag zurueck", async () => {
    jobs.getJob.mockImplementation(async (id) => ({
      id,
      status: "queued",
      resultToken: "ticket-1",
      createdAt: Date.now() - 10 * 60 * 1000,
      eingereihtAm: Date.now() - 10 * 60 * 1000,
    }));
    const res = makeRes();
    await handleEnqueue(jsonReq({ einreichung: EINREICHUNG }), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ jobId: NUMMER, resultToken: "ticket-1" });
  });

  test("Wiederholung nach Abweisung wegen voller Warteschlange: dieselbe Meldung wie beim ersten Versuch", async () => {
    jobs.getJob.mockImplementation(async (id) => ({
      id,
      status: "abandoned",
      abbruchArt: "einlass",
      resultToken: "ticket-1",
    }));
    const res = makeRes();
    await handleEnqueue(jsonReq({ einreichung: EINREICHUNG }), res, SECRETS);
    expect(res.statusCode).toBe(429);
    expect(res.body.blocked).toBe("queueFull");
    expect(counter.checkAndIncrement).not.toHaveBeenCalled();
    expect(statistik.zaehleAbweisung).not.toHaveBeenCalled();
  });

  test("Wiederholung, Auftrag wartet schon: derselbe Auftrag zurueck, nichts neu gezaehlt oder angelegt", async () => {
    const jetzt = Date.now();
    jobs.getJob.mockImplementation(async (id) =>
      id === NUMMER ? { id, status: "queued", resultToken: "ticket-1", createdAt: jetzt, eingereihtAm: jetzt } : null
    );
    const res = makeRes();
    await handleEnqueue(jsonReq({ einreichung: EINREICHUNG }), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ jobId: NUMMER, resultToken: "ticket-1" });
    expect(counter.checkAndIncrement).not.toHaveBeenCalled();
    expect(jobs.createJob).not.toHaveBeenCalled();
    expect(storage.storeImage).not.toHaveBeenCalled();
    expect(tasks.enqueueJob).not.toHaveBeenCalled();
    expect(statistik.zaehleAbweisung).not.toHaveBeenCalled();
  });

  test("Wiederholung, Auftrag schon gescheitert: Fehlerantwort, keine zweite Abweisung, nichts neu", async () => {
    jobs.getJob.mockImplementation(async (id) => ({ id, status: "failed", resultToken: "ticket-1" }));
    const res = makeRes();
    await handleEnqueue(jsonReq({ einreichung: EINREICHUNG }), res, SECRETS);
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe("einreichung_beendet");
    expect(res.body).not.toHaveProperty("resultToken");
    expect(counter.checkAndIncrement).not.toHaveBeenCalled();
    expect(jobs.createJob).not.toHaveBeenCalled();
    expect(statistik.zaehleAbweisung).not.toHaveBeenCalled();
  });

  test("zwei Versuche gleichzeitig: der zweite verliert beim Anlegen, gibt seinen Platz zurueck und bekommt den ersten", async () => {
    let angelegt = false;
    jobs.getJob.mockImplementation(async (id) =>
      angelegt && id === NUMMER
        ? { id, status: "queued", resultToken: "ticket-erster", createdAt: 1, eingereihtAm: 2 }
        : null
    );
    jobs.createJob.mockImplementationOnce(async () => {
      angelegt = true; /* der erste Versuch war schneller */
      throw Object.assign(new Error("already exists"), { code: 6 });
    });
    counter.checkAndIncrement.mockResolvedValueOnce({ allowed: true, justReached: false, stempel: 4711 });
    const res = makeRes();
    await handleEnqueue(jsonReq({ einreichung: EINREICHUNG }), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ jobId: NUMMER, resultToken: "ticket-erster" });
    expect(counter.releaseHourlySlot).toHaveBeenCalledWith(4711);
    expect(storage.storeImage).not.toHaveBeenCalled();
    expect(jobs.failJob).not.toHaveBeenCalled();
    expect(jobs.meldeGescheiterteAnalyse).not.toHaveBeenCalled();
  });

  /* Der Ausbau von `speichernBegonnen` blieb frueher gruen: Ein Fehler des
     SPEICHERS mit demselben Code 6 ist keine Wiederholung. */
  test("Speichern scheitert mit Code 6: gescheitertes Einreihen, kein Ticket", async () => {
    storage.storeImage.mockRejectedValueOnce(Object.assign(new Error("already exists"), { code: 6 }));
    counter.checkAndIncrement.mockResolvedValueOnce({ allowed: true, justReached: false, stempel: 4713 });
    const res = makeRes();
    await handleEnqueue(jsonReq({ einreichung: EINREICHUNG }), res, SECRETS);
    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual({ error: "Queue unavailable", code: "store_failed" });
    expect(jobs.failJob).toHaveBeenCalledWith("job-abc", "store_failed");
    expect(counter.releaseHourlySlot.mock.calls).toEqual([[4713]]);
  });

  test("gleichzeitig, und danach ist der erste nicht lesbar: genau EINE Ruecknahme, eigene Antwort", async () => {
    jobs.createJob.mockImplementationOnce(async () => {
      throw Object.assign(new Error("already exists: projects/x/databases/y/documents/jobs/z"), { code: 6 });
    });
    counter.checkAndIncrement.mockResolvedValueOnce({ allowed: true, justReached: false, stempel: 4712 });
    const res = makeRes();
    await handleEnqueue(jsonReq({ einreichung: EINREICHUNG }), res, SECRETS);
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe("einreichung_beendet");
    expect(counter.releaseHourlySlot).toHaveBeenCalledTimes(1);
    expect(counter.releaseHourlySlot).toHaveBeenCalledWith(4712);
    expect(jobs.failJob).not.toHaveBeenCalled();
    expect(jobs.meldeGescheiterteAnalyse).not.toHaveBeenCalled();
    expect(statistik.zaehleAbweisung).not.toHaveBeenCalled();
  });

  test("Blick auf den Auftrag nicht moeglich: weiter wie ein erster Versuch", async () => {
    jobs.getJob.mockImplementationOnce(async () => {
      throw new Error("deadline exceeded");
    });
    const res = makeRes();
    await handleEnqueue(jsonReq({ einreichung: EINREICHUNG }), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ jobId: NUMMER }));
  });

  test.each([["kurz"], ["../../jobs/x-abcdefghijklmnop"], [12345], ["a".repeat(65)]])(
    "ungueltige Zahl %p wird ignoriert: Firestore vergibt die Nummer wie bisher",
    async (einreichung) => {
      const res = makeRes();
      await handleEnqueue(jsonReq({ einreichung }), res, SECRETS);
      expect(res.statusCode).toBe(200);
      expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ jobId: null }));
    }
  );

  test("ohne Zahl (aeltere Seite): Firestore vergibt die Nummer wie bisher", async () => {
    const res = makeRes();
    await handleEnqueue(jsonReq(), res, SECRETS);
    expect(res.statusCode).toBe(200);
    expect(jobs.createJob).toHaveBeenCalledWith(expect.objectContaining({ jobId: null }));
  });
});

/* Zwei Pruefungen, deren Ausbau bis 21.12.2026 kein Test bemerkte (Tief-Audit). */
describe("Einlass: Pruefungen genau an ihrer Kante", () => {
  const { SATZ } = require("../test-satz");
  test("erste Stufe der Einlassgrenze: genau die Grenze ist voll, eins darunter geht durch", async () => {
    jobs.countQueuedJobs.mockResolvedValueOnce(SATZ.warteschlangeTiefe);
    const voll = makeRes();
    await handleEnqueue(jsonReq(), voll, SECRETS);
    expect(voll.statusCode).toBe(429);
    expect(voll.body.blocked).toBe("queueFull");
    expect(jobs.createJob).not.toHaveBeenCalled();

    jobs.countQueuedJobs.mockResolvedValueOnce(SATZ.warteschlangeTiefe - 1);
    const frei = makeRes();
    await handleEnqueue(jsonReq(), frei, SECRETS);
    expect(frei.statusCode).toBe(200);
  });

  test("Fremdzeichen im Bildtext: 400, obwohl der Anfang ein echtes JPEG ist", async () => {
    const res = makeRes();
    await handleEnqueue(
      jsonReq({ imageBase64: `${VALID_JPEG.toString("base64").replace(/=+$/, "")}<script>` }),
      res,
      SECRETS
    );
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Invalid image data" });
    expect(jobs.createJob).not.toHaveBeenCalled();
  });
});
