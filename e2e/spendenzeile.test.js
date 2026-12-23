import { test, expect } from "@playwright/test";

/* Die Bitte um eine Spende spricht im Text nur Menschen an, die Workshops
 * leiten, und ist auf jedem Gerät zu sehen (Entscheidung vom 23.12.2026). Der
 * Knopf steht immer neben dem Text, nie darunter. */

const SPENDEN = 'a[href*="buymeacoffee.com"]:visible';

for (const [width, height] of [
  [320, 640],
  [360, 640],
  [390, 844],
  [599, 900],
  [844, 390],
  [1280, 800],
]) {
  test(`Spendenzeile: bei ${width} × ${height} genau einmal, Knopf neben dem Text`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    for (const [sprache, anrede] of [
      ["de", "Du setzt malziME in deinen Workshops ein?"],
      ["en", "Do you use malziME in your workshops?"],
    ]) {
      await page.goto(`/?lang=${sprache}`);
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator(SPENDEN)).toHaveCount(1);
      const zeile = page.locator(".spenden-zeile");
      await expect(zeile).toContainText(anrede);
      await expect(zeile.locator("a")).toHaveAttribute("href", "https://buymeacoffee.com/malzime");
      const m = await zeile.evaluate((el) => {
        const text = el.querySelector("p").getBoundingClientRect();
        const knopf = el.querySelector("a").getBoundingClientRect();
        return {
          daneben: knopf.left >= text.right,
          mittig: Math.abs(knopf.top + knopf.height / 2 - (text.top + text.height / 2)),
          hoehe: knopf.height,
          zeilen: Math.round(text.height / parseFloat(getComputedStyle(el.querySelector("p")).lineHeight)),
          hinaus: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(m.daneben, `${sprache}: Knopf steht nicht neben dem Text`).toBe(true);
      expect(m.mittig, `${sprache}: Knopf nicht mittig zum Text`).toBeLessThanOrEqual(1);
      expect(m.hoehe, `${sprache}: Knopf zu klein zum Antippen`).toBeGreaterThanOrEqual(44);
      expect(m.zeilen, `${sprache}: Text wird zur schmalen Spalte`).toBeLessThanOrEqual(5);
      expect(m.hinaus, `${sprache}: ragt aus dem Bild`).toBeLessThanOrEqual(0);
    }
  });
}

test("Spenden: auf Stats genau eine Bitte, auf allen anderen Unterseiten keine", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/stats.html");
  await expect(page.locator(SPENDEN)).toHaveCount(1);
  for (const pfad of [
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
  ]) {
    await page.goto(pfad);
    await expect(page.locator(".site-footer")).toBeVisible();
    await expect(page.locator('a[href*="buymeacoffee.com"]'), pfad).toHaveCount(0);
  }
});
