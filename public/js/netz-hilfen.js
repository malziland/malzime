/* ── Netz- und Warte-Hilfen des Analyse-Ablaufs ─────────────────────────
   Bis 07.10.2026 Teil von js/api.js; das Verhalten ist unverändert. Hier
   steht, was mit dem Ablauf selbst nichts zu tun hat: ein Aufruf mit
   Zeitgrenze, das Warten auf den nächsten Takt und eine schlichte Pause. */

/** @param {number} ms
 * @returns {Promise<void>} */
export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Laesst ein Versprechen nach `ms` scheitern, wenn es bis dahin nicht fertig
   ist. Beendet wird dadurch nur das WARTEN; die Arbeit dahinter laeuft weiter.
   @template T
   @param {Promise<T>} versprechen
   @param {number} ms
   @param {() => Error} [fehler]
   @returns {Promise<T>} */
export function mitFrist(versprechen, ms, fehler = () => new Error("zeitgrenze")) {
  /** @type {Zeitgeber|undefined} */
  let uhr;
  /** @type {Promise<never>} */
  const frist = new Promise((_, scheitere) => {
    uhr = setTimeout(() => scheitere(fehler()), ms);
  });
  return Promise.race([versprechen, frist]).finally(() => clearTimeout(uhr));
}

/* Ein kurzer Antwort-Rumpf (Zusage oder Ablehnung beim Einreihen) ist mit den
   Kopfzeilen praktisch da. Kommt er so lange nicht, kommt er nicht mehr. */
export const KURZER_RUMPF_MS = 15000;

/** BUG-003 (offen seit dem KURZAUDIT 07/2026, geschlossen 08/2026): Der Timer
   lief frueher im `.finally()` der fetch-Promise aus — also sobald die
   Kopfzeilen da waren. Bricht die Verbindung danach mitten im Antwort-Rumpf ab,
   ohne sich zu schliessen (typisch beim Zellenwechsel im Schulgebaeude), settelt
   `resp.json()` nie und die Warteschleife friert lautlos ein.
   Jetzt laeuft der Timer weiter, bis der Rumpf gelesen ist: `fetchWithTimeout`
   liefert die Antwort samt einer `jsonMitTimeout()`-Methode, die den Abbruch
   mit abdeckt.
   `abbruch` (wahlfrei): ein Abbruch-Schalter des Aufrufers. Loest er aus,
   endet auch dieser Aufruf — getrennt vom Zeitlimit, damit der Aufrufer
   beides auseinanderhalten kann.
   @param {string} url
   @param {RequestInit} options
   @param {number} timeoutMs
   @param {AbortController} [abbruch]
   @returns {Promise<Netzantwort>} */
export function fetchWithTimeout(url, options, timeoutMs, abbruch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const weitergeben = () => controller.abort();
  if (abbruch) {
    if (abbruch.signal.aborted) controller.abort();
    else abbruch.signal.addEventListener("abort", weitergeben, { once: true });
  }
  return fetch(url, { ...options, signal: controller.signal }).then(
    (resp) => {
      const roh = typeof resp.json === "function" ? resp.json.bind(resp) : null;
      /* Bei Fehlerantworten endet die Zeitgrenze hier: Wer ihren kleinen Rumpf
         liest, setzt eine eigene, kurze (mitFrist, KURZER_RUMPF_MS). Nur im
         Erfolgsfall bleibt sie scharf, bis der Rumpf gelesen ist. */
      if (!resp.ok || !roh) clearTimeout(timer);
      /* P1-K06: Hat der Server zugesagt, wird der Rumpf auch nach einem Abbruch
         zu Ende gelesen — nur damit laesst sich der Auftrag noch abmelden. */
      if (resp.ok && abbruch) abbruch.signal.removeEventListener("abort", weitergeben);
      /** @type {Netzantwort} */ (resp).jsonMitTimeout = roh
        ? () => roh().finally(() => clearTimeout(timer))
        : () => Promise.reject(new Error("Antwort ohne JSON-Rumpf"));
      return /** @type {Netzantwort} */ (resp);
    },
    (err) => {
      clearTimeout(timer);
      throw err;
    }
  );
}

/**
 * Wartet bis zum nächsten Poll — weckt aber sofort auf, sobald der Tab wieder
 * sichtbar wird. Hintergrund: Browser drosseln Timer in versteckten Tabs
 * massiv (am Handy frieren sie ganz ein). Ohne dieses Aufwecken holt ein
 * zurückkehrender Nutzer sein längst fertiges Ergebnis erst nach der
 * gedrosselten Verzögerung ab — das fühlt sich wie Minuten totes Warten an.
 * Mit dem visibilitychange-Wecker erscheint das Ergebnis ~1 s nach Rückkehr.
 * Der Listener wird pro Wartezyklus sauber wieder abgemeldet.
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function waitForNextPoll(ms) {
  return new Promise((resolve) => {
    let settled = false;
    /** @type {Zeitgeber|undefined|null} */
    let timer = null;
    const onVisible = () => {
      if (document.visibilityState === "visible") finish();
    };
    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", finish);
      resolve();
    }
    timer = setTimeout(finish, ms);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", finish); /* wieder verbunden: gleich fragen (P1-K07) */
  });
}
