"use strict";

/**
 * job-helfer.js — die kleinen Entscheidungen im Analyse-Ablauf.
 *
 * HERAUSGELOEST AUS handle-process-job.js am 31.08.2026 (Punkt 3 des
 * Nachtlaufs). Die Datei war auf 680 Zeilen gewachsen und mischte die Annahme
 * des Auftrags, die beiden damaligen Analysewege und die kleinen Helfer, die
 * beide brauchten. (Der Drei-Aufruf-Weg ist seit 10.09.2026 ausgebaut.)
 *
 * WAS HIER STEHT: Fragen mit einer Antwort. Ist ein Merkmal eingeschaltet?
 * Ist dieser Fehler ein Kontingent-Problem? Wie sieht die Ersatzbeschreibung
 * aus, wenn keine erzeugt wurde?
 *
 * DAS MUSTER "...Safe": Jede Flag-Abfrage faengt ihren eigenen Fehler ab und
 * liefert einen Vorgabewert. Grund: Ein nicht erreichbares Merkmal darf eine
 * laufende Analyse nicht abbrechen — das Kind sieht sonst einen Fehler, weil
 * eine Einstellung nicht gelesen werden konnte. Welcher Vorgabewert richtig
 * ist, steht bei jeder Funktion einzeln.
 */

const { isBeastAdsCallEnabled } = require("./feature-flags");
const { nurBekannteKarte } = require("./protokoll-ohne-inhalt");
const { lokalSchalterAn } = require("./lokale-schalter");

/** Die Attrappe gibt es nur ausserhalb der Produktion — dort liefert
   lokalSchalterAn immer "aus" (siehe lokale-schalter.js).
   @returns {typeof import("./mistral")} */
function getMistral() {
  return /** @type {typeof import("./mistral")} */ (
    lokalSchalterAn("MISTRAL_MOCK") ? require("./mistral-mock") : require("./mistral")
  );
}

/** Kinderschutz-Bericht: IMMER loggen, nicht nur bei einem Treffer (Audit
   SEC-001): Ein systematischer Ausfall (kein erkanntes Alter) erzeugte sonst
   exakt null Spuren und waere von "alles sauber" nicht zu unterscheiden.
   `alter: null` ist die wichtigste dieser Zeilen.

   ESKALATION (Kurzaudit 2026-08-11, SEC-108): Taucht ein Begriff der HARTEN
   Stufe (Pornografie, Waffen, Extremismus) im Fliesstext auf, ist das kein
   Zaehlfall, sondern ein Regelbruch des Modells — dann geht zusaetzlich eine
   ERROR-Zeile raus, die den vorhandenen E-Mail-Alarm ausloest (processJob
   steht im Alarmfilter). Die minor-Stufe bleibt bewusst ein stiller Zaehler:
   Sie schlaegt regelmaessig auf den Lerninhalt selbst an ("Ratenzahlung" im
   Beast-Text, gemessen 2026-08-11).

   Nimmt BEWUSST keine Vorgangskennung entgegen (26.09.2026): Was nicht
   uebergeben wird, kann nicht ins Log rutschen.
   @param {Kinderschutzbericht} safety
   @param {string} lang */
function loggeMinorSafety(safety, lang) {
  console.log(
    JSON.stringify({
      step: "minor-safety",
      /* PRIV-2026-09-10-02: OHNE Vorgangskennung (traceId). Diese Zeile liegt
         30 Tage im Diagnose-Speicher `client-diagnostics`, und dort tragen
         die Browser-Meldungen (client-error, client-telemetry) dieselbe
         Kennung samt Geraeteklasse. Mit ihr liesse sich die Altersschaetzung
         einer Analyse mit dem Geraet verbinden — im Workshop fuehren Uhrzeit
         und Geraet auf ein bestimmtes Kind. Seit 26.09.2026 gilt das fuer
         jede Zeile desselben Aufrufs: Cloud Run versieht sie alle mit demselben
         Label `execution_id` (siehe handle-process-job.js, "AB HIER KEINE
         KENNUNG IM LOG").
         Die Feldmenge folgt dem Datenschutztext (Kinderschutz-Auswertung:
         Alter, Filterentscheidung, ob ein Sperrwort vorkam) — deshalb seit 26.09.2026 ohne
         Sprache; die steht nur noch in der Alarmzeile unten (Betriebsprotokoll).
         Festgeschrieben in alters-obergrenze.test.js, gegen den Text geprueft
         in public/__tests__/datenschutz-deckung.test.js. */
      /* `alter` ist die Untergrenze der Schaetzung, `alterBis` (seit
         25.09.2026) ihr oberes Ende. Erst beide zusammen sagen, ob eine
         Spanne ein bekanntes Klassenalter einschliesst. */
      alter: safety.alter,
      alterBis: safety.alterBis ?? null,
      minderjaehrig: safety.minderjaehrig,
      /* Seit 17.09.2026: Altersversuch ohne lesbare Zahl (abgeschriebene
         Formatvorlage oder Alter ohne Ziffer)? Zaehlt, wie oft das vorkommt;
         dann greift Stufe 2 (minor-safety.js). Nur Ja/Nein. */
      alterUnlesbar: safety.alterUnlesbar === true,
      entfernt: safety.entfernt.length,
      gruende: [...new Set(safety.entfernt.map((e) => e.grund))],
      /* Treffer im Fliesstext, je Stufe. Ein Wort der harten Liste nimmt bei
         moeglicherweise Minderjaehrigen seit 09.11.2026 den ganzen Satz mit
         (minor-safety.js, ohneHarteSaetze); gemeldet wird es weiterhin. */
      durchgerutscht: safety.durchgerutscht.length,
      durchgerutschtGruende: [...new Set(safety.durchgerutscht.map((d) => d.grund))],
      /* Welches Wort der Sperrliste in welchem Feld stand, steht seit
         27.09.2026 NICHT mehr in der Zeile: Der Datenschutztext nennt nur,
         OB ein Wort vorkam. Die Anzahlen und Gruende oben sagen das. Dazu die
         Anzahl der Werbeeintraege je Modus, wie das Kind sie nach dem Filter
         sieht. */
      werbung: safety.werbung || {},
      gekappt: (safety.gekappt || []).length,
    })
  );

  const harteTreffer = safety.durchgerutscht.filter((d) => d.grund === "immer");
  if (harteTreffer.length) {
    /* Nur Feldnamen, keine Inhalte und keine Kennung: Der Einzelfall ist per
       Design nicht rekonstruierbar (Foto geloescht, Job verfaellt). Die
       Meldung sagt allein: die Prompt-Regel haelt nicht mehr — mit
       Demo-Fotos nachtesten. Eine Vorgangskennung hier waere ueber das
       gemeinsame Aufruf-Label mit der Altersschaetzung verbunden. */
    console.error(
      JSON.stringify({
        step: "minor-safety-durchbruch",
        lang,
        felder: harteTreffer.map((d) => `${d.modus}.${nurBekannteKarte(d.feld)}`),
      })
    );
  }
}

/** @param {KiProfil|null} normalProfile */
function buildPseudoDescription(normalProfile) {
  if (!normalProfile) return "";
  const parts = [normalProfile.profileText || ""];
  const cats = normalProfile.categories || {};
  for (const key of Object.keys(cats)) {
    if (cats[key] && cats[key].value) parts.push(cats[key].value);
  }
  return parts.filter(Boolean).join(" ").trim();
}

/* Ist der Schalter nicht lesbar, laeuft der Zweitaufruf wie im Normalbetrieb
   weiter — eine Kostenoptimierung darf keinen Funktionsausfall ausloesen. */
async function isBeastAdsCallEnabledSafe() {
  try {
    return await isBeastAdsCallEnabled();
  } catch (err) {
    console.log(JSON.stringify({ warning: "beast-ads-flag-read-error", error: /** @type {Fehler} */ (err).message }));
    return true;
  }
}

/** Hat dieses Profil ueberhaupt Karten? Die Frage steht an mehreren Stellen im
   Ablauf — ein leeres Profil ist kein Fehler, aber auch kein Ergebnis.
   @param {KiProfil|null|undefined} obj */
const hasCategories = (obj) =>
  obj && obj.categories && typeof obj.categories === "object" && Object.keys(obj.categories).length > 0;

module.exports = {
  isBeastAdsCallEnabledSafe,
  getMistral,
  buildPseudoDescription,
  loggeMinorSafety,
  hasCategories,
};
