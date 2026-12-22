/* ── Foto einreichen, bei abgerissener Verbindung still neu versuchen ──────
   Anlass (Protokolle 17.11.–17.12.2026): Hochladen, das an der Verbindung
   scheiterte, endete sofort mit „Verbindung zum Server fehlgeschlagen“ — das
   Kind musste selbst neu tippen. Am 01.12. hat es jemand viermal in zwei
   Minuten getan. Beim Server kam in diesen Faellen nichts an (Cloud-Run-
   Messwert: keine Fehlerantwort zu den Zeitpunkten).

   Jetzt: Scheitert der Aufruf an der Verbindung (er wirft, statt zu
   antworten), versucht die Seite es bis zu zweimal neu, nach einer kurzen
   Pause. Eine ANTWORT des Servers — auch eine Fehlerantwort — wird nie
   wiederholt: Sie ist eine Entscheidung, kein Netzproblem. Reisst eine Zusage
   aber mitten im Rumpf ab, kennt die Seite die Auftragsnummer nicht; das zaehlt
   als Verbindungsfehler und wird wiederholt (P1-K06, Audit 21.12.2026).

   Doppelt angenommen wird dabei nichts: Jeder Versuch traegt dieselbe Zahl
   `einreichung`, der Server gibt fuer sie immer denselben Auftrag zurueck
   (functions/src/einreichung.js, „DASSELBE FOTO NUR EINMAL“).

   Nicht neu versucht wird,
   - wenn der Aufrufer abgebrochen hat (anderes Foto gewaehlt),
   - wenn das Geraet meldet, dass es offline ist (dafuer gibt es eine eigene,
     passendere Meldung). */

import { sleep, fetchWithTimeout, mitFrist, KURZER_RUMPF_MS } from "./netz-hilfen.js";

/* Pausen vor dem zweiten und dritten Versuch. Zwei Eintraege = hoechstens
   zwei Wiederholungen (freigegeben 17.12.2026: „bis zu zweimal neu“). */
export const WIEDERHOLUNGS_PAUSEN_MS = Object.freeze([2000, 5000]);

/**
 * @template T
 * @param {object} p
 * @param {() => Promise<T>} p.senden  ein Versuch; wirft bei Verbindungsfehler
 * @param {AbortController} [p.abbruch]       Abbruch-Schalter des Aufrufers
 * @param {(versuch: number) => void} [p.beiWiederholung]  vor jeder Wiederholung (2, 3)
 * @param {(ms: number) => Promise<void>} [p.warten]
 * @param {() => boolean} [p.istOnline]
 * @param {readonly number[]} [p.pausenMs]
 * @returns {Promise<{ antwort: T, versuche: number }>}
 */
export async function einreichenMitWiederholung({
  senden,
  abbruch,
  beiWiederholung = () => {},
  warten = sleep,
  istOnline = () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
  pausenMs = WIEDERHOLUNGS_PAUSEN_MS,
}) {
  for (let versuch = 1; ; versuch++) {
    try {
      const antwort = await senden();
      return { antwort, versuche: versuch };
    } catch (err) {
      const abgebrochen = () => Boolean(abbruch && abbruch.signal.aborted);
      if (abgebrochen() || versuch > pausenMs.length || !istOnline()) {
        /** @type {Fotofehler} */ (err).versuche = versuch;
        throw err;
      }
      beiWiederholung(versuch + 1);
      await warten(pausenMs[versuch - 1]);
      if (abgebrochen()) {
        /** @type {Fotofehler} */ (err).versuche = versuch;
        throw err;
      }
    }
  }
}

/* Die Zahl `einreichung`: zufaellig, je Foto neu, bei jedem Versuch dieselbe.
   Format nach dem Muster des Servers (16–64 Zeichen aus Buchstaben, Ziffern,
   Bindestrich). Ohne crypto.randomUUID (aeltere Browser) aus
   getRandomValues; gibt es auch das nicht, geht der Upload ohne Zahl — der
   Server vergibt die Nummer dann wie frueher, nur ohne Doppel-Schutz. */
export function neueEinreichung() {
  const c = globalThis.crypto || null;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  if (c && typeof c.getRandomValues === "function") {
    return Array.from(c.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return null;
}

/** Der Einreih-Aufruf selbst (bis 17.12.2026 in api.js): ein POST mit dem
   vorbereiteten Rumpf und der Zufallszahl, je Versuch mit Zeitgrenze. Liefert
   { antwort, daten, versuche }; `daten` ist der gelesene Rumpf einer Zusage,
   bei einer Fehlerantwort null.
   @param {{ url: string, rumpf: object, zeitgrenzeMs: number, abbruch: AbortController, beiWiederholung: (versuch: number) => void }} p
   @returns {Promise<{ antwort: Netzantwort, daten: Partial<Auftragsmarke>|null, versuche: number }>} */
export async function reiheEin({ url, rumpf, zeitgrenzeMs, abbruch, beiWiederholung }) {
  const einreichung = neueEinreichung();
  const body = JSON.stringify(einreichung ? { ...rumpf, einreichung } : rumpf);
  const { antwort: ausgang, versuche } = await einreichenMitWiederholung({
    abbruch,
    beiWiederholung,
    senden: async () => {
      const antwort = await fetchWithTimeout(
        url,
        { method: "POST", headers: { "Content-Type": "application/json" }, body },
        zeitgrenzeMs,
        abbruch
      );
      return {
        antwort,
        daten: antwort.ok
          ? await mitFrist(
              /** @type {Promise<Partial<Auftragsmarke>|null>} */ (antwort.jsonMitTimeout()),
              KURZER_RUMPF_MS
            )
          : null,
      };
    },
  });
  return { ...ausgang, versuche };
}
