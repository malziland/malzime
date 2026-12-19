/* Tests für handle-reap.js — Reaper für hängengebliebene Queue-Jobs. */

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
  /* NEU (BUG-2026-08-30-14): Der Reaper gleicht den Warteschlangen-Zaehler mit
     der Wirklichkeit ab. Ohne diesen Eintrag meldete jeder Reaper-Test einen
     Fehler ins Protokoll — und die Tests, die auf "keine Fehlermeldung"
     pruefen, wurden rot. */
}));
jest.mock("../queue-storage", () => ({
  deleteImage: jest.fn(),
}));
/* Seit 16.10.2026 zaehlt der Aufraeumdienst vor dem Loeschen (statistik.js)
   und fragt die Wartezeit-Wache (wartezeit-wache.js), seit 21.10.2026 auch
   die Werbe-Wache (werbe-wache.js). Alle drei haben eigene Pruefungen
   (statistik.test.js, zaehlen-vor-dem-loeschen.test.js,
   wartezeit-wache.test.js, werbe-wache.test.js); hier bleiben sie stumm. */
jest.mock("../statistik", () => ({ zaehleVorDemLoeschen: jest.fn(async () => ({ gezaehlt: 0, gescheitert: 0 })) }));
jest.mock("../wartezeit-wache", () => ({ pruefeWartezeit: jest.fn(async () => ({ status: "im-rahmen" })) }));
jest.mock("../werbe-wache", () => ({ pruefeWerbung: jest.fn(async () => ({ status: "im-rahmen" })) }));
jest.mock("../guthaben-wache", () => ({ pruefeGuthaben: jest.fn(async () => ({ status: "im-rahmen" })) }));
jest.mock("../counter", () => ({
  releaseHourlySlot: jest.fn(),
}));
/* OPS-2026-08-12-11: Der Reaper liest das Lebenszeichen der Wochen-Erinnerung. */
const mockLebenszeichenGet = jest.fn();
jest.mock("../db", () => ({
  datenbank: () => ({ doc: () => ({ get: mockLebenszeichenGet }) }),
}));

const { reapJobs } = require("../handle-reap");
const jobs = require("../jobs");
const storage = require("../queue-storage");
const counter = require("../counter");
const { zeileAlsText } = require("./hilfen/als-text");

beforeEach(() => {
  mockLebenszeichenGet.mockResolvedValue({ exists: true, data: () => ({ letzterLauf: Date.now() }) });
  jest.clearAllMocks();
  jobs.findAbandonedJobs.mockResolvedValue([]);
  jobs.findUeberfaelligeJobs.mockResolvedValue([]);
  jobs.findStaleProcessingJobs.mockResolvedValue([]);
  jobs.findExpiredJobs.mockResolvedValue([]);
  jobs.findZugestellteJobs.mockResolvedValue([]);
  jobs.abandonJob.mockResolvedValue(true);
  jobs.failJob.mockResolvedValue(true);
  jobs.deleteJob.mockResolvedValue();
  storage.deleteImage.mockResolvedValue();
  counter.releaseHourlySlot.mockResolvedValue();
});

describe("reapJobs", () => {
  test("Befund P3: beide Loeschzweige zaehlen mit DERSELBEN Zeitgrenze des Laufs", async () => {
    const statistik = require("../statistik");
    await reapJobs();
    expect(statistik.zaehleVorDemLoeschen).toHaveBeenCalledTimes(2);
    const [[, ersterLauf], [, zweiterLauf]] = statistik.zaehleVorDemLoeschen.mock.calls;
    expect(ersterLauf).toEqual(expect.any(Object));
    expect(zweiterLauf).toBe(ersterLauf);
  });

  test("jeder Lauf fragt beide Wachen, jede mit ihrem eigenen Versandweg (21.10.2026)", async () => {
    const { pruefeWartezeit } = require("../wartezeit-wache");
    const { pruefeWerbung } = require("../werbe-wache");
    const melder = jest.fn();
    const werbeMelder = jest.fn();
    const { pruefeGuthaben } = require("../guthaben-wache");
    const guthabenMelder = jest.fn();
    await reapJobs({ melder, werbeMelder, guthabenMelder });
    expect(pruefeGuthaben).toHaveBeenCalledWith({ melder: guthabenMelder });
    expect(pruefeWartezeit).toHaveBeenCalledWith({ melder });
    expect(pruefeWerbung).toHaveBeenCalledWith({ melder: werbeMelder });
  });

  /* Das Zustellfenster ist ab 60 s einstellbar (betriebsprofil.js). Liefe die
     Werbe-Wache erst nach dem Loeschen, koennte ein zugestellter Auftrag weg
     sein, bevor sie sein Ergebnis gezaehlt hat. */
  test("die Werbe-Wache laeuft, bevor zugestellte Auftraege geloescht werden (21.10.2026)", async () => {
    const { pruefeWerbung } = require("../werbe-wache");
    const reihenfolge = [];
    pruefeWerbung.mockImplementationOnce(async () => {
      reihenfolge.push("werbe-wache");
      return { status: "im-rahmen" };
    });
    jobs.findZugestellteJobs.mockResolvedValue([{ id: "z1", imagePath: null }]);
    jobs.deleteJob.mockImplementation(async (id) => {
      reihenfolge.push(`geloescht ${id}`);
    });
    await reapJobs();
    expect(reihenfolge).toEqual(["werbe-wache", "geloescht z1"]);
  });

  test("leerer Lauf — nichts zu tun", async () => {
    const result = await reapJobs();
    expect(result).toEqual({ abandoned: 0, staleProcessing: 0, expired: 0, ueberfaellig: 0, zugestellt: 0 });
    expect(jobs.abandonJob).not.toHaveBeenCalled();
    expect(jobs.failJob).not.toHaveBeenCalled();
    expect(jobs.deleteJob).not.toHaveBeenCalled();
  });

  /* ── PRIV-107b: zugestellte Ergebnisse nach dem 15-min-Fenster ────────── */

  test("PRIV-107b: zugestellte Jobs werden gelöscht — Bild zuerst, dann das Dokument", async () => {
    jobs.findZugestellteJobs.mockResolvedValue([{ id: "z1", imagePath: "queue-uploads/z1.jpg" }, { id: "z2" }]);
    const reihenfolge = [];
    storage.deleteImage.mockImplementation(async () => reihenfolge.push("bild"));
    jobs.deleteJob.mockImplementation(async () => reihenfolge.push("dokument"));

    const result = await reapJobs();

    /* (Diese Erwartung wird ROT, wenn jemand Zweig 2c entfernt — dann räumt
       erst die 2-h-Grenze, und das Zustellungs-Versprechen der
       Datenschutzerklärung wäre gebrochen.) */
    expect(result.zugestellt).toBe(2);
    expect(jobs.deleteJob).toHaveBeenCalledWith("z1");
    expect(jobs.deleteJob).toHaveBeenCalledWith("z2");
    /* BUG-002-Regel: Bild vor Dokument; ohne imagePath (z2) kein Bild-Aufruf. */
    expect(reihenfolge).toEqual(["bild", "dokument", "dokument"]);
    expect(storage.deleteImage).toHaveBeenCalledTimes(1);
  });

  /* TEST-2026-10-03-42: Liess sich das Bild nicht loeschen (deleteImage meldet
     `false`, wirft nicht), bleibt das Dokument stehen — sonst verschwaende der
     einzige Verweis auf die Datei, und sie laege bis zur Ein-Tages-Regel. Der
     naechste Lauf versucht es wieder. */
  test("zugestellt: bleibt das Bild liegen, bleibt auch das Dokument", async () => {
    jobs.findZugestellteJobs.mockResolvedValue([
      { id: "bild-bleibt", imagePath: "queue-uploads/bleibt.jpg" },
      { id: "bild-weg", imagePath: "queue-uploads/weg.jpg" },
    ]);
    storage.deleteImage.mockImplementation(async (pfad) => pfad !== "queue-uploads/bleibt.jpg");

    const result = await reapJobs();

    expect(result.zugestellt).toBe(1);
    expect(jobs.deleteJob.mock.calls).toEqual([["bild-weg"]]);
  });

  test("PRIV-107b: ein Löschfehler wird geloggt und stoppt weder den Zweig noch den Lauf", async () => {
    jobs.findZugestellteJobs.mockResolvedValue([{ id: "z1" }, { id: "z2" }]);
    jobs.deleteJob.mockRejectedValueOnce(new Error("firestore weg")).mockResolvedValue();

    const result = await reapJobs();

    expect(result.zugestellt).toBe(1);
    expect(jobs.deleteJob).toHaveBeenCalledTimes(2);
  });

  test("verlassene wartende Jobs → abandoned, Bild gelöscht", async () => {
    jobs.findAbandonedJobs.mockResolvedValue([
      { id: "a1", imagePath: "queue-uploads/a1.jpg" },
      { id: "a2", imagePath: "queue-uploads/a2.jpg" },
    ]);
    const result = await reapJobs();
    expect(result.abandoned).toBe(2);
    expect(jobs.abandonJob).toHaveBeenCalledWith("a1");
    expect(jobs.abandonJob).toHaveBeenCalledWith("a2");
    expect(storage.deleteImage).toHaveBeenCalledWith("queue-uploads/a1.jpg");
    /* BIZ-001: pro erfolgreich verlassenem Job kommt der Stunden-Slot zurück. */
    expect(counter.releaseHourlySlot).toHaveBeenCalledTimes(2);
  });

  test("11.09.2026: ein verlassener Job gibt genau seinen eigenen Eintrag im Stundenfenster frei", async () => {
    jobs.findAbandonedJobs.mockResolvedValue([
      { id: "a1", imagePath: "queue-uploads/a1.jpg", zaehlerStempel: 1789000000000.5 },
    ]);
    await reapJobs();
    expect(counter.releaseHourlySlot).toHaveBeenCalledWith(1789000000000.5);
  });

  test("abandonJob verliert das Race (Job inzwischen geclaimt) → Bild bleibt, kein Slot zurück", async () => {
    jobs.findAbandonedJobs.mockResolvedValue([{ id: "a1", imagePath: "queue-uploads/a1.jpg" }]);
    jobs.abandonJob.mockResolvedValue(false);
    const result = await reapJobs();
    expect(result.abandoned).toBe(0);
    expect(storage.deleteImage).not.toHaveBeenCalled();
    expect(counter.releaseHourlySlot).not.toHaveBeenCalled();
  });

  test("in processing hängende Jobs → failed (processing_timeout), Bild gelöscht", async () => {
    jobs.findStaleProcessingJobs.mockResolvedValue([{ id: "p1", imagePath: "queue-uploads/p1.jpg" }]);
    const result = await reapJobs();
    expect(result.staleProcessing).toBe(1);
    expect(jobs.failJob).toHaveBeenCalledWith("p1", "processing_timeout");
    expect(storage.deleteImage).toHaveBeenCalledWith("queue-uploads/p1.jpg");
  });

  test("abgelaufene Job-Dokumente → gelöscht", async () => {
    jobs.findExpiredJobs.mockResolvedValue([{ id: "e1" }, { id: "e2" }]);
    const result = await reapJobs();
    expect(result.expired).toBe(2);
    expect(jobs.deleteJob).toHaveBeenCalledWith("e1");
    expect(jobs.deleteJob).toHaveBeenCalledWith("e2");
  });

  /* 27.09.2026: Bleibt das Bild eines abgelaufenen Auftrags liegen, nennt
     die Meldung weder Bildpfad noch jobId (Begruendung in handle-reap.js,
     Kommentar "FEHLERZEILEN DES AUFRAEUMDIENSTES"). */
  test("liegengebliebenes Bild: Meldung ohne Bildpfad", async () => {
    jobs.findExpiredJobs.mockResolvedValue([{ id: "kennung-bild-e1", imagePath: "queue-uploads/geheimer-pfad-7.jpg" }]);
    storage.deleteImage.mockResolvedValueOnce(false);
    const fehler = [];
    const spy = jest.spyOn(console, "error").mockImplementation((z) => fehler.push(String(z)));
    await reapJobs();
    spy.mockRestore();
    const zeile = fehler.find((z) => z.includes("reap-bild-blieb-liegen"));
    expect(zeile).toBeDefined();
    expect(zeile).not.toContain("geheimer-pfad-7");
    /* Auch ohne jobId (Begruendung in handle-reap.js). */
    expect(zeile).not.toContain("kennung-bild-e1");
    expect(jobs.deleteJob).toHaveBeenCalledWith("kennung-bild-e1");
  });

  /* 27.09.2026: Die Fristen, nach denen der Aufraeumdienst einen Auftrag
     anfasst, liegen fest — eine jobId in seinen Fehlerzeilen liesse sich
     darueber der Kinderschutz-Zeile zuordnen, und Firestore-Fehlertexte
     koennen den Dokumentpfad samt jobId enthalten. Jeder Fehlerweg wird mit
     einem Fehlertext ausgeloest, der die jobId enthaelt; keine Ausgabe darf
     sie nennen, die Warnzeile muss aber erscheinen (Positivkontrolle). */
  const pfadFehler = (id) =>
    Object.assign(new Error(`No document to update: projects/p/databases/d/documents/jobs/${id}`), { code: 5 });
  test.each([
    [
      "abandon-failed",
      () => {
        jobs.findAbandonedJobs.mockResolvedValue([{ id: "kennung-a1", imagePath: "x" }]);
        jobs.abandonJob.mockRejectedValueOnce(pfadFehler("kennung-a1"));
      },
      "kennung-a1",
    ],
    [
      "fail-stale-failed",
      () => {
        jobs.findStaleProcessingJobs.mockResolvedValue([{ id: "kennung-p1", imagePath: "x" }]);
        jobs.failJob.mockRejectedValueOnce(pfadFehler("kennung-p1"));
      },
      "kennung-p1",
    ],
    [
      "overdue-failed",
      () => {
        jobs.findUeberfaelligeJobs.mockResolvedValue([{ id: "kennung-u1", imagePath: "x" }]);
        jobs.abandonJob.mockRejectedValueOnce(pfadFehler("kennung-u1"));
      },
      "kennung-u1",
    ],
    [
      "delete-delivered-failed",
      () => {
        jobs.findZugestellteJobs.mockResolvedValue([{ id: "kennung-z1" }]);
        jobs.deleteJob.mockRejectedValueOnce(pfadFehler("kennung-z1"));
      },
      "kennung-z1",
    ],
    [
      "delete-expired-failed",
      () => {
        jobs.findExpiredJobs.mockResolvedValue([{ id: "kennung-e1" }]);
        jobs.deleteJob.mockRejectedValueOnce(pfadFehler("kennung-e1"));
      },
      "kennung-e1",
    ],
  ])("%s: Warnzeile erscheint, ohne jobId", async (warnung, vorbereiten, id) => {
    vorbereiten();
    const ausgaben = [];
    const spies = ["log", "warn", "error", "info"].map((art) =>
      jest.spyOn(console, art).mockImplementation((...a) => ausgaben.push(zeileAlsText(...a)))
    );
    await reapJobs();
    spies.forEach((sp) => sp.mockRestore());
    const alles = ausgaben.join("\n");
    expect(alles).toContain(warnung);
    expect(alles).not.toContain(id);
  });

  test("räumt alle drei Sorten in einem Lauf ab", async () => {
    jobs.findAbandonedJobs.mockResolvedValue([{ id: "a1", imagePath: "a" }]);
    jobs.findStaleProcessingJobs.mockResolvedValue([{ id: "p1", imagePath: "p" }]);
    jobs.findExpiredJobs.mockResolvedValue([{ id: "e1" }]);
    const result = await reapJobs();
    expect(result).toEqual({ abandoned: 1, staleProcessing: 1, expired: 1, ueberfaellig: 0, zugestellt: 0 });
  });

  test("ein einzelner fehlschlagender Job stoppt den Lauf nicht", async () => {
    jobs.findAbandonedJobs.mockResolvedValue([
      { id: "a1", imagePath: "x" },
      { id: "a2", imagePath: "y" },
    ]);
    jobs.abandonJob.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("firestore blip"));
    const result = await reapJobs();
    expect(result.abandoned).toBe(1);
  });
});

describe("SEC-003 — Jobs, die nur durch Pollen am Leben bleiben", () => {
  /* Jeder Poll erneuert `lastSeenAt`, deshalb sieht Zweig (1) sie nie. Ohne
     Obergrenze kann jemand 500 Mini-Uploads anlegen, im Takt weiterfragen und
     damit das ganze Stundenfenster dauerhaft blockieren — ohne dass je ein
     Platz zurückkommt. */
  beforeEach(() => {
    jest.clearAllMocks();
    jobs.findAbandonedJobs.mockResolvedValue([]);
    jobs.findUeberfaelligeJobs.mockResolvedValue([]);
    jobs.findStaleProcessingJobs.mockResolvedValue([]);
    jobs.findExpiredJobs.mockResolvedValue([]);
    jobs.findZugestellteJobs.mockResolvedValue([]);
    jobs.abandonJob.mockResolvedValue(true);
    jobs.failJob.mockResolvedValue(true);
    jobs.deleteJob.mockResolvedValue(true);
  });

  test("überfälliger Job wird abgebrochen, Platz und Bild kommen zurück", async () => {
    jobs.findUeberfaelligeJobs.mockResolvedValue([{ id: "u1", imagePath: "queue-uploads/u1.jpg" }]);
    const r = await reapJobs();
    expect(jobs.abandonJob).toHaveBeenCalledWith("u1");
    expect(counter.releaseHourlySlot).toHaveBeenCalled();
    expect(storage.deleteImage).toHaveBeenCalledWith("queue-uploads/u1.jpg");
    expect(r.ueberfaellig).toBe(1);
  });

  test("verliert der Übergang das Rennen, bleibt alles unangetastet", async () => {
    jobs.findUeberfaelligeJobs.mockResolvedValue([{ id: "u2", imagePath: "queue-uploads/u2.jpg" }]);
    jobs.abandonJob.mockResolvedValue(false);
    const r = await reapJobs();
    expect(storage.deleteImage).not.toHaveBeenCalled();
    expect(counter.releaseHourlySlot).not.toHaveBeenCalled();
    expect(r.ueberfaellig).toBe(0);
  });
});

/* ── Waechter ueber die Wochen-Erinnerung (OPS-2026-08-12-11) ────────── */

describe("Reaper als Waechter der Wochen-Erinnerung", () => {
  const leer = () => {
    jobs.findAbandonedJobs.mockResolvedValue([]);
    jobs.findUeberfaelligeJobs.mockResolvedValue([]);
    jobs.findStaleProcessingJobs.mockResolvedValue([]);
    jobs.findZugestellteJobs.mockResolvedValue([]);
    jobs.findExpiredJobs.mockResolvedValue([]);
  };

  test("frisches Lebenszeichen -> keine Meldung", async () => {
    leer();
    mockLebenszeichenGet.mockResolvedValue({ exists: true, data: () => ({ letzterLauf: Date.now() }) });
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    await reapJobs();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test("Lebenszeichen aelter als neun Tage -> laute Meldung mit severity ERROR", async () => {
    leer();
    const zehnTage = Date.now() - 10 * 24 * 60 * 60 * 1000;
    mockLebenszeichenGet.mockResolvedValue({ exists: true, data: () => ({ letzterLauf: zehnTage }) });
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});

    await reapJobs();

    const zeilen = spy.mock.calls.map((c) => JSON.parse(c[0]));
    const meldung = zeilen.find((z) => z.error === "erinnerung-lebenszeichen-veraltet");
    expect(meldung).toBeDefined();
    expect(meldung.severity).toBe("ERROR");
    expect(meldung.alterTage).toBeGreaterThanOrEqual(9);
    spy.mockRestore();
  });

  /* TEST-2026-08-20-01: Die beiden folgenden Tests stellen die Uhr selbst, statt sich
     auf die echte zu verlassen. Vorher prüfte nur der Schweige-Fall, und zwar mit
     `Date.now()` gegen das feste Auslieferungsdatum im Produktivcode — ab dem
     Stichtag (Auslieferung + neun Tage) wäre er bei JEDEM Lauf rot geworden und
     hätte die ganze Prüfkette blockiert. Die Regel dazu steht in
     handle-erinnerung.test.js: Tests dürfen nicht von der Uhr abhängen. */
  const mitUhr = async (zeitpunkt, pruefung) => {
    jest.useFakeTimers({ doNotFake: ["nextTick"] });
    jest.setSystemTime(new Date(zeitpunkt));
    try {
      await pruefung();
    } finally {
      jest.useRealTimers();
    }
  };

  test("noch nie gelaufen, innerhalb der Gnadenfrist -> keine Meldung", async () => {
    leer();
    mockLebenszeichenGet.mockResolvedValue({ exists: false, data: () => null });
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});

    /* Zwei Tage nach der Auslieferung: der erste Montag stand noch aus. */
    await mitUhr("2026-08-14T00:00:00Z", async () => {
      await reapJobs();
      expect(spy).not.toHaveBeenCalled();
    });

    spy.mockRestore();
  });

  test("noch nie gelaufen, Gnadenfrist abgelaufen -> laute Meldung erinnerung-nie-gelaufen", async () => {
    leer();
    mockLebenszeichenGet.mockResolvedValue({ exists: false, data: () => null });
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});

    /* Zwei Wochen nach der Auslieferung: zwei Montage sind verstrichen, das
       Ausbleiben des allerersten Lebenszeichens ist selbst der Befund. */
    await mitUhr("2026-08-26T00:00:00Z", async () => {
      await reapJobs();
      const zeilen = spy.mock.calls.map((c) => JSON.parse(c[0]));
      const meldung = zeilen.find((z) => z.error === "erinnerung-nie-gelaufen");
      expect(meldung).toBeDefined();
      expect(meldung.severity).toBe("ERROR");
      expect(meldung.ausgeliefert).toBe("2026-08-12T00:00:00.000Z");
    });

    spy.mockRestore();
  });
});
