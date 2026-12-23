import { test, expect } from "@playwright/test";

/* Die Fußzeile hat für jede Breite eine feste Anordnung (Wunsch vom
 * 23.12.2026: kein zufälliger Umbruch). Geprüft wird, was man sieht: ganze
 * Zeilen, saubere Reihen, nichts klebt oder ragt hinaus. */

const SEITEN = [
  "/?lang=de",
  "/?lang=en",
  "/stats.html?lang=de",
  "/kurzvorstellung.html",
  "/impressum.html",
  "/datenschutz.html",
  "/nutzungsbedingungen.html",
  "/barrierefreiheit.html",
  "/en/introduction.html",
  "/en/legal-notice.html",
  "/en/privacy.html",
  "/en/terms.html",
  "/en/accessibility.html",
];

const ANORDNUNG = [
  { breite: 320, reihen: [2, 2, 2], markeDarunter: true },
  { breite: 360, reihen: [2, 2, 2], markeDarunter: true },
  { breite: 430, reihen: [2, 2, 2], markeDarunter: true },
  { breite: 600, reihen: [6], markeDarunter: true },
  { breite: 768, reihen: [6], markeDarunter: true },
  { breite: 960, reihen: [6], markeDarunter: false },
  { breite: 1280, reihen: [6], markeDarunter: false },
];

for (const { breite, reihen, markeDarunter } of ANORDNUNG) {
  test(`Fußzeile: feste Anordnung bei ${breite} px auf allen Seiten`, async ({ page }) => {
    await page.setViewportSize({ width: breite, height: 800 });
    for (const pfad of SEITEN) {
      await page.goto(pfad);
      await page.evaluate(() => document.fonts.ready);
      const m = await page.locator(".site-footer").evaluate((fuss) => {
        const kasten = (e) => e.getBoundingClientRect();
        const mitte = (r) => r.top + r.height / 2;
        const links = [...fuss.querySelectorAll(".footer-links a")].map(kasten);
        const jeReihe = {};
        for (const l of links) jeReihe[Math.round(mitte(l))] = (jeReihe[Math.round(mitte(l))] || 0) + 1;
        const marke = fuss.querySelector(".footer-marke-zeile");
        const bereich = document.createRange();
        bereich.selectNodeContents(marke);
        const zeilen = [...bereich.getClientRects()].map(mitte);
        const github = kasten(fuss.querySelector(".footer-github svg"));
        return {
          reihen: Object.values(jeReihe),
          markeSprung: Math.max(...zeilen) - Math.min(...zeilen),
          markeOben: kasten(marke).top,
          linksUnten: Math.max(...links.map((l) => l.bottom)),
          abstand: github.left - bereich.getBoundingClientRect().right,
          githubVersatz: Math.abs(mitte(github) - mitte(kasten(marke))),
          hinaus: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(m.reihen, `${pfad}: Reihen der Links`).toEqual(reihen);
      expect(m.markeSprung, `${pfad}: „© … malziland“ ist zerrissen`).toBeLessThan(4);
      expect(m.markeOben > m.linksUnten, `${pfad}: Marke unter den Links`).toBe(markeDarunter);
      expect(m.abstand, `${pfad}: das GitHub-Zeichen klebt am Text`).toBeGreaterThanOrEqual(16);
      expect(m.githubVersatz, `${pfad}: GitHub-Zeichen nicht auf Höhe der Zeile`).toBeLessThanOrEqual(2);
      expect(m.hinaus, `${pfad}: ragt aus dem Bild`).toBeLessThanOrEqual(0);
    }
  });
}

test("Fußzeile: GitHub-Zeichen und malziland sind benannt und öffnen einen eigenen Tab", async ({ page }) => {
  for (const [pfad, name] of [
    ["/?lang=de", "Open Source auf GitHub"],
    ["/?lang=en", "Open Source on GitHub"],
    ["/impressum.html", "Open Source auf GitHub"],
    ["/en/legal-notice.html", "Open Source on GitHub"],
  ]) {
    await page.goto(pfad);
    const github = page.locator(".site-footer").getByRole("link", { name });
    await expect(github, pfad).toHaveAttribute("href", "https://github.com/malziland/malzime");
    await expect(github).toHaveAttribute("title", name);
    await expect(github).toHaveAttribute("target", "_blank");
    const marke = page.locator(".footer-marke");
    await expect(marke).toHaveAttribute("target", "_blank");
    await expect(marke).toHaveCSS("color", "rgb(21, 100, 128)");
    await expect(marke).toHaveCSS("font-weight", "700");
    await expect(marke).toHaveCSS("text-decoration-line", "none");
    await marke.hover();
    await expect(marke).toHaveCSS("text-decoration-line", "none");
  }
});
