import { test, expect } from "@playwright/test";

/* Die Bitte um eine Spende richtet sich nur an Menschen, die Workshops leiten
 * (Entscheidung vom 23.12.2026). Teilnehmende sitzen meist am Handy und sollen
 * sie dort nie sehen, auch nicht im Querformat. */

const SPENDEN = 'a[href*="buymeacoffee.com"]:visible';

for (const [geraet, width, height] of [
  ["kleines Handy hochkant", 360, 640],
  ["Handy hochkant", 430, 932],
  ["Handy quer", 844, 390],
  ["großes Handy quer", 956, 440],
]) {
  test(`Spendenzeile: am ${geraet} (${width} × ${height}) unsichtbar`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await expect(page.locator(".wortmarke").first()).toBeVisible();
    await expect(page.locator(SPENDEN)).toHaveCount(0);
  });
}

for (const [geraet, width, height] of [
  ["Tablet hochkant", 768, 1024],
  ["Tablet quer", 1024, 768],
  ["Laptop", 1280, 600],
]) {
  test(`Spendenzeile: am ${geraet} (${width} × ${height}) genau einmal zu sehen`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await expect(page.locator(SPENDEN)).toHaveCount(1);
    await expect(page.locator(`.spenden-zeile ${SPENDEN}`)).toHaveAttribute("href", "https://buymeacoffee.com/malzime");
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
