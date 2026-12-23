import { test, expect } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/* ── Der Kopfbereich: Wortmarke, Sprachumschalter, Überschrift, Tab-Zeichen ──
 *
 * ANLASS: Am 2026-08-19 kam die Wortmarke dazu. Der Nutzer hat dabei DREI
 * Fehler gefunden, die ich zuvor als „geprüft" gemeldet hatte — allen dreien
 * lag derselbe Denkfehler zugrunde: Ich hatte den MECHANISMUS gemessen und
 * nicht die WIRKUNG.
 *
 *   1. „Auf diesen Seiten sehe ich überhaupt kein Logo."
 *   2. „Der Sprachumschalter ist auf der Startseite auf Höhe des Logos, auf
 *       den Unterseiten nicht."
 *   3. „Die Überschrift klebt direkt unter dem Logo." — und das war der
 *       schlimmste: Der Abstand hing an `.seiten-kopfzeile`, die auf der
 *       Startseite erst JavaScript erzeugt. In meinem Browser lief das Skript,
 *       in seinem nicht. Ich maß 66 px und meldete „erledigt", während er
 *       etwas anderes sah.
 *
 * Diese Datei hält alles drei fest — und prüft ausdrücklich auch den Fall OHNE
 * das Skript, weil genau dort der Fehler saß.
 *
 * Basis ist das Arbeitsverzeichnis, nicht `import.meta.url`: Playwright lädt
 * Testdateien nicht als echte ES-Module, `import.meta` wirft dort.
 */

const PUBLIC = join(process.cwd(), "public");

function alleSeiten(unter = "") {
  const treffer = [];
  for (const e of readdirSync(join(PUBLIC, unter), { withFileTypes: true })) {
    const rel = unter ? `${unter}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (["__tests__", "node_modules", "fonts", "img", "js", "locales", "lib"].includes(e.name)) continue;
      treffer.push(...alleSeiten(rel));
    } else if (e.name.endsWith(".html")) {
      treffer.push("/" + rel);
    }
  }
  return treffer.sort();
}

const SEITEN = alleSeiten();

/* Die Zahlen-Seite und die Startseite fragen /api/stats. Der Testserver
   liefert die Schnittstelle nicht; ohne diese Antwort zeigte die Zahlen-Seite
   ihre Fehlerzeile, und der Test mäße eine andere Seite als die, die live
   steht. Der Sprachumschalter hängt seit dem 10.09.2026 nicht mehr daran. */
async function statsStellen(page) {
  await page.route("**/api/stats", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        current: { count: 6, limit: 500, limitActive: false, retryAfterSeconds: 0 },
        totals: { today: 6, week: 26, month: 172, allTime: 5129 },
      }),
    })
  );
}

test.describe("Kopfbereich", () => {
  test("Messmittel: die Seitensuche findet die ausgelieferten Seiten", () => {
    /* Positivkontrolle. Fände sie nichts, liefen die Schleifen unten still
       leer und alles wäre grün, ohne gemessen zu haben. */
    expect(SEITEN.length, `gefunden: ${SEITEN.join(", ")}`).toBeGreaterThanOrEqual(10);
    expect(SEITEN).toContain("/index.html");
    expect(SEITEN).toContain("/en/privacy.html");
  });

  for (const pfad of SEITEN) {
    test(`Wortmarke steht auf ${pfad}`, async ({ page }) => {
      await statsStellen(page);
      await page.goto(pfad);
      const marke = page.locator(".wortmarke");
      await expect(marke, "keine Wortmarke — der Nutzer sah hier gar kein Logo").toHaveCount(1);
      await expect(marke).toBeVisible();
      /* Sie muss als EIN Wort lesbar sein: `malzi` und der Kasten stehen ohne
         Leerzeichen nebeneinander, der Abstand kommt aus `gap`. Ein Screenreader
         liest sonst „malzi, M E". */
      expect((await marke.innerText()).replace(/\s+/g, "")).toBe("malziME");
    });
  }

  test("Wortmarke und Sprachumschalter liegen auf gleicher Höhe — auf JEDER Seite", async ({ page }) => {
    await statsStellen(page);
    const versatz = [];
    for (const pfad of SEITEN) {
      await page.goto(pfad);
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator(".sprach-pille")).toHaveCount(1);
      const v = await page.evaluate(() => {
        const w = document.querySelector(".wortmarke").getBoundingClientRect();
        const p = document.querySelector(".sprach-pille").getBoundingClientRect();
        return Math.round(p.top + p.height / 2 - (w.top + w.height / 2));
      });
      if (Math.abs(v) > 2) versatz.push(`${pfad}: ${v} px`);
    }
    expect(versatz, "Umschalter nicht auf Logo-Höhe").toEqual([]);
  });

  /* AUSNAHME, bewusst und sichtbar (KERN 12): Die Kurzvorstellung ist eine
     Landeseite mit Verlaufs-Kopf — dort sitzt die Überschrift IM Farbkasten,
     nicht auf der Textkante. Sie kann die gemeinsame Höhe nicht einhalten,
     ohne den Kopf aufzugeben. Die Regel schützt vor Sprüngen beim Wechsel
     zwischen den gleichartigen Text- und Rechtsseiten; eine bewusst anders
     gebaute Landeseite ist kein solcher Fall.
     Die Ausnahme wird bei JEDEM Lauf ausgegeben — eine Ausnahme, die niemand
     mehr sieht, ist nach zwei Monaten der Normalzustand. */
  const LANDESEITEN = ["/kurzvorstellung.html", "/en/introduction.html"];
  /* Zweite Ausnahme (23.12.2026): Die Unterseiten tragen über der Überschrift
     die Zeile „Zur Startseite“, die Startseite selbst braucht keine. */
  const HOEHEN_AUSNAHMEN = [...LANDESEITEN, "/index.html"];

  test("alle Überschriften der Unterseiten stehen auf derselben Höhe", async ({ page }) => {
    await statsStellen(page);
    console.log(`[kopfbereich] Höhenregel ausgenommen: ${HOEHEN_AUSNAHMEN.join(", ")} `);
    const hoehen = {};
    for (const pfad of SEITEN.filter((p) => !HOEHEN_AUSNAHMEN.includes(p))) {
      await page.goto(pfad);
      await page.evaluate(() => document.fonts.ready);
      /* ANLASS 30.08.2026, durch das erste Fehlerbild der CI geklaert: Die
         Zahlen-Seite fiel wiederholt mit 136 statt 115 auf. Das Bild zeigte
         sie auf ENGLISCH und halb aufgebaut ("NaN Analyses in the last hour").

         Grund: /stats.html ist die EINZIGE Seite, die in beiden Sprachen
         dieselbe Datei ist — sie wird erst nach dem Laden uebersetzt. Alle
         anderen existieren getrennt und stehen sofort richtig. Playwright
         meldet dem Browser Englisch, die Uebersetzung laeuft also immer, und
         sie verschiebt das Layout. `document.fonts.ready` sagt darueber
         nichts.

         Gewartet wird deshalb auf LAYOUT-RUHE: Die Lage der Ueberschrift muss
         ueber zwei aufeinanderfolgende Bilder gleich bleiben. Das faengt jede
         Bewegung ab, gleich wodurch sie ausgeloest wird — und macht den Test
         unabhaengig davon, wie schnell der Laeufer gerade ist.

         Die Zusicherung darunter bleibt unveraendert; korrigiert wird nur der
         Zeitpunkt der Messung. */
      hoehen[pfad] = await page.evaluate(async () => {
        const messen = () => Math.round(document.querySelector("h1").getBoundingClientRect().top);
        const bild = () => new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f)));
        let vorher = messen();
        for (let i = 0; i < 40; i += 1) {
          await bild();
          const jetzt = messen();
          if (jetzt === vorher) return jetzt;
          vorher = jetzt;
        }
        return vorher;
      });
    }
    const werte = [...new Set(Object.values(hoehen))];
    /* Positivkontrolle: Wären alle 0, hätte nichts gemessen. */
    expect(werte[0]).toBeGreaterThan(50);
    /* Zweite Positivkontrolle: Eine Ausnahme, die auf eine nicht mehr
       vorhandene Seite zeigt, nimmt still nichts mehr aus — und niemand
       merkt, dass die Liste veraltet ist. */
    for (const a of HOEHEN_AUSNAHMEN) {
      expect(SEITEN, `Ausnahme ${a} zeigt ins Leere — Seite gibt es nicht mehr`).toContain(a);
    }
    /* Und sie darf nicht alles ausnehmen. */
    expect(Object.keys(hoehen).length, "alle Seiten ausgenommen — der Test misst nichts").toBeGreaterThanOrEqual(8);
    expect(werte, `Überschriften auf verschiedenen Höhen: ${JSON.stringify(hoehen)}`).toHaveLength(1);
  });

  test("BUG-2026-08-21-03: die Überschrift bleibt an Ort und Stelle, auch wenn die Zahlen nicht laden", async ({
    page,
  }) => {
    /* Der Fehlerhinweis der Zahlen-Seite stand ZWISCHEN Augenbraue und
       Überschrift und war nur mit `display: none` versteckt. Sobald er erschien
       — also genau dann, wenn die Zahlen nicht luden —, schob er die Überschrift
       um 21 Bildpunkte nach unten: derselbe Sprung, den v3.8.1 schon einmal
       behoben hat, nur diesmal an einen Fehlerfall gekoppelt. In der Pipeline
       fiel er auf, weil dort kein Backend antwortet; wer die Seite bei einer
       Störung öffnet, sah ihn ebenso. */
    await statsStellen(page);

    await page.route("**/api/stats", (r) => r.fulfill({ status: 500, body: "kaputt" }));
    await page.goto("/stats.html");
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator("#statsError")).toBeVisible();
    const mitFehler = await page.evaluate(() => Math.round(document.querySelector("h1").getBoundingClientRect().top));

    await page.unroute("**/api/stats");
    await page.goto("/impressum.html");
    await page.evaluate(() => document.fonts.ready);
    const referenz = await page.evaluate(() => Math.round(document.querySelector("h1").getBoundingClientRect().top));

    expect(mitFehler, `Überschrift springt bei Fehler: ${mitFehler} statt ${referenz}`).toBe(referenz);
  });

  test("der Abstand hält auch OHNE das Umschalter-Skript", async ({ page }) => {
    /* DER FEHLER VOM 2026-08-19. Der Abstand hing an `.seiten-kopfzeile`, die
       auf der Startseite erst js/sprachumschalter.js erzeugt. Lief das Skript
       nicht — blockiert, zu spät, veraltet im Zwischenspeicher —, fiel der
       Abstand weg und die Überschrift rutschte an die Wortmarke.

       Ein Abstand darf nicht davon abhängen, ob ein Skript durchläuft. */
    await statsStellen(page);
    await page.goto("/index.html");
    await page.evaluate(() => document.fonts.ready);
    /* Die Kopfleiste steht seit dem 23.12.2026 fertig im HTML; das Skript setzt
       nur noch den Umschalter hinein. Gewartet wird deshalb auf ihn. */
    await expect(
      page.locator(".seiten-kopfzeile .sprach-pille"),
      "ohne Umschalter prüft der Vergleich nichts"
    ).toHaveCount(1);
    const mit = await page.evaluate(() => Math.round(document.querySelector("h1").getBoundingClientRect().top));

    const ohne = await page.context().newPage();
    await ohne.route("**/js/sprachumschalter.js*", (r) => r.abort());
    await ohne.goto("/index.html");
    await ohne.evaluate(() => document.fonts.ready);
    /* Hier ist die Abwesenheit die Aussage — kurz warten, damit ein verspaetetes
       Skript den Test nicht faelschlich bestehen laesst. */
    await ohne.waitForTimeout(600);
    await expect(ohne.locator(".sprach-pille"), "Umschalter trotz blockiertem Skript da?").toHaveCount(0);
    const ohneWert = await ohne.evaluate(() => Math.round(document.querySelector("h1").getBoundingClientRect().top));
    await ohne.close();

    expect(ohneWert, `mit Skript ${mit} px, ohne ${ohneWert} px — der Abstand hängt am Skript`).toBe(mit);
  });

  test("das Tab-Zeichen bleibt in beiden Modi dasselbe und wird ausgeliefert", async ({ page }) => {
    await statsStellen(page);
    await page.goto("/index.html");
    const zeichen = () => page.locator("link[rel='icon']").evaluateAll((els) => els.map((e) => e.href));
    const vorher = await zeichen();
    expect(vorher.length, "keine Zeichen verlinkt, der Vergleich prüft nichts").toBeGreaterThan(1);
    for (const adresse of vorher) expect((await page.request.get(adresse)).status(), adresse).toBe(200);
    await page.locator("#biasSwitch").click({ force: true });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(await zeichen()).toEqual(vorher);
  });
});
