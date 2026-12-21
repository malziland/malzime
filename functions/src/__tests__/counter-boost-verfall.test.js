/* BIZ-2026-08-20-28 (Entscheidung E2 aus dem Audit): Ein Boost hob den Deckel
   DAUERHAFT an — kein Rückfall, kein Zeitplan, kein Alarm. Nach einem Klick war
   die mockDokumentierte Kostenbremse still verdoppelt, bis sich jemand an einen
   manuellen Reset erinnerte.

   Der Verfall ist BEWUSST SANFT gebaut, weil hier der Workshop-Betrieb hängt:
   Er greift erst, wenn die Frist um ist UND der Boost gerade nicht gebraucht
   wird. Genau das prüfen diese Tests — der zweite ist der wichtigere. */
/* Einstellungssatz gestellt: Die Betriebswerte kommen seit 30.08.2026 aus
   Firestore, ohne Rueckfallwerte im Code. Ohne diesen Satz laeuft die
   Einlasskontrolle nicht — das ist Absicht und wird in
   betriebsprofil*.test.js geprueft, nicht hier. */

/* Der Einstellungssatz als Kulisse: Dieser Test prueft etwas anderes, braucht
   aber Betriebswerte in der Kette. Was OHNE Satz passiert, prueft
   ohne-einstellungssatz.test.js — an EINER Stelle, fuer alle Wege. */
jest.mock("../betriebsprofil", () => require("../test-satz").betriebsprofilMock());

const HOURLY_LIMIT = 500;
const BOOST_FRIST_MS = 2 * 60 * 60 * 1000;

let counter;
/* Jest erlaubt in der Attrappen-Fabrik nur Namen mit "mock"-Praefix. */
let mockDokument;
let mockGeschrieben;

jest.mock("../db", () => ({
  datenbank: () => ({
    doc: () => ({
      get: async () => ({ exists: true, data: () => mockDokument }),
      set: async () => {},
    }),
    runTransaction: async (fn) =>
      fn({
        get: async () => ({ exists: true, data: () => mockDokument }),
        update: (_ref, aenderung) => {
          mockGeschrieben = aenderung;
        },
        set: () => {},
      }),
  }),
}));

beforeEach(() => {
  jest.resetModules();
  mockGeschrieben = null;
  counter = require("../counter");
});

describe("Boost verfällt, wenn er nicht mehr gebraucht wird", () => {
  test("abgelaufen und ruhig: der Deckel fällt auf das reguläre Limit zurück", async () => {
    mockDokument = {
      recentAnalyses: [Date.now()],
      limit: 700,
      limitBis: Date.now() - 60 * 1000 /* eine Minute zu spät */,
      windowMinutes: 60,
    };

    const ergebnis = await counter.checkAndIncrement();

    expect(ergebnis.limit).toBe(HOURLY_LIMIT);
    expect(mockGeschrieben).toMatchObject({ limit: null, limitBis: null });
  });

  test("WICHTIG: abgelaufen, aber noch unter Last — niemand wird mitten im Workshop ausgesperrt", async () => {
    /* 600 Analysen im Fenster, reguläres Limit 500: Ein harter Verfall würde die
       laufende Klasse sofort sperren. Der Boost bleibt deshalb stehen, bis der
       Zähler wieder unter 500 liegt. */
    const jetzt = Date.now();
    mockDokument = {
      recentAnalyses: Array.from({ length: 600 }, (_, i) => jetzt - i * 1000),
      limit: 700,
      limitBis: jetzt - 60 * 1000,
      windowMinutes: 60,
    };

    const ergebnis = await counter.checkAndIncrement();

    expect(ergebnis.limit).toBe(700);
    expect(ergebnis.allowed).toBe(true);
    expect(mockGeschrieben).not.toHaveProperty("limit");
  });

  test("noch gültig: der Boost bleibt unangetastet", async () => {
    mockDokument = {
      recentAnalyses: [Date.now()],
      limit: 700,
      limitBis: Date.now() + BOOST_FRIST_MS,
      windowMinutes: 60,
    };

    const ergebnis = await counter.checkAndIncrement();

    expect(ergebnis.limit).toBe(700);
    expect(mockGeschrieben).not.toHaveProperty("limit");
  });

  test("ein Wert ohne Frist ist kein Boost: es gilt der Einstellungssatz", async () => {
    /* Bis 21.12.2026 galt er weiter. Solche Werte stammen aber nicht nur von
       alten Boosts, sondern von jedem Anlegen und Reset — und hielten eine
       Senkung des Stundenlimits auf (P2-K03). */
    mockDokument = { recentAnalyses: [Date.now()], limit: 700, windowMinutes: 60 };

    const ergebnis = await counter.checkAndIncrement();

    expect(ergebnis.limit).toBe(HOURLY_LIMIT);
  });

  test("ohne Boost bleibt alles beim regulären Limit", async () => {
    mockDokument = { recentAnalyses: [Date.now()], limit: HOURLY_LIMIT, windowMinutes: 60 };

    const ergebnis = await counter.checkAndIncrement();

    expect(ergebnis.limit).toBe(HOURLY_LIMIT);
    expect(mockGeschrieben).toMatchObject({ recentAnalyses: expect.any(Array) });
    expect(mockGeschrieben.limitBis).toBeUndefined();
  });
});
