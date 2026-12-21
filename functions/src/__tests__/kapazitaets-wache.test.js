/**
 * kapazitaets-wache.test.js — Merkt die Wache, wenn Code und Warteschlange
 * auseinanderlaufen?
 *
 * HINTERGRUND: Die Zahl "wie viele Analysen gleichzeitig" steht an ZWEI
 * Stellen — im Code und in der Cloud-Tasks-Warteschlange bei Google. Dass es
 * drei Umstell-Skripte gibt (concurrency-3/7/10), zeigt: Die Kopplung ist
 * Handarbeit, und wer eine Seite vergisst, merkt es an nichts.
 *
 * Geprueft wird vor allem, dass die Wache SCHWEIGT, wo sie schweigen muss —
 * eine Wache, die bei jedem Netzwerkfehler meldet, wird nach zwei Wochen
 * ignoriert.
 */

const { _bewerte, _baueMeldung } = require("../kapazitaets-wache");

/* Reihenfolge-unabhaengig (01.10.2026, gefunden mit --randomize): Die Wache
   liest die Warteschlange nur mit Projektkennung. Bisher setzte sie erst ein
   frueherer Test nebenbei — lief die Rate-Pruefung zuerst, war sie "nicht
   messbar". Jetzt fuer jeden Test gesetzt und am Ende zurueckgestellt, damit
   sie nicht in andere Testdateien desselben Prozesses leckt. */
const alteProjektkennung = process.env.GCLOUD_PROJECT;
beforeEach(() => {
  process.env.GCLOUD_PROJECT = "malzime-test";
});
afterAll(() => {
  if (alteProjektkennung === undefined) delete process.env.GCLOUD_PROJECT;
  else process.env.GCLOUD_PROJECT = alteProjektkennung;
});

describe("Abgleich Code gegen echte Warteschlange", () => {
  test("gleiche Werte sind unauffaellig", () => {
    const b = _bewerte(7, 7);
    expect(b.auffaellig).toBe(false);
    expect(b.grund).toBe("stimmt-ueberein");
  });

  test("Code verspricht mehr, als die Warteschlange zulaesst", () => {
    /* Der gefaehrliche Fall: Wartezeit-Ansage und Einlassgrenze rechnen mit 7,
       Google laesst 3 durch. Wer hinten einreiht, wartet umsonst. */
    const b = _bewerte(7, 3);
    expect(b.auffaellig).toBe(true);
    expect(b.grund).toBe("code-verspricht-zu-viel");
    expect(_baueMeldung(b)).toContain("zu optimistisch");
    /* Die Meldung muss den Weg zur Abhilfe nennen, sonst steht der Leser da. */
    expect(_baueMeldung(b)).toContain("warteschlange-pruefen.sh --setzen");
    /* P5-K11: Der fruehere Rat, den unveraenderten Satz neu zu schreiben,
       loest die satzWache nicht aus. */
    expect(_baueMeldung(b)).not.toContain("satzWache");
    expect(_baueMeldung(b)).not.toContain("betriebsprofil-anlegen.js");
  });

  /* OPS-2026-08-31: Frueher hiess dieser Fall "kapazitaet-verschenkt" und die
     Meldung empfahl, den Einstellungssatz an die Warteschlange anzupassen. Der
     Vorfall vom 31.08. hat gezeigt, dass das die GEFAEHRLICHE Richtung ist:
     Ein Testlauf hatte die Warteschlange auf vierfaches Tempo gestellt, die
     Wache haette empfohlen, das festzuschreiben. Es gehen dann mehr Aufrufe an
     die KI, als ihre Stufe zulaesst — echte Nutzer sehen Ueberlastmeldungen. */
  test("Warteschlange laeuft schneller als der Einstellungssatz", () => {
    const b = _bewerte(3, 10);
    expect(b.auffaellig).toBe(true);
    expect(b.grund).toBe("queue-laeuft-zu-schnell");
    expect(_baueMeldung(b)).toContain("SCHNELLER als eingestellt");
    /* Die Abhilfe muss die Warteschlange nachziehen, NICHT den Satz anheben. */
    expect(_baueMeldung(b)).toContain("warteschlange-pruefen.sh --setzen");
    expect(_baueMeldung(b)).toContain("NICHT den Satz anheben");
  });

  test("nicht messbar ist KEIN Befund", () => {
    /* Netzwerkfehler, fehlende Berechtigung, lokaler Modus: Die Wache darf
       daraus keine Fehlkonfiguration machen. Sonst meldet sie Stoerungen als
       Befund und verliert ihre Glaubwuerdigkeit. */
    expect(_bewerte(7, null).auffaellig).toBe(false);
    expect(_bewerte(7, null).grund).toBe("nicht-messbar");
    expect(_bewerte(7, undefined).auffaellig).toBe(false);
  });

  test("die Meldung nennt beide Zahlen im Klartext", () => {
    /* Eine Meldung ohne Zahlen zwingt zum Nachsehen an zwei Stellen — genau
       das, was die Wache ersparen soll. */
    const m = _baueMeldung(_bewerte(7, 3));
    expect(m).toContain("7");
    expect(m).toContain("3");
  });
});

describe("Lesen der echten Warteschlange", () => {
  test("ein Lesefehler wird zu 'nicht messbar', nicht zu einem Befund", async () => {
    jest.resetModules();
    const wache = require("../kapazitaets-wache");
    wache.setClientForTest({
      queuePath: () => "projects/x/locations/y/queues/z",
      getQueue: async () => {
        throw new Error("PERMISSION_DENIED");
      },
    });
    process.env.GCLOUD_PROJECT = "malzime-test";
    expect(await wache.echteParallelitaet()).toBeNull();
  });

  test("der gelesene Wert kommt aus rateLimits.maxConcurrentDispatches", async () => {
    jest.resetModules();
    const wache = require("../kapazitaets-wache");
    wache.setClientForTest({
      queuePath: () => "projects/x/locations/y/queues/z",
      getQueue: async () => [{ rateLimits: { maxConcurrentDispatches: 10 } }],
    });
    process.env.GCLOUD_PROJECT = "malzime-test";
    expect(await wache.echteParallelitaet()).toBe(10);
  });

  test("eine Antwort ohne die Zahl gilt als nicht messbar", async () => {
    jest.resetModules();
    const wache = require("../kapazitaets-wache");
    wache.setClientForTest({
      queuePath: () => "projects/x/locations/y/queues/z",
      getQueue: async () => [{ rateLimits: {} }],
    });
    process.env.GCLOUD_PROJECT = "malzime-test";
    expect(await wache.echteParallelitaet()).toBeNull();
  });
});

/* ══════════════════════════════════════════════════════════════════════
   OPS-2026-08-31-07 — die Wache muss die RATE messen, nicht nur die
   Parallelitaet.

   Am 31.08. wurde gemeldet, die Wache lese jetzt auch die Rate. Tatsaechlich
   war `echteRate()` definiert und wurde nirgends aufgerufen (ESLint:
   "defined but never used"); `pruefeKapazitaet` verglich weiter nur die
   Parallelitaet. Wird allein die Rate verstellt — bei gleicher Parallelitaet —
   bleibt die Wache blind. Genau diese Groesse bestimmt aber, wie schnell
   Aufrufe an die KI gehen: Beim Vorfall lief die Warteschlange mit 0,5/s
   statt 0,125/s.
   ══════════════════════════════════════════════════════════════════════ */
describe("OPS-2026-08-31-07 — die Rate wird mitbewertet", () => {
  test("Rate hoeher als der Einstellungssatz ist auffaellig", () => {
    const b = _bewerte(0.125, 0.5);
    expect(b.auffaellig).toBe(true);
    expect(b.grund).toBe("queue-laeuft-zu-schnell");
  });

  /* BEFUND 31.08.2026 (Runde 3): Hier stand ein QUELLTEXT-Test — er las die
     Datei und suchte nach "await echteRate()". Ein Textmuster belegt kein
     Verhalten: Wer die Zeile umformuliert, macht den Test rot, ohne etwas
     kaputtzumachen; wer den Aufruf ins Leere laufen laesst, haelt ihn gruen.
     Jetzt wird gemessen, was ankommt. */
  test("pruefeKapazitaet misst die Rate wirklich, nicht nur die Parallelitaet", async () => {
    jest.resetModules();
    jest.doMock("../betriebsprofil", () => ({
      geltendeWerte: async () => ({
        werte: { parallelitaet: 4, queueRatePerSekunde: 0.125 },
        quelle: "firestore",
        grund: null,
      }),
    }));
    const frisch = require("../kapazitaets-wache");
    /* Attrappe: Parallelitaet stimmt (4), die RATE laeuft auseinander
       (0.5 statt 0.125). Wuerde nur die Parallelitaet geprueft, bliebe der
       Befund unauffaellig — genau der Vorfall vom 31.08. */
    frisch.setClientForTest({
      queuePath: () => "projects/x/locations/y/queues/z",
      getQueue: async () => [{ rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 0.5 } }],
    });
    const b = await frisch.pruefeKapazitaet();
    expect(b.auffaellig).toBe(true);
    expect(b.grund).toBe("queue-laeuft-zu-schnell");
    expect(b.meldung).toMatch(/RATE:/);
    frisch.setClientForTest(null);
  });
});

/* P5-K12: "seit … blind" endet mit jeder gelungenen Messung, auch wenn der Wert
   auffaellt — vorher zaehlten zwei getrennte Aussetzer als einer. */
test("ein auffaelliger, aber gemessener Lauf beendet die Zaehlung der blinden Tage", async () => {
  jest.resetModules();
  jest.doMock("../db", () => ({ datenbank: () => require("./hilfen/speicher-datenbank").datenbank }));
  jest.doMock("../betriebsprofil", () => ({
    geltendeWerte: async () => ({ werte: { parallelitaet: 4, queueRatePerSekunde: 0.125 }, grund: null }),
  }));
  const speicher = require("./hilfen/speicher-datenbank");
  const frisch = require("../kapazitaets-wache");
  speicher.lege("stats/kapazitaets-wache", { blindSeit: "2026-01-01" });
  frisch.setClientForTest({
    queuePath: () => "q",
    getQueue: async () => [{ rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 0.5 } }],
  });
  expect((await frisch.pruefeKapazitaet()).auffaellig).toBe(true);
  expect(speicher.lies("stats/kapazitaets-wache").blindSeit).toBeNull();
  frisch.setClientForTest(null);
  jest.dontMock("../db");
});

/* ══════════════════════════════════════════════════════════════════════
   OPS-2026-08-31-23 (Runde 4, Befund F-9) — der Jest-Riegel dieser Datei war
   durch nichts gesichert. Wer ihn entfernte, bekam weiterhin 10 gruene Tests.
   Die Nachbarn cloud-tasks.js und queue-storage.js haben genau diesen
   Nachweis; hier fehlte er.
   ══════════════════════════════════════════════════════════════════════ */
describe("OPS-2026-08-31-23 — die Wache fasst die echte Warteschlange nicht an", () => {
  test("aus einem Test ohne Attrappe wird nicht gelesen", async () => {
    jest.resetModules();
    const frisch = require("../kapazitaets-wache");
    frisch.setClientForTest(null);
    /* echteParallelitaet faengt Fehler ab und liefert null — genau das ist der
       Beleg: Ohne Riegel entstuende hier ein echter Client. */
    await expect(frisch.echteParallelitaet()).resolves.toBeNull();
    /* Direkt am Riegel: getClient wirft. */
    expect(() => frisch._getClientFuerTest()).toThrow(/Attrappe|Emulator/i);
  });
});
