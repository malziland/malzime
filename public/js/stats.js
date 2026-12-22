/* ── Stats-Seite: Lädt /api/stats und befüllt die Anzeige ── */

import { initI18n, t, getLanguage, applyTranslations } from "./i18n.js";
import { initSprachumschalter } from "./sprachumschalter.js";
import { apiUrl } from "./api-basis.js";
import { fetchWithTimeout } from "./netz-hilfen.js";

/* Danach steht die Fehlerzeile da statt leerer Felder (P1-K03). */
const STATS_FRIST_MS = 20000;

/* Projekt-Start: 5. Februar 2026 */
const PROJECT_START = new Date("2026-02-05");

/** Die zuletzt geholte Antwort. Ein Sprachwechsel zeichnet daraus neu, statt
   /api/stats noch einmal zu fragen: Die Zahlen sollen dabei dieselben bleiben,
   und ein Wechsel darf nicht an einer wackligen Leitung scheitern.
   @type {Statistikantwort|null} */
let letzteDaten = null;

/** Kennung des laufenden Countdowns. Seit die Seite mehrfach gezeichnet wird
   (Sprachwechsel), muss der alte Takt weg, bevor ein neuer beginnt — sonst
   zaehlen zwei Intervalle gleichzeitig herunter und die Anzeige springt.
   @type {ReturnType<typeof setInterval>|null} */
let countdownTakt = null;
/* UX-2026-10-03-49: Wann das Limit endet — gemerkt beim ersten Zeichnen der
   geholten Antwort. Ein Sprachwechsel zeichnet aus derselben Antwort neu; ohne
   den Endzeitpunkt begann der Rueckwaertszaehler dabei wieder beim Anfangswert
   („9:48" wurde zu „10:00"), und wer oefter umschaltete, kam nie bei null an. */
let limitEndetUm = 0;

/** @param {number} n */
function fmt(n) {
  return new Intl.NumberFormat(getLanguage()).format(n);
}

/** @param {number} allTime */
function calcAverages(allTime) {
  const now = new Date();
  /* Zwei Datumsangaben voneinander abgezogen ergeben Millisekunden; der Pruefer
     verlangt dafuer ausdruecklich Zahlen. */
  // prettier-ignore
  const days = Math.max(1, Math.floor((/** @type {number} */ (/** @type {unknown} */ (now)) - /** @type {number} */ (/** @type {unknown} */ (PROJECT_START))) / 86400000));
  const weeks = Math.max(1, Math.ceil(days / 7));
  const months = Math.max(
    1,
    (now.getFullYear() - PROJECT_START.getFullYear()) * 12 + now.getMonth() - PROJECT_START.getMonth() + 1
  );
  return {
    day: Math.round(allTime / days),
    week: Math.round(allTime / weeks),
    month: Math.round(allTime / months),
  };
}

/** @returns {Record<string, HTMLElement>} */
function elemente() {
  return /** @type {Record<string, HTMLElement>} */ ({
    liveCount: document.getElementById("liveCount"),
    totalValue: document.getElementById("totalValue"),
    todayValue: document.getElementById("todayValue"),
    weekValue: document.getElementById("weekValue"),
    monthValue: document.getElementById("monthValue"),
    avgDay: document.getElementById("avgDay"),
    avgWeek: document.getElementById("avgWeek"),
    avgMonth: document.getElementById("avgMonth"),
    limitBar: document.getElementById("limitBar"),
    limitLabels: document.getElementById("limitLabels"),
    limitFree: document.getElementById("limitFree"),
    limitBadge: document.getElementById("limitBadge"),
    limitCountdown: document.getElementById("limitCountdownStats"),
    statsError: document.getElementById("statsError"),
  });
}

/**
 * Setzt eine vorliegende Antwort in die Seite. Getrennt vom Holen, damit ein
 * Sprachwechsel dieselben Zahlen in der neuen Sprache zeigen kann, ohne die
 * Schnittstelle erneut zu fragen.
 * @param {Statistikantwort} data
 */
function zeichne(data) {
  const el = elemente();

  /* Zahlen einsetzen — hourlyTotal ist die echte Anzahl (unabhängig von Resets) */
  el.liveCount.textContent = fmt(data.current.hourlyTotal);
  el.totalValue.textContent = fmt(data.totals.allTime);
  el.todayValue.textContent = fmt(data.totals.today);
  el.weekValue.textContent = fmt(data.totals.week);
  el.monthValue.textContent = fmt(data.totals.month);

  /* Durchschnitte */
  const avg = calcAverages(data.totals.allTime);
  el.avgDay.textContent = t("stats.avgDay", { value: fmt(avg.day) });
  el.avgWeek.textContent = t("stats.avgWeek", { value: fmt(avg.week) });
  el.avgMonth.textContent = t("stats.avgMonth", { value: fmt(avg.month) });

  /* Limit-Balken */
  const pct = Math.min(100, (data.current.count / data.current.limit) * 100);
  el.limitBar.style.width = pct.toFixed(1) + "%";

  const colorClass =
    pct < 60 ? "stats-limit__bar-fill--low" : pct < 85 ? "stats-limit__bar-fill--mid" : "stats-limit__bar-fill--high";
  el.limitBar.className = "stats-limit__bar-fill " + colorClass;

  el.limitLabels.textContent = fmt(data.current.count) + " / " + fmt(data.current.limit);
  /* Eine Nachkommastelle in der Zahlform der Sprache: deutsch „12,5", englisch „12.5". */
  el.limitFree.textContent = t("stats.percentFree", {
    value: new Intl.NumberFormat(getLanguage(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
      100 - pct
    ),
  });

  /* Limit-Status */
  if (data.current.limitActive) {
    el.limitBadge.textContent = t("stats.limitReached");
    el.limitBadge.className = "stats-limit__badge stats-limit__badge--warn";
    if (data.current.retryAfterSeconds > 0) {
      if (!limitEndetUm) limitEndetUm = Date.now() + data.current.retryAfterSeconds * 1000;
      const rest = Math.max(1, Math.ceil((limitEndetUm - Date.now()) / 1000));
      startCountdown(rest, el.limitCountdown);
    }
  } else {
    el.limitBadge.textContent = t("stats.available");
    el.limitBadge.className = "stats-limit__badge stats-limit__badge--ok";
  }
}

/**
 * Holt die Antwort und zeichnet sie. Ein Fehlschlag zeigt die Fehlerzeile;
 * eine frueher gezeichnete Seite bleibt dabei stehen.
 */
async function loadStats() {
  try {
    const res = await fetchWithTimeout(apiUrl("/api/stats"), {}, STATS_FRIST_MS);
    if (!res.ok) throw new Error(/** @type {string} */ (/** @type {unknown} */ (res.status)));
    const data = /** @type {Statistikantwort} */ (await res.jsonMitTimeout());
    letzteDaten = data;
    /* Neue Antwort, neuer Endzeitpunkt (siehe limitEndetUm). */
    limitEndetUm = 0;
    zeichne(data);
  } catch (_err) {
    elemente().statsError.style.display = "block";
  }
}

/** @param {number} seconds
 * @param {HTMLElement} el */
function startCountdown(seconds, el) {
  if (!el) return;
  /* Ein Sprachwechsel zeichnet die Seite neu und landet wieder hier. Ohne das
     Abraeumen liefe der alte Takt weiter mit — zwei Intervalle auf demselben
     Feld, und die Sekunden springen. */
  if (countdownTakt) clearInterval(countdownTakt);
  el.style.display = "block";
  let remaining = seconds;

  function update() {
    const m = Math.floor(remaining / 60);
    const s = remaining % 60;
    el.textContent =
      m > 0
        ? t("stats.countdownMinutes", { time: m + ":" + String(s).padStart(2, "0") })
        : s === 1
          ? t("stats.countdownSecond")
          : t("stats.countdownSeconds", { seconds: s });
  }

  update();
  const iv = setInterval(() => {
    remaining--;
    if (remaining <= 0) {
      clearInterval(iv);
      /* Nur die eigene Kennung loeschen — ein inzwischen neu gestarteter Takt
         darf nicht mit abgeraeumt werden. */
      if (countdownTakt === iv) countdownTakt = null;
      el.textContent = t("stats.countdownDone");
      setTimeout(() => location.reload(), 2000);
      return;
    }
    update();
  }, 1000);
  countdownTakt = iv;
}

async function init() {
  await initI18n();
  applyTranslations();

  /* Diese Seite ist übersetzt, also bekommt sie den echten Umschalter — ohne
     Neuanalyse-Rückruf, hier steht nichts auf dem Spiel. Er entsteht sofort
     und VOR dem Holen der Zahlen: Scheitert /api/stats, zeigt die Seite ihre
     Fehlerzeile, und die Sprache lässt sich trotzdem wechseln.

     Ein Wechsel zeichnet auch die Felder neu, die diese Datei per textContent
     setzt; `beschriften()` erreicht nur `data-sw-key`-Elemente. Bis zum
     01.09.2026 blieben sie nach einem Wechsel deutsch stehen. */
  initSprachumschalter({ zeichneNeu: () => letzteDaten && zeichne(letzteDaten) });

  await loadStats();
}

init();
