"use strict";

/* Wer bewacht den Aufraeumdienst? (Schluss-Audit 22.12.2026, S4-K01)
   Echter Aufraeumdienst und echte Wachen gegen eine Datenbank im Arbeitsspeicher. */

jest.mock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));
jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());
jest.mock("../queue-storage", () => ({ deleteImage: jest.fn(async () => true) }));

const speicher = require("./hilfen/speicher-datenbank");
const MIN = 60 * 1000;
const JETZT = Date.UTC(2027, 0, 11, 8, 0, 0);
const DOKUMENT = "stats/aufraeumdienst";

let reapJobs;
let pruefeAufraeumdienst;
beforeEach(() => {
  jest.useFakeTimers({ now: JETZT });
  speicher.leeren();
  for (const art of ["log", "warn", "error"]) jest.spyOn(console, art).mockImplementation(() => {});
  jest.isolateModules(() => {
    const { schreibeAufraeumdienstLebenszeichen, ...rest } = require("../aufraeumdienst-lebenszeichen");
    pruefeAufraeumdienst = rest.pruefeAufraeumdienst;
    const reap = require("../handle-reap").reapJobs;
    reapJobs = () => reap({ lebenszeichen: schreibeAufraeumdienstLebenszeichen });
  });
  speicher.lege("config/erinnerung", { letzterErfolg: JETZT });
  speicher.lege("stats/tages-wache", { letzterLauf: JETZT });
  speicher.lege("jobs/alt", { status: "done", createdAt: JETZT - 3 * 60 * MIN, finishedAt: JETZT - 3 * 60 * MIN });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const fehler = () => console.error.mock.calls.map(([z]) => JSON.parse(z).error);
/* Ein Lauf darf hoechstens 120 s dauern (timeoutSeconds in index.js). */
async function lauf() {
  let fertig = false;
  const versprechen = reapJobs().then(() => (fertig = true));
  await jest.advanceTimersByTimeAsync(119 * 1000);
  expect(fertig).toBe(true);
  await versprechen;
}
const haengt = (wann) => {
  let nr = 0;
  speicher.vor(({ art }) => {
    if (art !== "abfrage") return undefined;
    nr += 1;
    return wann(nr) ? new Promise(() => {}) : undefined;
  });
};

describe("eine Abfrage haengt", () => {
  test("Kontrolle: Ohne Stoerung wird geloescht und das Lebenszeichen geschrieben", async () => {
    await lauf();
    expect(speicher.lies("jobs/alt")).toBeUndefined();
    expect(speicher.lies(DOKUMENT)).toEqual({ letzterLauf: expect.any(Number) });
    expect(fehler()).toEqual([]);
  });

  test("die erste haengt: Der Rest laeuft weiter, geloescht wird trotzdem, kein Lebenszeichen", async () => {
    haengt((nr) => nr === 1);
    await lauf();
    expect(speicher.lies("jobs/alt")).toBeUndefined();
    expect(speicher.lies(DOKUMENT)).toBeUndefined();
    expect(fehler()).toEqual([]); /* einmal ist ein Ausrutscher */
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("reap-query-zeitgrenze:abandoned"));
  });

  test("endet eine der fuenf Aufraeum-Abfragen mit einem Fehler: kein Lebenszeichen", async () => {
    await lauf();
    const wieViele = speicher.protokoll.filter((z) => z.art === "abfrage").length;
    expect(wieViele).toBe(8);
    const trotzdem = [];
    for (let stelle = 1; stelle <= wieViele; stelle += 1) {
      speicher.leeren();
      let nr = 0;
      speicher.vor(({ art }) => {
        if (art !== "abfrage") return;
        nr += 1;
        if (nr === stelle) throw new Error("gestoert");
      });
      jest.setSystemTime(Date.now() + 11 * MIN); /* Schreibpause des Lebenszeichens */
      await lauf();
      if (speicher.lies(DOKUMENT)) trotzdem.push(stelle);
    }
    /* 4: Werbe-Wache, 7 und 8: Wartezeit-Wache. Sie melden sich selbst und
       sagen nichts darueber, ob aufgeraeumt wurde. */
    expect(trotzdem).toEqual([4, 7, 8]);
  });

  test("alle haengen: Der Lauf endet rechtzeitig; nach fuenf Laeufen kommt der Alarm", async () => {
    haengt(() => true);
    for (let i = 0; i < 4; i += 1) await lauf();
    expect(fehler()).not.toContain("abfragen-wiederholt-ohne-antwort");
    await lauf();
    expect(fehler()).toContain("abfragen-wiederholt-ohne-antwort");
  });

  test("ein gesunder Lauf dazwischen setzt die Zaehlung zurueck", async () => {
    let gestoert = true;
    haengt(() => gestoert);
    for (let i = 0; i < 4; i += 1) await lauf();
    gestoert = false;
    await lauf();
    gestoert = true;
    for (let i = 0; i < 4; i += 1) await lauf();
    expect(fehler()).not.toContain("abfragen-wiederholt-ohne-antwort");
  });

  test("ein Schritt haengt: Der Zweig endet fuer diesen Lauf, der Lauf geht weiter", async () => {
    for (let i = 0; i < 30; i += 1) speicher.lege(`jobs/v${i}`, { status: "queued", createdAt: 1, lastSeenAt: 1 });
    speicher.vor(({ art }) => (art === "transaktion" ? new Promise(() => {}) : undefined));
    await lauf();
    expect(speicher.lies("jobs/alt")).toBeUndefined();
  });
});

/* Fremde Abnahme 22.12.2026: Loeschen haengt oder scheitert, und die Wache sagte "in Ordnung". */
describe("etwas laesst sich nicht loeschen", () => {
  const { deleteImage } = require("../queue-storage");
  const viele = () => {
    for (let i = 0; i < 30; i += 1) {
      const alt = JETZT - 3 * 60 * MIN + i;
      speicher.lege(`jobs/a${i}`, { status: "done", createdAt: alt, finishedAt: alt, imagePath: `uploads/${i}` });
    }
  };
  const uebrig = () => Array.from({ length: 30 }, (_, i) => speicher.lies(`jobs/a${i}`)).filter(Boolean).length;
  beforeEach(() => deleteImage.mockClear());
  afterEach(() => deleteImage.mockImplementation(async () => true));

  test("ein Foto haengt: Alle uebrigen werden geloescht, kein Lebenszeichen, nach fuenf Laeufen Alarm", async () => {
    viele();
    deleteImage.mockImplementation((pfad) => (pfad === "uploads/3" ? new Promise(() => {}) : Promise.resolve(true)));
    await lauf();
    expect(uebrig()).toBe(1);
    expect(speicher.lies(DOKUMENT)).toBeUndefined();
    for (let i = 0; i < 3; i += 1) await lauf();
    expect(fehler()).toEqual([]);
    await lauf();
    expect(fehler()).toContain("abfragen-wiederholt-ohne-antwort");
  });

  test("zwei Fotos am Anfang haengen: Die uebrigen werden ab dem naechsten Lauf geloescht", async () => {
    viele();
    const fest = ["uploads/0", "uploads/1"];
    deleteImage.mockImplementation((pfad) => (fest.includes(pfad) ? new Promise(() => {}) : Promise.resolve(true)));
    await lauf();
    await lauf();
    expect(uebrig()).toBe(2);
  });

  test("langsames Scheitern in der Warteschlange verdraengt das Loeschen nicht", async () => {
    viele();
    for (let i = 0; i < 40; i += 1) speicher.lege(`jobs/v${i}`, { status: "queued", createdAt: JETZT, lastSeenAt: 1 });
    speicher.vor(async ({ art }) => {
      if (art !== "transaktion") return;
      await new Promise((fertig) => setTimeout(fertig, 1000));
      throw new Error("gestoert");
    });
    await lauf();
    expect(uebrig()).toBe(0);
    expect(speicher.lies("jobs/v0")).toBeDefined();
  });

  test("alle Fotos haengen: Der Lauf endet nach zwei Haengern je Zweig rechtzeitig", async () => {
    viele();
    deleteImage.mockImplementation(() => new Promise(() => {}));
    await lauf();
    expect(deleteImage.mock.calls.length).toBeLessThanOrEqual(4);
    expect(speicher.lies(DOKUMENT)).toBeUndefined();
  });

  test("langsames Loeschen, eine Sekunde je Foto: Es bleibt etwas liegen, also kein Lebenszeichen", async () => {
    viele();
    deleteImage.mockImplementation(() => new Promise((fertig) => setTimeout(() => fertig(true), 1000)));
    await lauf();
    expect(uebrig()).toBeGreaterThan(0);
    expect(speicher.lies(DOKUMENT)).toBeUndefined();
  });

  /* Schluss-Audit 22.12.2026, S5-K03 */
  test("die Zeit des Abschnitts ist um, ohne dass etwas haengt: kein Lebenszeichen", async () => {
    viele();
    deleteImage.mockImplementation(async () => {
      jest.setSystemTime(Date.now() + 13 * 1000);
      return true;
    });
    await lauf();
    expect(uebrig()).toBe(29);
    expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining("failed"));
    expect(speicher.lies(DOKUMENT)).toBeUndefined();
  });

  test("ein Loeschen, das sechs Sekunden braucht, gilt nicht als Haenger", async () => {
    speicher.lege("jobs/alt", { ...speicher.lies("jobs/alt"), imagePath: "uploads/alt" });
    deleteImage.mockImplementation(() => new Promise((fertig) => setTimeout(() => fertig(true), 6000)));
    await lauf();
    expect(speicher.lies("jobs/alt")).toBeUndefined();
    expect(speicher.lies(DOKUMENT)).toBeDefined();
  });

  test("das Loeschen wirft: kein Lebenszeichen, nach fuenf Laeufen Alarm, ein gesunder Lauf setzt zurueck", async () => {
    viele();
    let gestoert = true;
    deleteImage.mockImplementation(async () => {
      if (gestoert) throw new Error("kein Recht");
      return true;
    });
    for (let i = 0; i < 5; i += 1) await lauf();
    expect(speicher.lies(DOKUMENT)).toBeUndefined();
    expect(fehler().filter((f) => f === "aufraeumen-wiederholt-gescheitert")).toHaveLength(1);
    gestoert = false;
    await lauf();
    expect(uebrig()).toBe(0);
    expect(speicher.lies(DOKUMENT)).toBeDefined();
    gestoert = true;
    viele();
    await lauf();
    expect(fehler().filter((f) => f === "aufraeumen-wiederholt-gescheitert")).toHaveLength(1);
  });

  test("Abfragen, Schritte und Loeschen haengen alle: Der Lauf bleibt unter 120 Sekunden", async () => {
    viele();
    for (let i = 0; i < 5; i += 1) speicher.lege(`jobs/v${i}`, { status: "queued", createdAt: 1, lastSeenAt: 1 });
    speicher.vor(({ art }) => (art === "abfrage" ? undefined : new Promise(() => {})));
    deleteImage.mockImplementation(() => new Promise(() => {}));
    await lauf();
    expect(uebrig()).toBe(30);
    expect(fehler()).toEqual([]);
  });

  /* Schluss-Audit 22.12.2026, S4-K02: Die Grenze steht in index.js, die Fristen
     in aufraeum-abfragen.js; hier werden sie gegeneinander gehalten. */
  test("die ganze Datenbank haengt: Der Lauf endet mit 30 Sekunden Abstand zur echten Laufzeitgrenze", async () => {
    const quelle = require("fs").readFileSync(require("path").join(__dirname, "..", "index.js"), "utf8");
    const grenze = Number(/exports\.reapJobs = onSchedule\([\s\S]*?timeoutSeconds: (\d+)/.exec(quelle)[1]) * 1000;
    speicher.vor(() => new Promise(() => {}));
    deleteImage.mockImplementation(() => new Promise(() => {}));
    let fertig = false;
    const versprechen = reapJobs().then(() => (fertig = true));
    await jest.advanceTimersByTimeAsync(grenze - 30000);
    expect(fertig).toBe(true);
    await versprechen;
  });
});

test("das Lebenszeichen wird hoechstens alle zehn Minuten geschrieben", async () => {
  await lauf();
  const erstes = speicher.lies(DOKUMENT).letzterLauf;
  jest.setSystemTime(erstes + 10 * MIN - 1);
  await reapJobs();
  expect(speicher.lies(DOKUMENT).letzterLauf).toBe(erstes);
  jest.setSystemTime(erstes + 10 * MIN);
  await reapJobs();
  expect(speicher.lies(DOKUMENT).letzterLauf).toBe(erstes + 10 * MIN);
});

test("scheitert das Schreiben des Lebenszeichens, versucht es der naechste Lauf", async () => {
  let gestoert = true;
  speicher.vor(({ art, pfad }) => {
    if (gestoert && art === "set" && pfad === DOKUMENT) throw new Error("gestoert");
  });
  await lauf();
  expect(speicher.lies(DOKUMENT)).toBeUndefined();
  gestoert = false;
  await lauf();
  expect(speicher.lies(DOKUMENT)).toBeDefined();
});

test("geht die Uhr zurueck, schweigt der Dienst nicht", async () => {
  await lauf();
  jest.setSystemTime(JETZT - 5 * 60 * MIN);
  await lauf();
  expect(speicher.lies(DOKUMENT).letzterLauf).toBeLessThan(JETZT);
});

describe("die taegliche Wache sieht nach dem Aufraeumdienst", () => {
  test("ein einzelner Lesefehler ist kein Ausfall: Es wird ein zweites Mal gelesen", async () => {
    speicher.lege(DOKUMENT, { letzterLauf: JETZT });
    let nr = 0;
    speicher.vor(({ art }) => {
      if (art === "get" && ++nr === 1) throw new Error("gestoert");
    });
    expect(await pruefeAufraeumdienst({ melder: jest.fn() })).toEqual({ auffaellig: false });
  });

  test.each([
    ["60 Minuten alt", 60 * MIN, false],
    ["61 Minuten alt", 61 * MIN, true],
  ])("%s", async (_name, alter, auffaellig) => {
    speicher.lege(DOKUMENT, { letzterLauf: JETZT - alter });
    const melder = jest.fn(async () => {});
    expect(await pruefeAufraeumdienst({ melder })).toEqual({ auffaellig });
    expect(melder).toHaveBeenCalledTimes(auffaellig ? 1 : 0);
    expect(fehler()).toEqual(auffaellig ? ["aufraeumdienst-lebenszeichen-veraltet"] : []);
  });

  test("nie gelaufen: gemeldet, mit verstaendlichem Text", async () => {
    const melder = jest.fn(async () => {});
    await pruefeAufraeumdienst({ melder });
    expect(melder.mock.calls[0][0]).toContain("Der Aufraeumdienst ist noch nie vollstaendig gelaufen.");
  });

  test("nicht lesbar: ein Fehler, keine Behauptung ueber den Dienst", async () => {
    speicher.vor(({ art }) => {
      if (art === "get") throw new Error("gestoert");
    });
    const melder = jest.fn(async () => {});
    await expect(pruefeAufraeumdienst({ melder })).rejects.toThrow("gestoert");
    expect(melder).not.toHaveBeenCalled();
  });
});
