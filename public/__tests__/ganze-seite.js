/* ganze-seite.js — laedt die echte Startseite samt app.js in jsdom.
   Echt sind index.html, die Sprachdateien und alle Module unter public/js.
   Gestellt sind nur das Netz und die Browser-Teile, die jsdom nicht hat. Die
   Bildumrechnung (exif.js, prepareImage) stellt jede Testdatei selbst:
   Sie liefert die gelesenen Bytes unveraendert als imageBase64, damit ein Test
   vergleichen kann, WELCHES Bild hochgeladen wurde (Audit 21.12.2026). */
import { vi } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), "..");
const HTML = readFileSync(join(PUBLIC, "index.html"), "utf8");
const sprachdatei = (s) => JSON.parse(readFileSync(join(PUBLIC, "locales", `${s}.json`), "utf8"));
export const TEXTE = { de: sprachdatei("de"), en: sprachdatei("en") };

export function antwort(rumpf, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => rumpf,
    blob: async () => rumpf,
    clone() {
      return this;
    },
  };
}

/* Fuer vi.mock("../js/exif.js"): der echte Lesevorgang, gestellte Umrechnung. */
export async function exifMitDurchgereichtenBytes(original) {
  return {
    ...(await original()),
    prepareImage: vi.fn(async (datei, o) => ({
      imageBase64: window.btoa(String.fromCharCode(...new Uint8Array(o.bytes || (await datei.arrayBuffer())))),
      exif: {},
      gps: null,
      mimeType: "image/jpeg",
    })),
  };
}

export function ergebnis(text) {
  const profil = (t) => ({
    profileText: t,
    categories: { alter_geschlecht: { label: "Alter", value: "Du bist jung", confidence: 0.8 } },
    ad_targeting: ["A"],
    manipulation_triggers: ["T"],
  });
  return {
    profiles: { normal: profil(text), boost: profil(`${text} beast`) },
    privacyRisks: [],
    exif: {},
    meta: { mode: "multimodal", subject: "HUMAN" },
  };
}

/* `netz(adresse, optionen)` darf je Aufruf eine eigene Antwort (oder ein
   Versprechen darauf) liefern; `undefined` heisst: die Vorgabe hier. */
export async function ladeSeite(netz = () => undefined) {
  vi.resetModules();
  document.documentElement.innerHTML = HTML.replace(/<script type="module"[^>]*><\/script>/, "").replace(
    /^[\s\S]*?<head>/,
    "<head>"
  );
  sessionStorage.clear();
  window.Element.prototype.scrollIntoView = () => {};
  window.scrollTo = () => {};
  window.scrollBy = () => {};
  window.matchMedia = (q) => ({ matches: /reduced-motion/.test(q), addEventListener() {} });
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
  if (!Blob.prototype.arrayBuffer) {
    Blob.prototype.arrayBuffer = function () {
      return new Promise((fertig, fehler) => {
        const leser = new FileReader();
        leser.onload = () => fertig(leser.result);
        leser.onerror = () => fehler(leser.error);
        leser.readAsArrayBuffer(this);
      });
    };
  }
  const aufrufe = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((url, optionen = {}) => {
    const u = String(url);
    aufrufe.push({ u, optionen });
    const eigene = netz(u, optionen);
    if (eigene !== undefined) return Promise.resolve(eigene);
    if (u.includes("manifest.json")) return Promise.resolve(antwort({ languages: ["de", "en"], default: "de" }));
    if (u.includes("/locales/de")) return Promise.resolve(antwort(TEXTE.de));
    if (u.includes("/locales/en")) return Promise.resolve(antwort(TEXTE.en));
    if (u.includes("/api/stats")) return Promise.resolve(antwort({ current: { limitActive: false } }));
    if (u.includes("/img/demo/")) return Promise.resolve(antwort(new Blob(["DEMOBILD"], { type: "image/jpeg" })));
    if (u.includes("/api/enqueue")) {
      const nr = aufrufe.filter((a) => a.u.includes("/api/enqueue")).length;
      return Promise.resolve(antwort({ jobId: `AUFTRAG-${nr}`, resultToken: "ticket" }));
    }
    if (u.includes("/api/job-status")) {
      return Promise.resolve(antwort({ status: "queued", position: 1, etaSeconds: 5 }));
    }
    return Promise.resolve(antwort({}));
  });

  /* Mindest-Interaktionszeit (api.js) nicht in jedem Test abwarten. */
  const echteZeit = Date.now;
  const start = echteZeit();
  Date.now = () => start - 60000;
  const { state } = await import("../js/state.js");
  let app;
  try {
    app = import("../app.js");
    await app;
  } finally {
    Date.now = echteZeit;
  }

  return {
    state,
    aufrufe,
    $: (id) => document.getElementById(id),
    uploads: () => aufrufe.filter((a) => a.u.includes("/api/enqueue")),
    meldungen: () => aufrufe.filter((a) => a.u.includes("/api/errors")).map((a) => String(a.optionen.body || "")),
    waehle(datei) {
      const feld = document.getElementById("fileInput");
      Object.defineProperty(feld, "files", { configurable: true, value: datei ? [datei] : [] });
      feld.dispatchEvent(new Event("change"));
    },
    beispielbild: (name) => document.querySelector(`[data-demo="${name}"]`).click(),
    /* Beendet den laufenden Durchgang, damit keine Abfrage ins naechste Testfall ragt. */
    ende: () => (state.requestId += 1),
  };
}

export const foto = (name, inhalt = name) =>
  new File([inhalt], `${name}.jpg`, { type: "image/jpeg", lastModified: 1700000000000 });
export const hochgeladen = (aufruf) => window.atob(JSON.parse(aufruf.optionen.body).imageBase64);
