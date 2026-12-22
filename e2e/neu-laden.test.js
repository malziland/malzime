import { test, expect } from "@playwright/test";

/* global window, sessionStorage */

/* Zwei Knoepfe laden die Seite neu. Das kann nur ein echter Browser zeigen
   (Schluss-Audit 22.12.2026). */

const PROFIL = {
  profileText: "Du magst Rad fahren.",
  categories: { alter_geschlecht: { label: "Alter", value: "Du bist erwachsen", confidence: 0.8 } },
  ad_targeting: ["Fahrrad"],
  manipulation_triggers: ["Countdown"],
};
const ERGEBNIS = {
  profiles: { normal: PROFIL, boost: PROFIL },
  privacyRisks: [],
  exif: {},
  meta: { mode: "multimodal", subject: "HUMAN" },
};
const seiteNeu = (page) => page.evaluate(() => window.vorDemNeuladen !== true);

test("Wartungsfenster: Der Knopf laedt die Seite neu", async ({ page }) => {
  let wartung = true;
  await page.route("**/api/stats", (weg) =>
    weg.fulfill({ json: { maintenance: { enabled: wartung }, current: { limitActive: false } } })
  );
  await page.goto("/");
  await expect(page.locator("#maintenanceModal")).toHaveClass(/active/);
  await page.evaluate(() => (window.vorDemNeuladen = true));
  wartung = false;
  await page.locator("#maintenanceReload").click();
  await expect.poll(() => seiteNeu(page).catch(() => false)).toBe(true);
  await expect(page.locator("#maintenanceModal")).not.toHaveClass(/active/);
});

test("nach dem Neuladen ohne Foto: Der Sprachwechsel fuehrt auf eine leere Startseite", async ({ page }) => {
  await page.route("**/api/stats", (weg) => weg.fulfill({ json: { current: { limitActive: false } } }));
  await page.route("**/api/job-status**", (weg) => weg.fulfill({ json: { status: "done", result: ERGEBNIS } }));
  await page.goto("/impressum");
  await page.evaluate(() => {
    sessionStorage.setItem("malzime.queueJobId", "ALT");
    sessionStorage.setItem("malzime.queueResultToken", "ticket");
  });
  await page.goto("/");
  await expect(page.locator(".verdict-text")).toContainText("Rad fahren");
  await page.evaluate(() => (window.vorDemNeuladen = true));
  await page.locator('.sprach-knopf[data-lang="de"]').click();
  await page.locator(".sw-modal--fertig .sw-knopf--wechseln").click();
  await expect.poll(() => seiteNeu(page).catch(() => false)).toBe(true);
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(page.locator(".verdict-text")).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("malzime.queueJobId"))).toBeNull();
});
