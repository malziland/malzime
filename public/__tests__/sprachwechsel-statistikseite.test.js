/* Sprachwechsel auf der Statistikseite, mit der echten stats.html und den
   echten Modulen. Die Seite hat keine Statuszeile; bis 22.12.2026 brach der
   Wechsel dort beim Neuschreiben der Statuszeile ab, und die Ansage „Sprache
   gewechselt“ fuer Screenreader kam nie. Gefunden von der Typpruefung. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const lies = (...pfad) => readFileSync(join(import.meta.dirname, "..", ...pfad), "utf8");
const STATISTIK = {
  current: { count: 3, limit: 100, hourlyTotal: 3, limitActive: false, retryAfterSeconds: 0 },
  totals: { allTime: 1234, today: 5, week: 6, month: 7 },
};

describe("Sprachwechsel auf stats.html", () => {
  const abgewiesen = [];
  const merke = (grund) => abgewiesen.push(grund);

  beforeEach(async () => {
    abgewiesen.length = 0;
    process.on("unhandledRejection", merke);
    vi.resetModules();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/stats?lang=de");
    const seite = new window.DOMParser().parseFromString(lies("stats.html"), "text/html");
    seite.querySelectorAll("script").forEach((s) => s.remove());
    document.body.innerHTML = seite.body.innerHTML;
    vi.stubGlobal("fetch", async (adresse) => {
      const pfad = String(adresse);
      const rumpf = pfad.includes("/api/stats") ? STATISTIK : JSON.parse(lies(pfad.replace(/^\//, "")));
      return { ok: true, status: 200, json: async () => rumpf };
    });
    await import("../js/stats.js");
    await vi.waitFor(() => expect(document.getElementById("totalValue").textContent).toBe("1.234"));
  });

  afterEach(() => {
    process.off("unhandledRejection", merke);
    vi.unstubAllGlobals();
  });

  it("wechselt Texte und Zahlen und sagt den Wechsel an", async () => {
    expect(document.getElementById("status")).toBeNull();
    document.querySelector('.sprach-knopf[data-lang="en"]').click();
    await vi.waitFor(() => expect(document.getElementById("totalValue").textContent).toBe("1,234"));
    const ansage = JSON.parse(lies("locales", "en.json"))["sprache.gewechselt"];
    await vi.waitFor(() => expect(document.querySelector('.sr-only[aria-live="polite"]').textContent).toBe(ansage));
    expect(abgewiesen).toEqual([]);
  });
});
