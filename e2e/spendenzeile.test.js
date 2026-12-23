import { test, expect } from "@playwright/test";

/* Die Bitte um eine Spende spricht im Text nur Menschen an, die Workshops
 * leiten, und ist auf jedem Gerät zu sehen (Entscheidung vom 23.12.2026). Am
 * Handy steht der Knopf in voller Breite unter dem Text, sonst daneben. */

const SPENDEN = 'a[href*="buymeacoffee.com"]:visible';

for (const [width, height, lage] of [
  [320, 640, "darunter"],
  [360, 640, "darunter"],
  [390, 844, "darunter"],
  [599, 900, "darunter"],
  [600, 900, "daneben"],
  [844, 390, "daneben"],
  [1280, 800, "daneben"],
]) {
  test(`Spendenzeile: bei ${width} × ${height} genau einmal, Knopf ${lage}`, async ({ page }) => {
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
        const box = el.getBoundingClientRect();
        const rand = parseFloat(getComputedStyle(el).paddingLeft);
        return {
          lage: knopf.top >= text.bottom ? "darunter" : knopf.left >= text.right ? "daneben" : "überlappt",
          mittig: Math.abs(knopf.top + knopf.height / 2 - (text.top + text.height / 2)),
          fehltAnBreite: Math.abs(box.width - 2 * rand - knopf.width),
          hoehe: knopf.height,
          hinaus: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(m.lage, `${sprache}: Lage des Knopfs`).toBe(lage);
      if (lage === "daneben") expect(m.mittig, `${sprache}: Knopf nicht mittig zum Text`).toBeLessThanOrEqual(1);
      else expect(m.fehltAnBreite, `${sprache}: Knopf nicht so breit wie die Box`).toBeLessThanOrEqual(1);
      expect(m.hoehe, `${sprache}: Knopf zu klein zum Antippen`).toBeGreaterThanOrEqual(44);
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
