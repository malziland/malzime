"use strict";

/* Vier Kopplungsregeln der Satz-Pruefung (BUG-2026-10-03-33).

   Die Pruefung liess Werte durch, mit denen laufende und wartende Auftraege
   abgewuergt werden — jeder fuer sich im erlaubten Bereich, zusammen falsch:

     1. Das Haenge-Limit (verarbeitungsZeitlimitMs) unter der Zeitgrenze der
        Funktion: Die Statusabfrage setzt dann eine Analyse auf "gescheitert",
        waehrend der Verarbeiter noch rechnet; das fertige Ergebnis wird verworfen.
     2. Das Gesamtbudget so hoch, dass der Werbe-Aufruf danach die Zeitgrenze
        der Funktion reisst.
     3. Die Karenz fuer verlassene Auftraege (livenessGnadenfristMs) nicht klar
        ueber dem Nachlauf des Stundenzaehlers (60 s) und dem Mindestabstand des
        Lebenszeichens (30 s): Aktiv Wartende werden als verlassen abgeraeumt.
     4. Das Hoechstalter eines wartenden Auftrags ueber der Aufbewahrung: Der
        Auftrag wird geloescht, bevor er als ueberfaellig freigegeben wird.

   Grenzen, je mit einem Beispiel genau auf der Grenze (gilt) und eine
   Millisekunde daneben (abgelehnt). */

const { SATZ } = require("../test-satz");
const { PROFILE, T1_NORMAL } = require("../produktiv-satz");
const betriebsprofil = require("../betriebsprofil");
const { _pruefe } = betriebsprofil;
const fs = require("fs");
const path = require("path");

const FUNKTION_MS = 540 * 1000;
const STUNDE = 60 * 60 * 1000;

describe("Regel 1: Haenge-Limit nicht unter der Zeitgrenze der Funktion", () => {
  test("das Beispiel aus dem Befund: 60 Sekunden werden abgelehnt", () => {
    expect(_pruefe({ ...T1_NORMAL, verarbeitungsZeitlimitMs: 60000 })).toMatch(/verarbeitungsZeitlimitMs/);
  });

  test("genau die Zeitgrenze gilt, eine Millisekunde darunter nicht", () => {
    expect(_pruefe({ ...SATZ, verarbeitungsZeitlimitMs: FUNKTION_MS })).toBeNull();
    expect(_pruefe({ ...SATZ, verarbeitungsZeitlimitMs: FUNKTION_MS - 1 })).toMatch(
      /verarbeitungsZeitlimitMs \(539999 ms\).*Function-Limit/
    );
  });

  test("darueber gilt", () => {
    expect(_pruefe({ ...SATZ, verarbeitungsZeitlimitMs: 10 * 60 * 1000 })).toBeNull();
  });
});

describe("Regel 2: Budget plus Werbe-Aufruf plus Reserve passen in die Zeitgrenze der Funktion", () => {
  const hoechstens = FUNKTION_MS - betriebsprofil._WERBE_AUFRUF_HOECHSTENS_MS - betriebsprofil._RESERVE_NACH_ANALYSE_MS;

  test("die Grenze liegt bei 485 Sekunden", () => {
    expect(hoechstens).toBe(485 * 1000);
  });

  test("genau die Grenze gilt, eine Millisekunde darueber nicht", () => {
    expect(_pruefe({ ...SATZ, requestBudgetMs: hoechstens })).toBeNull();
    expect(_pruefe({ ...SATZ, requestBudgetMs: hoechstens + 1 })).toMatch(
      /requestBudgetMs \(485001 ms\).*Werbe-Aufruf/
    );
  });

  test("ein Budget genau auf der Zeitgrenze der Funktion wird abgelehnt", () => {
    expect(_pruefe({ ...SATZ, requestBudgetMs: FUNKTION_MS })).toMatch(/requestBudgetMs/);
  });

  test("die Dauer des Werbe-Aufrufs deckt jedes Modell in config.js ab", () => {
    const quelle = fs.readFileSync(path.join(__dirname, "..", "mistral.js"), "utf8");
    const aufruf = quelle.slice(quelle.indexOf("async function generateBeastAds("));
    expect(aufruf).toMatch(/timeoutMs:\s*modellEinstellungen\(modell\)\.werbeZeitgrenzeMs/);
    const { modellEinstellungen } = require("../config");
    const laengste = Math.max(
      ...["mistral-large-2512", "mistral-large-4", "mistral-5-nano"].map(
        (m) => modellEinstellungen(m).werbeZeitgrenzeMs
      )
    );
    expect(laengste).toBe(betriebsprofil._WERBE_AUFRUF_HOECHSTENS_MS);
  });
});

describe("Regel 3: Karenz klar ueber Zaehler-Nachlauf und Lebenszeichen-Abstand", () => {
  test("genau zwei Minuten gelten, eine Millisekunde darunter nicht", () => {
    expect(_pruefe({ ...SATZ, livenessGnadenfristMs: 120 * 1000 })).toBeNull();
    expect(_pruefe({ ...SATZ, livenessGnadenfristMs: 120 * 1000 - 1 })).toMatch(/livenessGnadenfristMs \(119999 ms\)/);
  });

  test("die fruehere Untergrenze von 30 Sekunden wird abgelehnt", () => {
    expect(_pruefe({ ...SATZ, livenessGnadenfristMs: 30 * 1000 })).toMatch(/livenessGnadenfristMs/);
  });

  test("die Grenze ist das Doppelte des Zaehler-Nachlaufs", () => {
    expect(betriebsprofil._KARENZ_MINDESTENS_MS).toBe(2 * require("../counter")._NACHLAUF_HOECHSTENS_MS);
  });
});

describe("Regel 4: Hoechstalter eines wartenden Auftrags hoechstens die Aufbewahrung", () => {
  test("gleich der Aufbewahrung gilt, eine Millisekunde darueber nicht", () => {
    /* Seit der Pruefrunde vom 07.10.2026: Die Aufbewahrung muss Warten UND
       Rechnen abdecken — sonst wuerde eine laufende Analyse geloescht. */
    const rechnen = SATZ.verarbeitungsZeitlimitMs;
    expect(_pruefe({ ...SATZ, jobAufbewahrungMs: STUNDE, wartendesHoechstalterMs: STUNDE - rechnen })).toBeNull();
    expect(_pruefe({ ...SATZ, jobAufbewahrungMs: STUNDE, wartendesHoechstalterMs: STUNDE - rechnen + 1 })).toMatch(
      /wartendesHoechstalterMs \(\d+ ms\) und verarbeitungsZeitlimitMs \(\d+ ms\).*jobAufbewahrungMs \(3600000 ms\)/
    );
    /* Der fruehere Grenzfall — Hoechstalter gleich Aufbewahrung — ist jetzt abgelehnt. */
    expect(_pruefe({ ...SATZ, jobAufbewahrungMs: STUNDE, wartendesHoechstalterMs: STUNDE })).toMatch(
      /waehrend er noch wartet oder rechnet/
    );
  });
});

describe("die ausgelieferten Saetze bestehen weiter", () => {
  test.each(Object.entries(PROFILE))("Satz %s", (_name, satz) => {
    expect(_pruefe(satz)).toBeNull();
  });

  test("der Testsatz", () => {
    expect(_pruefe(SATZ)).toBeNull();
  });
});

/* MODELL UND EINSTELLUNGSSATZ SIND VERKNUEPFT (19.11.2026). Was vom Modell
   abhaengt, steht in config.js neben dem Modellnamen; der Satz in Firestore
   haelt Werte, die fuer jedes erlaubte Modell passen. Ein Modellwechsel ist
   damit eine Zeile, und keiner der Werte kann dabei vergessen werden. */
describe("Modell und Einstellungssatz passen zusammen", () => {
  const { ERLAUBTE_MODELLE, MISTRAL_MODEL, modellEinstellungen } = require("../config");

  function pruefeMitModell(modell, werte) {
    let ergebnis;
    try {
      jest.isolateModules(() => {
        jest.doMock("../config", () => ({ ...jest.requireActual("../config"), MISTRAL_MODEL: modell }));
        ergebnis = require("../betriebsprofil")._pruefe(werte);
      });
    } finally {
      jest.dontMock("../config");
    }
    return ergebnis;
  }

  test("das eingestellte Modell ist eines der erlaubten, und es sind genau Large 3, Large 4 und Nano", () => {
    expect(ERLAUBTE_MODELLE).toEqual(["mistral-large-2512", "mistral-large-4", "mistral-5-nano"]);
    expect(ERLAUBTE_MODELLE).toContain(MISTRAL_MODEL);
  });

  test("jedes erlaubte Modell bringt seine eigene Zeitgrenze und Mindest-Textmenge mit", () => {
    for (const modell of ERLAUBTE_MODELLE) {
      expect(modellEinstellungen(modell).analyseZeitgrenzeMs).toBeGreaterThan(0);
      expect(modellEinstellungen(modell).mindestAusgabeToken).toBeGreaterThan(0);
    }
  });

  test.each(ERLAUBTE_MODELLE.flatMap((m) => Object.keys(PROFILE).map((p) => [p, m])))(
    "der produktive Satz %s passt zu %s (Wechsel ohne Firestore-Aenderung)",
    (profil, modell) => {
      expect(pruefeMitModell(modell, PROFILE[profil])).toBeNull();
    }
  );

  test.each([
    ["mistral-large-2512", 5000],
    ["mistral-large-4", 16000],
    ["mistral-5-nano", 16000],
  ])("%s: genau %i Token gelten, einer weniger wird abgelehnt", (modell, grenze) => {
    expect(pruefeMitModell(modell, { ...T1_NORMAL, singleLargeMaxTokens: grenze })).toBeNull();
    expect(pruefeMitModell(modell, { ...T1_NORMAL, singleLargeMaxTokens: grenze - 1 })).toMatch(
      new RegExp(`singleLargeMaxTokens \\(${grenze - 1}\\) ist fuer ${modell} zu klein`)
    );
  });

  test("eine eigene Antwortgrenze passt in die Zeitgrenze des Modells (Nano: langsamster Aufruf 19.12.2026 243 Token/s)", () => {
    const { ausgabeToken, analyseZeitgrenzeMs } = modellEinstellungen("mistral-5-nano");
    expect(ausgabeToken / 243).toBeLessThanOrEqual(analyseZeitgrenzeMs / 1000);
  });

  test("der Analyse-Aufruf nimmt die kleinere Zeitgrenze aus Satz und Modell", () => {
    const quelle = fs.readFileSync(path.join(__dirname, "..", "mistral.js"), "utf8");
    expect(quelle).toMatch(/timeoutCapMs:\s*wirksameZeitgrenzeMs\(betriebswerte\.singleLargeTimeoutMs,\s*modell\)/);
    /* Die Rechnung selbst: die kleinere der beiden Grenzen. */
    const { wirksameZeitgrenzeMs } = require("../config");
    expect(wirksameZeitgrenzeMs(410000, "mistral-large-2512")).toBe(300000);
    expect(wirksameZeitgrenzeMs(410000, "mistral-large-4")).toBe(200000);
    expect(wirksameZeitgrenzeMs(150000, "mistral-large-2512")).toBe(150000);
  });
});
