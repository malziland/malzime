"use strict";

/* Wiederholtes Hochladen, wenn der erste Versuch im Einlass stecken blieb —
   mit den echten Modulen (Einlass, Auftraege, Zaehler, Arbeiter, Aufraeumdienst)
   und einer Datenbank im Arbeitsspeicher; nur Speicher, Cloud Tasks und die
   Analyse selbst sind Attrappen (Tief-Audit 21.12.2026, P2-K01, P2-K04, P2-K05). */

jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));
const mockFotos = new Map();
jest.mock("../queue-storage", () => ({
  neuerBildPfad: jest.fn(),
  storeImage: jest.fn(),
  deleteImage: jest.fn(),
}));
jest.mock("../cloud-tasks", () => ({ enqueueJob: jest.fn(), redispatchJobLocal: jest.fn() }));
jest.mock("../notify", () => ({ notifyLimitReached: jest.fn(async () => {}) }));
jest.mock("../job-pipelines", () => ({ runPipeline: jest.fn() }));

const speicher = require("./hilfen/speicher-datenbank");
const ablage = require("../queue-storage");
const tasks = require("../cloud-tasks");
const { runPipeline } = require("../job-pipelines");
const { handleEnqueue } = require("../handle-enqueue");
const { handleProcessJob } = require("../handle-process-job");
const { handleJobStatus } = require("../handle-job-status");
const { auftragsNummerFuer } = require("../einreichung");

const START = new Date("2026-12-21T10:00:00Z");
const EINREICHUNG = "3f2b9c1e-8a4d-4c6e-9b7a-1d2e3f4a5b6c";
const NUMMER = auftragsNummerFuer(EINREICHUNG);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
const GEHEIM = {
  ntfyUrl: { value: () => "" },
  ntfyTopic: { value: () => "" },
  adminSecret: { value: () => "s" },
};
const HAENGT = () => new Promise(() => {});

const antwort = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(rumpf) {
    this.body = rumpf;
    return this;
  },
  setHeader() {},
});

function hochladen() {
  const res = antwort();
  const lauf = handleEnqueue(
    {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://malzi.me" },
      ip: "192.0.2.1",
      body: { imageBase64: JPEG.toString("base64"), mimeType: "image/jpeg", einreichung: EINREICHUNG },
    },
    res,
    GEHEIM
  );
  return { res, lauf };
}
const vergehen = (ms) => jest.advanceTimersByTimeAsync(ms);
async function hochladenFertig(ms = 6000) {
  const { res, lauf } = hochladen();
  await vergehen(ms);
  await lauf;
  return res;
}
async function arbeiter() {
  const res = antwort();
  const lauf = handleProcessJob({ method: "POST", body: { jobId: NUMMER }, headers: {} }, res);
  await vergehen(1000);
  await lauf;
  return res.body;
}
async function kindFragt(ticket) {
  const res = antwort();
  const lauf = handleJobStatus({ method: "GET", query: { jobId: NUMMER, token: ticket }, headers: {} }, res);
  await vergehen(10);
  await lauf;
  return res.body;
}
const auftrag = () => speicher.lies(`jobs/${NUMMER}`);
const plaetze = () => ((speicher.lies("stats/current") || {}).recentAnalyses || []).length;

beforeEach(() => {
  speicher.leeren();
  mockFotos.clear();
  jest.useFakeTimers({ now: START });
  let nr = 0;
  ablage.neuerBildPfad.mockReset().mockImplementation(() => `queue-uploads/${++nr}.jpg`);
  ablage.storeImage.mockReset().mockImplementation(async (bild, _typ, pfad) => {
    mockFotos.set(pfad, bild);
    return pfad;
  });
  ablage.deleteImage.mockReset().mockImplementation(async (pfad) => {
    mockFotos.delete(pfad);
    return true;
  });
  tasks.enqueueJob.mockReset().mockResolvedValue("task");
  runPipeline.mockReset().mockImplementation(async (job) => {
    if (!mockFotos.has(job.imagePath)) throw new Error("Foto fehlt");
    return { result: { profiles: { normal: {} }, meta: { mode: "human" } }, success: true };
  });
  for (const art of ["log", "warn", "error"]) jest.spyOn(console, art).mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("der erste Versuch blieb zwischen Anlegen und Einreihen stecken", () => {
  test.each([
    ["nach 5 Sekunden (Instanz gestorben)", 5000],
    ["nach 92 Sekunden (Laufzeitgrenze abgelaufen)", 92000],
  ])("Wiederholung %s: sie reiht selbst ein, das Kind bekommt sein Ergebnis", async (_name, abstand) => {
    tasks.enqueueJob.mockImplementationOnce(HAENGT);
    hochladen();
    await vergehen(abstand);

    const zweite = await hochladenFertig();
    expect(zweite.statusCode).toBe(200);
    expect(zweite.body).toEqual({ jobId: NUMMER, resultToken: auftrag().resultToken });
    expect(tasks.enqueueJob).toHaveBeenCalledTimes(2); /* 1 haengt, 1 von der Wiederholung */
    expect(typeof auftrag().eingereihtAm).toBe("number");
    expect(plaetze()).toBe(1); /* nicht zweimal gezaehlt */

    expect(await arbeiter()).toEqual({ ok: true });
    expect(await kindFragt(zweite.body.resultToken)).toMatchObject({ status: "done" });
    expect(mockFotos.size).toBe(0);
    expect(runPipeline).toHaveBeenCalledTimes(1);
  });

  test("starb er schon vor dem Speichern, legt die Wiederholung das Foto unter demselben Pfad ab", async () => {
    ablage.storeImage.mockImplementationOnce(HAENGT);
    hochladen();
    await vergehen(5000);
    expect(mockFotos.size).toBe(0);

    expect((await hochladenFertig()).statusCode).toBe(200);
    expect([...mockFotos.keys()]).toEqual([auftrag().imagePath]);
    expect(await arbeiter()).toEqual({ ok: true });
  });

  test("Warteschlange voll: die Wiederholung bekommt die ehrliche Absage, nichts bleibt liegen", async () => {
    tasks.enqueueJob.mockImplementationOnce(HAENGT);
    hochladen();
    await vergehen(5000);
    for (let i = 0; i < 5000; i++) speicher.lege(`jobs/v${i}`, { status: "queued", createdAt: START.getTime() - 1 });

    const zweite = await hochladenFertig();
    expect(zweite.statusCode).toBe(429);
    expect(zweite.body.blocked).toBe("queueFull");
    expect(tasks.enqueueJob).toHaveBeenCalledTimes(1);
    expect([auftrag().status, mockFotos.size, plaetze()]).toEqual(["abandoned", 0, 0]);
  });
});

describe("beide Versuche leben noch: dasselbe Foto wird trotzdem nur einmal analysiert", () => {
  test("beide reihen ein: der zweite Anstoss rechnet nicht noch einmal", async () => {
    let weiter;
    tasks.enqueueJob.mockImplementationOnce(() => new Promise((fertig) => (weiter = fertig)));
    const erste = hochladen();
    await vergehen(5000);
    const zweite = await hochladenFertig();
    weiter("task");
    await vergehen(3000);
    await erste.lauf;

    expect(erste.res.body).toEqual(zweite.body);
    expect(await arbeiter()).toEqual({ ok: true });
    expect(await arbeiter()).toEqual({ ok: false, reason: "already_claimed" });
    expect(runPipeline).toHaveBeenCalledTimes(1);
    expect(plaetze()).toBe(1);
  });

  test("der Nachzuegler speichert erst nach der fertigen Analyse: sein Foto bleibt nicht liegen", async () => {
    let weiter;
    ablage.storeImage.mockImplementationOnce(async (bild, _typ, pfad) => {
      await new Promise((fertig) => (weiter = fertig));
      mockFotos.set(pfad, bild);
    });
    const erste = hochladen();
    await vergehen(92000);
    const zweite = await hochladenFertig();
    expect(await arbeiter()).toEqual({ ok: true });
    expect(mockFotos.size).toBe(0);

    weiter();
    await vergehen(3000);
    await erste.lauf;
    expect(mockFotos.size).toBe(0);
    expect(erste.res.body).toEqual(zweite.body);
    expect(tasks.enqueueJob).toHaveBeenCalledTimes(1); /* nur die Wiederholung */
    expect(plaetze()).toBe(1);
  });

  test.each([
    ["wartet noch", false],
    ["laeuft gerade", true],
  ])(
    "dem Nachzuegler scheitert das Einreihen, die Analyse der Wiederholung %s: sie bleibt heil",
    async (_n, laeuft) => {
      let scheitern;
      tasks.enqueueJob.mockImplementationOnce(() => new Promise((_, ab) => (scheitern = ab)));
      const erste = hochladen();
      await vergehen(5000);
      const zweite = await hochladenFertig();
      let fertig;
      let analyse = null;
      if (laeuft) {
        runPipeline.mockImplementationOnce(async () => {
          await new Promise((weiter) => (fertig = weiter));
          return { result: { profiles: { normal: {} }, meta: { mode: "human" } }, success: true };
        });
        analyse = handleProcessJob({ method: "POST", body: { jobId: NUMMER }, headers: {} }, antwort());
        await vergehen(100);
      }

      scheitern(new Error("tasks weg"));
      await vergehen(3000);
      await erste.lauf;
      expect(erste.res.statusCode).toBe(200);
      expect(erste.res.body).toEqual(zweite.body);
      expect(auftrag().status).toBe(laeuft ? "processing" : "queued");
      expect([mockFotos.size, plaetze()]).toEqual([1, 1]);

      if (laeuft) {
        fertig();
        await vergehen(1000);
        await analyse;
      } else {
        expect(await arbeiter()).toEqual({ ok: true });
      }
      expect(auftrag().status).toBe("done");
    }
  );

  test('der erste reiht ein, waehrend der zweite gerade "kein Platz" feststellt: Der Auftrag bleibt (S2-K05)', async () => {
    tasks.enqueueJob.mockImplementationOnce(HAENGT);
    hochladen();
    await vergehen(5000);
    for (let i = 0; i < 5000; i++) speicher.lege(`jobs/v${i}`, { status: "queued", createdAt: START.getTime() - 1 });
    let gezaehlt = 0;
    speicher.vor(({ art }) => {
      if (art !== "zaehlen") return;
      gezaehlt += 1;
      speicher.lege(`jobs/${NUMMER}`, { ...auftrag(), eingereihtAm: Date.now() });
    });
    const zweite = await hochladenFertig();
    expect(gezaehlt).toBeGreaterThan(0);
    expect(zweite.statusCode).toBe(200);
    expect([auftrag().status, mockFotos.size, plaetze()]).toEqual(["queued", 1, 1]);
    expect(await arbeiter()).toEqual({ ok: true });
  });

  test.each([
    ["einmal: Der zweite Blick sieht ihn", 1, 200],
    ["gar nicht: Im Zweifel bleibt alles stehen", 9, 503],
  ])("der Nachzuegler scheitert und kann den laufenden Auftrag nicht lesen, %s (S2-K03)", async (_n, wieOft, http) => {
    let scheitern;
    tasks.enqueueJob.mockImplementationOnce(() => new Promise((_, ab) => (scheitern = ab)));
    const erste = hochladen();
    await vergehen(5000);
    await hochladenFertig();
    let beendet = false;
    let gestoert = 0;
    speicher.vor(({ art, pfad }) => {
      if (art === "transaktion-ende") beendet = true;
      if (!beendet || art !== "get" || pfad !== `jobs/${NUMMER}` || gestoert >= wieOft) return;
      gestoert += 1;
      throw Object.assign(new Error("gestoert"), { code: 14 });
    });
    scheitern(new Error("tasks weg"));
    await vergehen(3000);
    await erste.lauf;
    expect(gestoert).toBeGreaterThan(0);
    expect(erste.res.statusCode).toBe(http);
    expect([auftrag().status, mockFotos.size, plaetze()]).toEqual(["queued", 1, 1]);
    expect(console.error).not.toHaveBeenCalled();
  });

  test("zwei gleichzeitige Versuche: der Verlierer beim Anlegen reiht den Auftrag ein, auch wenn der erste stirbt", async () => {
    /* Der erste legt an, waehrend der zweite schon am Blick auf den Auftrag vorbei ist. */
    let ersterDa = false;
    speicher.vor(async ({ art }) => {
      if (art !== "create" || ersterDa) return;
      ersterDa = true;
      speicher.lege(`jobs/${NUMMER}`, {
        status: "queued",
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
        resultToken: "ticket-des-ersten",
        imagePath: "queue-uploads/des-ersten.jpg",
        zaehlerStempel: 1,
      });
    });
    const zweite = await hochladenFertig();
    expect(zweite.body).toEqual({ jobId: NUMMER, resultToken: "ticket-des-ersten" });
    expect(tasks.enqueueJob).toHaveBeenCalledTimes(1);
    expect([...mockFotos.keys()]).toEqual(["queue-uploads/des-ersten.jpg"]);
    expect(plaetze()).toBe(0); /* der eigene Platz ist zurueck; den ersten zaehlt sein Versuch */
  });
});

describe("verworfener Auftrag wird doch noch zugestellt", () => {
  test("der Arbeiter rechnet nicht und loescht das Foto", async () => {
    await hochladenFertig();
    speicher.lege(`jobs/${NUMMER}`, { ...auftrag(), status: "abandoned" });
    expect(await arbeiter()).toEqual({ ok: false, reason: "already_claimed" });
    expect(mockFotos.size).toBe(0);
    expect(runPipeline).not.toHaveBeenCalled();
  });

  test("Kontrolle: laeuft er gerade, bleibt das Foto", async () => {
    await hochladenFertig();
    speicher.lege(`jobs/${NUMMER}`, { ...auftrag(), status: "processing", startedAt: Date.now() });
    expect(await arbeiter()).toEqual({ ok: false, reason: "already_claimed" });
    expect(mockFotos.size).toBe(1);
  });
});

test("Bestaetigung beim Anlegen verloren: gespeichert, eingereiht, einmal gezaehlt (P2-K02)", async () => {
  let verloren = false;
  const { collection } = speicher.datenbank;
  jest.spyOn(speicher.datenbank, "collection").mockImplementation((name) => {
    const sammlung = collection(name);
    return {
      ...sammlung,
      doc: (id) => {
        const ref = sammlung.doc(id);
        const { create } = ref;
        ref.create = async (daten) => {
          await create(daten);
          verloren = true;
          return create(daten); /* die Bibliothek wiederholt von selbst */
        };
        return ref;
      },
    };
  });
  const res = await hochladenFertig();
  expect(verloren).toBe(true);
  expect(res.statusCode).toBe(200);
  expect(tasks.enqueueJob).toHaveBeenCalledWith(NUMMER);
  expect([mockFotos.size, plaetze()]).toEqual([1, 1]);
});

test.each([
  ["", 0],
  [", auch wenn das Nachlesen beim ersten Mal scheitert", 1],
])(
  "das Anlegen meldet einen Fehler, hat aber geschrieben: Der Auftrag endet, nichts rechnet ungezaehlt (S2-K04)%s",
  async (_name, lesefehler) => {
    let offen = lesefehler;
    let geschrieben = false;
    speicher.vor(({ art, pfad }) => {
      if (!geschrieben || art !== "get" || pfad !== `jobs/${NUMMER}` || offen === 0) return;
      offen -= 1;
      throw Object.assign(new Error("gestoert"), { code: 13 });
    });
    const { collection } = speicher.datenbank;
    const spion = jest.spyOn(speicher.datenbank, "collection").mockImplementation((name) => {
      const sammlung = collection(name);
      return {
        ...sammlung,
        doc: (id) => {
          const ref = sammlung.doc(id);
          const { create } = ref;
          ref.create = async (daten) => {
            await create(daten);
            geschrieben = true;
            throw Object.assign(new Error("zu langsam"), { code: 4 });
          };
          return ref;
        },
      };
    });
    const erste = await hochladenFertig();
    spion.mockRestore();
    expect(erste.statusCode).toBe(503);
    expect(offen).toBe(0);
    expect([auftrag().status, plaetze()]).toEqual(["failed", 0]);
    expect(console.error).toHaveBeenCalledTimes(1); /* ein Alarm je gescheiterter Analyse */

    expect((await hochladenFertig()).statusCode).toBe(503);
    expect(tasks.enqueueJob).not.toHaveBeenCalled();
  }
);

test("das Anlegen scheitert, der Auftrag darunter gehoert einem anderen Versuch: Er wird genommen (S2-K04)", async () => {
  speicher.vor(({ art, pfad }) => {
    if (art !== "create" || pfad !== `jobs/${NUMMER}`) return;
    const imagePath = "queue-uploads/erster.jpg";
    speicher.lege(pfad, {
      status: "queued",
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
      resultToken: "fremd",
      imagePath,
    });
    throw Object.assign(new Error("zu langsam"), { code: 4 });
  });
  const res = await hochladenFertig();
  expect([res.statusCode, res.body]).toEqual([200, { jobId: NUMMER, resultToken: "fremd" }]);
  expect([auftrag().status, plaetze()]).toEqual(["queued", 0]); /* gezaehlt hat ihn der erste */
  expect(console.error).not.toHaveBeenCalled();
});

/* S2-K01 (Schluss-Audit 22.12.2026): Zwei Versuche desselben Fotos leben gleichzeitig. */
describe("zwei Versuche desselben Fotos scheitern gemeinsam: ein Alarm, eine Zaehlung", () => {
  /* Der Sammler der Zaehler merkt sich ueber Tests hinweg, wann er zuletzt schrieb;
     jeder Test beginnt deshalb spaeter. */
  let stunde = 0;
  beforeEach(() => jest.setSystemTime(START.getTime() + ++stunde * 60 * 60 * 1000));
  const abgewiesen = () =>
    speicher
      .pfade("statistik")
      .map((p) => speicher.lies(p).abgewiesen)
      .filter(Boolean);
  const beide = async () => {
    const a = hochladen();
    await vergehen(0);
    const b = hochladen();
    await vergehen(12000);
    await Promise.all([a.lauf, b.lauf]);
    await vergehen(15000); /* der Sammler der Zaehler schreibt verzoegert */
    return [a.res.statusCode, b.res.statusCode];
  };
  const langsam = (dann) => () => new Promise((_f, wirf) => setTimeout(() => wirf(new Error("weg")), dann));

  test("Einreihen scheitert bei beiden", async () => {
    tasks.enqueueJob.mockImplementationOnce(langsam(100)).mockImplementationOnce(langsam(200));
    expect(await beide()).toEqual([503, 503]);
    expect(tasks.enqueueJob).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect([auftrag().status, plaetze(), abgewiesen()]).toEqual(["failed", 0, []]);
  });

  test("der erste scheitert, fuer den zweiten ist die Schlange voll: keine Abweisung dazu", async () => {
    tasks.enqueueJob.mockImplementationOnce(langsam(100));
    ablage.storeImage
      .mockImplementationOnce(async () => "p")
      .mockImplementationOnce(async () => {
        await new Promise((f) => setTimeout(f, 300));
        for (let i = 0; i < 5000; i++)
          speicher.lege(`jobs/v${i}`, { status: "queued", createdAt: START.getTime() - 1 });
      });
    await beide();
    expect(console.error).toHaveBeenCalledTimes(1);
    expect([auftrag().status, abgewiesen()]).toEqual(["failed", []]);
  });

  const schlangeVoll = () => {
    for (let i = 0; i < 5000; i++) speicher.lege(`jobs/v${i}`, { status: "queued", createdAt: START.getTime() - 1 });
  };
  const warte = (ms) => new Promise((f) => setTimeout(f, ms));

  /* N1-K04 */
  test("der erste scheitert, waehrend der zweite die Schlange zaehlt: ein Alarm, keine Abweisung", async () => {
    let zaehlungen = 0;
    speicher.vor(async ({ art }) => {
      if (art === "zaehlen" && ++zaehlungen > 2) await warte(400);
    });
    tasks.enqueueJob.mockImplementationOnce(langsam(100));
    ablage.storeImage
      .mockImplementationOnce(async () => "p")
      .mockImplementationOnce(async () => {
        schlangeVoll();
        return "p";
      });
    await beide();
    expect(console.error).toHaveBeenCalledTimes(1);
    expect([auftrag().status, abgewiesen()]).toEqual(["failed", []]);
  });

  /* N1-K03 */
  test("Schlange voll beim ersten, Stoerung beim zweiten: Die Stoerung schlaegt Alarm", async () => {
    ablage.storeImage
      .mockImplementationOnce(async () => {
        await warte(100);
        schlangeVoll();
        return "p";
      })
      .mockImplementationOnce(async () => {
        await warte(600);
        throw new Error("weg");
      });
    expect(await beide()).toEqual([429, 503]);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(auftrag().status).toBe("abandoned");
    expect(abgewiesen()).toEqual([{ schlangeVoll: 1 }]); /* Kontrolle: Hier wird gezaehlt */
  });
});

/* P2-K05: "kein Platz" ist entschieden. Scheitert danach das Verwerfen, darf
   der abgewiesene Auftrag nicht trotzdem in die Verarbeitung. */
describe("Warteschlange beim Anlegen vollgelaufen, und die Ruecknahme scheitert", () => {
  test.each([
    ["vor dem Schreiben", "transaktion", "queued"],
    ["nach dem Schreiben", "transaktion-ende", "abandoned"],
  ])("der Fehler kommt %s: 429, nicht eingereiht, Foto und Platz zurueck", async (_name, stelle, stand) => {
    let voll = false;
    ablage.storeImage.mockImplementationOnce(async (bild, _typ, pfad) => {
      mockFotos.set(pfad, bild);
      for (let i = 0; i < 5000; i++) speicher.lege(`jobs/v${i}`, { status: "queued", createdAt: START.getTime() - 1 });
      voll = true;
    });
    let gestoert = 0;
    speicher.vor(({ art }) => {
      /* Zwei Versuche des Verwerfens scheitern, danach ist die Datenbank wieder da. */
      if (!voll || art !== stelle || gestoert >= 2) return;
      gestoert += 1;
      throw Object.assign(new Error("gestoert"), { code: 13 });
    });
    const res = await hochladenFertig(12000);
    expect(gestoert).toBeGreaterThan(0);
    expect(res.statusCode).toBe(429);
    expect(res.body.blocked).toBe("queueFull");
    expect(tasks.enqueueJob).not.toHaveBeenCalled();
    expect([auftrag().status, mockFotos.size, plaetze()]).toEqual([stand, 0, 0]);
  });
});
