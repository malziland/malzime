/**
 * problemfaelle-fotoauswahl.test.js — welches Bild geht nach der Auswahl
 * wirklich hinaus? (Audit 21.12.2026)
 *
 * Verglichen wird der hochgeladene Bildinhalt, nicht nur, DASS etwas
 * hochgeladen wurde: Genau daran gingen die bisherigen Tests vorbei. Der
 * Vergleichswert ist jeweils derselbe Weg ohne Vorgeschichte, im selben Browser.
 * Laeuft in Chromium, Firefox und WebKit. Das Einreihen beantwortet der Test
 * mit „volle Warteschlange“: keine Analyse, und der Durchgang endet sofort.
 */
import { test, expect } from "@playwright/test";
import { join } from "node:path";
import { Buffer } from "node:buffer";

const DEMO_ORDNER = join(globalThis.process.cwd(), "public", "img", "demo");
const FOTO = join(DEMO_ORDNER, "demo-cafe.jpg");
const UNLESBAR = "unlesbar.jpg";

test.use({ locale: "de-AT" });

const json = (route, status, rumpf) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: { "access-control-allow-origin": "*" },
    body: JSON.stringify(rumpf),
  });

async function seiteOeffnen(page) {
  const bilder = [];
  await page.route("**/api/**", (r) => json(r, 200, {}));
  await page.route("**/api/stats", (r) =>
    json(r, 200, { current: { count: 0, limit: 500, limitActive: false, retryAfterSeconds: 0 } })
  );
  await page.route("**/api/enqueue", (r) => {
    bilder.push(JSON.parse(r.request().postData()).imageBase64);
    return json(r, 429, { blocked: "queueFull" });
  });
  await page.route(/nominatim|tile\.openstreetmap/, (r) => json(r, 200, {}));
  await page.goto("/");
  await expect(page.locator(".sprach-knopf").first()).toBeVisible();
  return bilder;
}

/* Das Beispielbild allein, in einer frischen Seite: der Vergleichswert. */
async function beispielbildAllein(context, name) {
  const page = await context.newPage();
  const bilder = await seiteOeffnen(page);
  await page.click(`[data-demo="${name}"]`);
  await expect.poll(() => bilder.length, { timeout: 15000 }).toBe(1);
  await page.close();
  return bilder[0];
}

test.describe("Beispielbild nach einem hochgeladenen Foto (P1-K01)", () => {
  test("hochgeladen wird das Beispielbild, nicht noch einmal das Foto", async ({ page, context }) => {
    const erwartet = await beispielbildAllein(context, "selfie");
    const bilder = await seiteOeffnen(page);
    await page.setInputFiles("#fileInput", FOTO);
    await expect.poll(() => bilder.length, { timeout: 15000 }).toBe(1);
    await page.click('[data-demo="selfie"]');
    await expect.poll(() => bilder.length, { timeout: 15000 }).toBe(2);
    expect(bilder[0] === erwartet, "Kontrolle: Foto und Beispielbild sind verschieden").toBe(false);
    expect(bilder[1] === bilder[0], "das Foto davor ging ein zweites Mal hinaus").toBe(false);
    expect(bilder[1] === erwartet, "hochgeladen wurde nicht das gewaehlte Beispielbild").toBe(true);
  });

  test("auch nach einem unlesbaren Foto geht das Beispielbild durch", async ({ page, context }) => {
    const erwartet = await beispielbildAllein(context, "selfie");
    await page.addInitScript((name) => {
      const fehler = () => new DOMException("nicht lesbar", "NotReadableError");
      const echtBytes = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function () {
        return this instanceof File && this.name === name ? Promise.reject(fehler()) : echtBytes.call(this);
      };
      const echtLesen = FileReader.prototype.readAsArrayBuffer;
      FileReader.prototype.readAsArrayBuffer = function (blob) {
        if (!(blob instanceof File && blob.name === name)) return echtLesen.call(this, blob);
        setTimeout(() => this.onerror && this.onerror(new ProgressEvent("error")), 0);
        return undefined;
      };
      /* Auch der Ausweichweg ueber die Hilfsdatei gibt das Foto hier nicht her. */
      const echtFetch = window.fetch;
      window.fetch = (ziel, o) =>
        String(ziel).includes("foto-lokal.invalid") ? Promise.reject(fehler()) : echtFetch(ziel, o);
    }, UNLESBAR);
    const bilder = await seiteOeffnen(page);
    await page.setInputFiles("#fileInput", { name: UNLESBAR, mimeType: "image/jpeg", buffer: Buffer.from("x") });
    await expect(page.locator("#status")).toContainText("nicht an den Browser übergeben", { timeout: 15000 });
    expect(bilder).toHaveLength(0);
    await page.click('[data-demo="selfie"]');
    await expect.poll(() => bilder.length, { timeout: 15000 }).toBe(1);
    expect(bilder[0] === erwartet).toBe(true);
  });

  test("auch nach einem zu großen Foto geht das Beispielbild durch", async ({ page, context }) => {
    const erwartet = await beispielbildAllein(context, "selfie");
    const bilder = await seiteOeffnen(page);
    await page.setInputFiles("#fileInput", {
      name: "gross.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.alloc(26 * 1024 * 1024),
    });
    await expect(page.locator("#status")).toContainText("zu groß", { timeout: 15000 });
    expect(bilder).toHaveLength(0);
    await page.click('[data-demo="selfie"]');
    await expect.poll(() => bilder.length, { timeout: 15000 }).toBe(1);
    expect(bilder[0] === erwartet).toBe(true);
  });
});

/* Der echte Weg: auf das Feld tippen, im Auswahlfenster eine Datei von der
   Platte nehmen. `setInputFiles` am Feld selbst loest keinen Klick aus. */
async function imFensterWaehlen(page, dateien) {
  const [fenster] = await Promise.all([page.waitForEvent("filechooser"), page.click(".file-drop")]);
  await fenster.setFiles(dateien);
}

test.describe("Dasselbe Foto noch einmal wählen (P1-K02)", () => {
  test("die zweite Wahl derselben Datei startet einen neuen Durchgang", async ({ page }) => {
    const bilder = await seiteOeffnen(page);
    await imFensterWaehlen(page, FOTO);
    await expect.poll(() => bilder.length, { timeout: 15000 }).toBe(1);
    await expect(page.locator("#status")).toContainText("warten sehr viele Analysen");
    await imFensterWaehlen(page, FOTO);
    await expect.poll(() => bilder.length, { timeout: 15000 }).toBe(2);
    expect(bilder[1] === bilder[0]).toBe(true);
    /* Auch: Foto, Beispielbild, dasselbe Foto. */
    await page.click('[data-demo="selfie"]');
    await expect.poll(() => bilder.length, { timeout: 15000 }).toBe(3);
    await imFensterWaehlen(page, FOTO);
    await expect.poll(() => bilder.length, { timeout: 15000 }).toBe(4);
    expect(bilder[3] === bilder[0]).toBe(true);
  });

  test("ein geöffnetes und leer verlassenes Fenster ändert nichts am laufenden Foto", async ({ page }) => {
    const bilder = await seiteOeffnen(page);
    const fehler = [];
    await page.route("**/api/errors", (r) => {
      fehler.push(JSON.parse(r.request().postData()));
      return json(r, 200, {});
    });
    await imFensterWaehlen(page, FOTO);
    await expect.poll(() => bilder.length, { timeout: 15000 }).toBe(1);
    await expect(page.locator("#imagePreview img")).toHaveCount(1);
    await Promise.all([page.waitForEvent("filechooser"), page.click(".file-drop")]);
    await page.waitForTimeout(800);
    expect(bilder).toHaveLength(1);
    await expect(page.locator("#imagePreview img")).toHaveCount(1);
    /* Das Leeren beim Antippen ist keine „leere Auswahl“ und wird nicht gemeldet. */
    expect(fehler.filter((f) => String(f.phase).startsWith("auswahl-leer"))).toEqual([]);
  });
});
