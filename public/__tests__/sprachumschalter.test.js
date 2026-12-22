import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupDOM } from "./setup.js";

/* i18n wird nachgebaut, damit der Wechsel ohne Netz prüfbar ist. `t` liefert
   den Schlüssel zurück — das reicht, denn geprüft wird die Mechanik, nicht der
   Wortlaut. setLanguage verhält sich wie das Original: Es meldet false, wenn
   die Zielsprache schon eingestellt ist oder das Laden scheitert. */
let aktuelleSprache = "de";
let ladenScheitert = false;

let statusNeuGeschrieben = 0;
/* Was der Umschalter in die Statuszeile schreibt: [Text, Vorgangskennung, Schlüssel]. */
let statusGesetzt = [];
vi.mock("../js/ui.js", () => ({
  statusNeuSchreiben: () => statusNeuGeschrieben++,
  setStatus: (...werte) => statusGesetzt.push(werte),
}));

vi.mock("../js/i18n.js", () => ({
  SPRACHDATEI_SPAET: "malzime-sprachdatei-spaet",
  t: (key) => key,
  getLanguage: () => aktuelleSprache,
  initI18n: () => Promise.resolve(),
  texteAbwarten: () => Promise.resolve(),
  applyTranslations: () => {},
  setLanguage: async (neu) => {
    if (!neu || neu === aktuelleSprache) return false;
    if (ladenScheitert) return false;
    aktuelleSprache = neu;
    document.documentElement.lang = neu;
    return true;
  },
}));

/* Das Modul baut den Umschalter beim Anmelden sofort und merkt sich, dass er
   steht — ein zweiter entsteht nie. Jeder Test lädt es deshalb frisch: Sonst
   gälte der Umschalter aus dem ersten Test als eingebaut, obwohl setupDOM ihn
   längst entfernt hat, und alle folgenden Tests liefen ins Leere. */
let initSprachumschalter;
let state;

async function frischLaden() {
  vi.resetModules();
  ({ initSprachumschalter } = await import("../js/sprachumschalter.js"));
  ({ state } = await import("../js/state.js"));
}

/* Der echte Aufbau hat ein <main id="main">; setup.js kennt es nicht. */
function baueSeite() {
  setupDOM();
  const main = document.createElement("main");
  main.id = "main";
  document.body.insertBefore(main, document.body.firstChild);
}

function pille() {
  return document.querySelector(".sprach-pille");
}
function langKnopf(code) {
  return document.querySelector(`.sprach-knopf[data-lang="${code}"]`);
}
function sichtbaresModal() {
  return Array.from(document.querySelectorAll(".sw-grund")).find((el) => !el.hidden) || null;
}

let analysiert;

beforeEach(async () => {
  aktuelleSprache = "de";
  document.documentElement.lang = "de";
  ladenScheitert = false;
  statusGesetzt = [];
  analysiert = [];
  baueSeite();
  await frischLaden();
  state.isAnalyzing = false;
  state.uploadLaeuft = false;
  state.lastData = null;
  state.lastFile = null;
  try {
    sessionStorage.clear();
  } catch {
    /* jsdom ohne Speicher — die Tests dazu prüfen das gesondert */
  }
  initSprachumschalter({ analysiere: (datei) => analysiert.push(datei) });
});

afterEach(() => {
  /* Ein Dialog, den ein Test offen gelassen hat, hielte den Tasten-Horcher
     seines (dann alten) Moduls scharf — ein Escape im nächsten Test schlösse
     ihn mit. Escape räumt ihn hier ab; danach bleibt der Horcher wirkungslos. */
  document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
});

describe("Sprachumschalter — entsteht immer", () => {
  /* Bis zum 10.09.2026 entstand er erst, wenn /api/stats ein Merkmal meldete.
     Fiel die Schnittstelle oder die Datenbank kurz aus, fehlte er still. Das
     Zusammenspiel mit der echten Seite prüfen e2e/sprachumschalter.test.js und
     e2e/sprachumschalter-unterseiten.test.js; hier geht es um das Modul. */
  it("steht nach dem Anmelden sofort da, samt beiden Rückfragen", () => {
    expect(pille()).not.toBeNull();
    expect(document.querySelectorAll(".sw-grund")).toHaveLength(2);
  });

  it("braucht dafür kein Netz — auch wenn nie eine Antwort ankommt", async () => {
    /* Das Netz antwortet hier nie. Der Umschalter darf weder darauf warten
       noch überhaupt fragen — sonst hinge er wieder an einer Antwort. */
    const netz = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", netz);
    try {
      baueSeite();
      await frischLaden();
      initSprachumschalter({});
      expect(pille()).not.toBeNull();
      expect(netz).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ein zweites Anmelden baut keinen zweiten Umschalter", () => {
    initSprachumschalter({ analysiere: () => {} });
    expect(document.querySelectorAll(".sprach-pille")).toHaveLength(1);
    expect(document.querySelectorAll(".sw-grund")).toHaveLength(2);
  });

  it("der Schalter ist nie sichtbar-aber-wirkungslos: kein disabled-Zustand", () => {
    const knoepfe = document.querySelectorAll(".sprach-knopf");
    /* Positivkontrolle: Ohne Knöpfe liefe die Schleife still leer. */
    expect(knoepfe).toHaveLength(2);
    knoepfe.forEach((b) => {
      expect(b.disabled).toBe(false);
      expect(b.getAttribute("aria-disabled")).toBeNull();
    });
  });

  it("es gibt keine Konsolen-Tür mehr (v3.3.1)", () => {
    /* Sie war fuer die Zeit vor der Freischaltung gedacht. Seit der Umschalter
       live ist, fuehrt sie an einem offenen Zimmer vorbei — und ihre Spur lag
       im localStorage, was der Datenschutzerklaerung widersprach. */
    expect(window.malziME && window.malziME.sprachumschalter).toBeUndefined();
  });
});

describe("Sprachumschalter — wann gefragt wird", () => {
  it("leere Seite: sofortiger Wechsel ohne Rückfrage", async () => {
    langKnopf("en").click();
    await vi.waitFor(() => expect(aktuelleSprache).toBe("en"));
    expect(sichtbaresModal()).toBeNull();
    expect(analysiert).toHaveLength(0);
  });

  it("laufende Analyse: Rückfrage statt Wechsel", () => {
    state.isAnalyzing = true;
    state.lastFile = { name: "a.jpg" };
    langKnopf("en").click();
    expect(sichtbaresModal().dataset.modal).toBe("laeuft");
    expect(aktuelleSprache).toBe("de");
  });

  it("fertiges Profil: die Rückfrage ist als die folgenschwere erkennbar", () => {
    state.lastData = { profileText: "x" };
    state.lastFile = { name: "a.jpg" };
    langKnopf("en").click();
    const modal = sichtbaresModal();
    expect(modal.dataset.modal).toBe("fertig");
    /* Beide Rückfragen sahen gleich aus, deshalb las sie niemand. Die
       löschende trägt jetzt eine eigene Markierung. */
    expect(modal.querySelector(".sw-modal--fertig")).not.toBeNull();
    expect(modal.querySelector(".sw-modal--laeuft")).toBeNull();
  });

  it("laufender Upload zählt wie eine laufende Analyse", () => {
    state.uploadLaeuft = true;
    state.lastFile = { name: "a.jpg" };
    langKnopf("en").click();
    expect(sichtbaresModal().dataset.modal).toBe("laeuft");
  });

  it("auch der Rückweg fragt, solange etwas auf dem Spiel steht", async () => {
    /* Nach dem Wechsel läuft eine Analyse auf Englisch. Zurück auf Deutsch
       würde sie genauso verwerfen wie der Hinweg — also wird wieder gefragt.
       Die Rückfrage erscheint jetzt englisch, weil das die aktuelle
       Oberflächensprache ist. */
    state.lastData = { profileText: "x" };
    state.lastFile = { name: "a.jpg" };
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--wechseln").click();
    await vi.waitFor(() => expect(aktuelleSprache).toBe("en"));

    state.isAnalyzing = true;
    langKnopf("de").click();
    expect(sichtbaresModal()).not.toBeNull();
    expect(aktuelleSprache).toBe("en");
  });

  it("Klick auf die bereits eingestellte Sprache tut nichts", () => {
    state.lastData = { profileText: "x" };
    state.lastFile = { name: "a.jpg" };
    langKnopf("de").click();
    expect(sichtbaresModal()).toBeNull();
    expect(aktuelleSprache).toBe("de");
  });
});

describe("Sprachumschalter — Abbrechen hinterlässt nichts", () => {
  beforeEach(() => {
    state.lastData = { profileText: "x" };
    state.lastFile = { name: "a.jpg" };
  });

  it("Abbrechen ändert weder Sprache noch Schalterstellung", () => {
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--bleiben").click();
    expect(aktuelleSprache).toBe("de");
    expect(langKnopf("de").classList.contains("aktiv")).toBe(true);
    expect(analysiert).toHaveLength(0);
  });

  it("das X schließt genauso", () => {
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-schliessen").click();
    expect(aktuelleSprache).toBe("de");
  });

  it("Escape schließt genauso", () => {
    langKnopf("en").click();
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    expect(aktuelleSprache).toBe("de");
  });

  it("der zweite Versuch fragt WIEDER in der aktuellen Sprache", () => {
    /* Der vom Nutzer gemeldete Fehler am Prototyp: Nach einem Abbruch kam die
       Rückfrage beim nächsten Mal auf Englisch, obwohl nie gewechselt wurde. */
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--bleiben").click();
    langKnopf("en").click();
    expect(aktuelleSprache).toBe("de");
    expect(document.documentElement.lang).not.toBe("en");
  });
});

describe("Sprachumschalter — Bestätigen", () => {
  beforeEach(() => {
    state.lastData = { profileText: "x" };
    state.lastFile = { name: "foto.jpg" };
  });

  it("wechselt die Sprache und startet dieselbe Datei neu", async () => {
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--wechseln").click();
    await vi.waitFor(() => expect(aktuelleSprache).toBe("en"));
    expect(analysiert).toEqual([{ name: "foto.jpg" }]);
  });

  it("Rückfragen bleiben kurz — höchstens ein Satz Text", () => {
    /* Nutzer-Ansage 2026-08-13: „Das lässt sich niemals jemand durch." Ein
       Grenzwert im Test hält das fest, sonst wächst der Text unbemerkt wieder. */
    for (const art of ["fertig", "laeuft"]) {
      state.lastFile = { name: "a.jpg" };
      state.isAnalyzing = art === "laeuft";
      state.lastData = art === "fertig" ? { profileText: "x" } : null;
      langKnopf("en").click();
      const modal = sichtbaresModal();
      const absaetze = modal.querySelectorAll(".sw-modal p");
      expect(absaetze.length, `${art}: Anzahl Absätze`).toBeLessThanOrEqual(1);
      modal.querySelector(".sw-knopf--bleiben").click();
    }
  });

  it("scheitert das Laden der Sprachdatei, bleibt alles beim Alten", async () => {
    ladenScheitert = true;
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--wechseln").click();
    await vi.waitFor(() => expect(sichtbaresModal()).toBeNull());
    expect(aktuelleSprache).toBe("de");
    expect(analysiert).toHaveLength(0);
  });

  /* UX-2026-10-03-48: Der gescheiterte Wechsel bleibt nicht ohne Rückmeldung. */
  it("scheitert das Laden der Sprachdatei, steht eine Meldung in der Statuszeile (mit Schlüssel)", async () => {
    const zeile = document.createElement("div");
    zeile.id = "status";
    document.body.appendChild(zeile);
    ladenScheitert = true;
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--wechseln").click();
    await vi.waitFor(() => expect(statusGesetzt).toHaveLength(1));
    expect(statusGesetzt[0]).toEqual(["sprache.ladefehler", undefined, "sprache.ladefehler"]);
    expect(aktuelleSprache).toBe("de");
  });

  it("Seite ohne Statuszeile: Der gescheiterte Wechsel wird angesagt", async () => {
    const zeile = document.getElementById("status");
    if (zeile) zeile.remove();
    ladenScheitert = true;
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--wechseln").click();
    const ansage = () =>
      Array.from(document.querySelectorAll('.sr-only[aria-live="polite"]')).map((el) => el.textContent);
    await vi.waitFor(() => expect(ansage()).toContain("sprache.ladefehler"));
    expect(statusGesetzt).toEqual([]);
  });

  it("Erfolgsweg: Ein gelungener Wechsel schreibt keine Fehlermeldung", async () => {
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--wechseln").click();
    await vi.waitFor(() => expect(aktuelleSprache).toBe("en"));
    expect(statusGesetzt).toEqual([]);
  });

  it("merkt die Wahl für das Neuladen im selben Tab", async () => {
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--wechseln").click();
    await vi.waitFor(() => expect(sessionStorage.getItem("malzime-sprache")).toBe("en"));
  });
});

describe("Sprachumschalter — Barrierefreiheit", () => {
  it("jeder Knopf trägt seine eigene Sprache als lang-Attribut", () => {
    expect(langKnopf("de").getAttribute("lang")).toBe("de");
    expect(langKnopf("en").getAttribute("lang")).toBe("en");
  });

  it("jeder Knopf hat eine Beschriftung, die nicht nur das Kürzel ist", () => {
    document.querySelectorAll(".sprach-knopf").forEach((b) => {
      const label = b.getAttribute("aria-label");
      expect(label).toBeTruthy();
      expect(label).not.toBe(b.textContent);
    });
  });

  it("die Gruppe ist benannt", () => {
    expect(pille().getAttribute("role")).toBe("group");
    expect(pille().getAttribute("aria-label")).toBeTruthy();
  });

  it("der Dialog ist als solcher ausgewiesen und beschriftet", () => {
    state.lastData = { profileText: "x" };
    state.lastFile = { name: "a.jpg" };
    langKnopf("en").click();
    const kasten = sichtbaresModal().querySelector(".sw-modal");
    expect(kasten.getAttribute("role")).toBe("dialog");
    expect(kasten.getAttribute("aria-modal")).toBe("true");
    const beschriftetVon = kasten.getAttribute("aria-labelledby");
    expect(document.getElementById(beschriftetVon)).not.toBeNull();
  });

  it("während der Rückfrage ist alles andere stillgelegt", () => {
    state.lastData = { profileText: "x" };
    state.lastFile = { name: "a.jpg" };
    langKnopf("en").click();
    const offen = sichtbaresModal();
    const andere = Array.from(document.body.children).filter((el) => el !== offen);
    expect(andere.length).toBeGreaterThan(0);
    andere.forEach((el) => expect(el.hasAttribute("inert")).toBe(true));
  });

  it("nach dem Schließen ist die Stilllegung restlos zurückgenommen", () => {
    state.lastData = { profileText: "x" };
    state.lastFile = { name: "a.jpg" };
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--bleiben").click();
    Array.from(document.body.children).forEach((el) => {
      expect(el.hasAttribute("inert")).toBe(false);
    });
  });

  it("der Fokus landet im Dialog und kehrt danach auf den Schalter zurück", () => {
    state.lastData = { profileText: "x" };
    state.lastFile = { name: "a.jpg" };
    const ausloeser = langKnopf("en");
    ausloeser.focus();
    ausloeser.click();
    expect(sichtbaresModal().contains(document.activeElement)).toBe(true);
    sichtbaresModal().querySelector(".sw-knopf--bleiben").click();
    expect(document.activeElement).toBe(ausloeser);
  });

  it("der gemeldete Wechsel wird angesagt", async () => {
    langKnopf("en").click();
    await vi.waitFor(() => {
      const bereich = document.querySelector('[aria-live="polite"].sr-only');
      expect(bereich).not.toBeNull();
      expect(bereich.textContent).toBeTruthy();
    });
  });
});

describe("Sprachumschalter — die Erprobungs-Tür ist entfernt (v3.3.1)", () => {
  /* jsdom laesst window.location nicht ohne Weiteres umschreiben; die Adresse
     wird deshalb ueber history.replaceState gesetzt — genau das las frueher
     URLSearchParams. */
  function adresse(suche) {
    window.history.replaceState({}, "", suche || "/");
  }

  afterEach(() => {
    adresse("/");
  });

  it.each([
    ["=0", "/?sprachumschalter=0"],
    ["=1", "/?sprachumschalter=1"],
    ["mit lang=en", "/?lang=en&sprachumschalter=1"],
  ])("das Anhängsel %s ändert nichts: genau ein Umschalter", async (_name, suche) => {
    /* Früher blendete `=1` ihn ein. Heute steht er immer da — eine Adresse
       kann ihn weder ausblenden noch verdoppeln. */
    adresse(suche);
    baueSeite();
    await frischLaden();
    initSprachumschalter({ analysiere: () => {} });
    expect(document.querySelectorAll(".sprach-pille")).toHaveLength(1);
  });

  it("DATENSCHUTZ: der Umschalter legt NICHTS dauerhaft im Browser ab", async () => {
    /* Der Kern des Rueckbaus von v3.3.1. Bis v3.3.0 schrieb der Umschalter den
       Schluessel `malzime-umschalter-aktiv` in den localStorage — bei JEDEM
       Besucher, waehrend die Datenschutzerklaerung zusagt, dort nichts
       abzulegen. Dieser Test wird rot, wenn das zurueckkommt. Geprueft wird
       auch nach einem Wechsel: Die Wahl gehoert in den sessionStorage. */
    localStorage.clear();

    adresse("/?sprachumschalter=1");
    baueSeite();
    await frischLaden();
    initSprachumschalter({ analysiere: () => {} });
    expect(pille()).not.toBeNull();
    langKnopf("en").click();
    await vi.waitFor(() => expect(aktuelleSprache).toBe("en"));

    /* Positivkontrolle: Der Wechsel lief, und der Tab-Speicher funktioniert —
       sonst saehe ein leerer localStorage nur zufaellig richtig aus. */
    expect(sessionStorage.getItem("malzime-sprache")).toBe("en");
    expect(localStorage.length).toBe(0);
  });
});

describe("Sprachumschalter — nach einem Neuladen ist das Bild weg", () => {
  /* Vom Nutzer gefunden und dreimal nachgebessert:
     1. Die Rückfrage versprach eine Analyse, die nicht stattfinden konnte.
     2. Ein eigener Dialog verhandelte über etwas Unmögliches.
     3. Ohne Dialog blieb ein Profil in der alten Sprache stehen.
     Richtig ist: Das Profil wird gelöscht, man landet auf einer sauberen
     Startseite — dieselbe Rückfrage wie sonst, nur ein anderer Satz. */
  let zurueckgesetzt;

  beforeEach(() => {
    zurueckgesetzt = 0;
    initSprachumschalter({
      analysiere: (datei) => analysiert.push(datei),
      zuruecksetze: () => zurueckgesetzt++,
    });
    document.getElementById("facts").innerHTML = '<div class="cat-card"></div>';
    state.lastData = { profileText: "x" };
    state.lastFile = null;
  });

  it("es kommt die Löschen-Rückfrage, nicht die mit dem Neuanalyse-Versprechen", () => {
    langKnopf("en").click();
    const modal = sichtbaresModal();
    expect(modal.dataset.modal).toBe("fertig");
    expect(modal.querySelector("p").dataset.swKeyHtml).toBe("sprache.fertig.textOhneBild");
  });

  it("mit Bild steht dort der andere Satz", () => {
    state.lastFile = { name: "a.jpg" };
    langKnopf("en").click();
    expect(sichtbaresModal().querySelector("p").dataset.swKeyHtml).toBe("sprache.fertig.text");
  });

  it("bestätigen setzt zurück, statt eine unmögliche Analyse zu starten", async () => {
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--wechseln").click();
    await vi.waitFor(() => expect(zurueckgesetzt).toBe(1));
    expect(analysiert).toHaveLength(0);
  });

  it("abbrechen setzt nichts zurück", () => {
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--bleiben").click();
    expect(zurueckgesetzt).toBe(0);
    expect(aktuelleSprache).toBe("de");
  });

  it("mit Bild wird analysiert und NICHT zurückgesetzt", async () => {
    state.lastFile = { name: "foto.jpg" };
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--wechseln").click();
    await vi.waitFor(() => expect(analysiert).toHaveLength(1));
    expect(zurueckgesetzt).toBe(0);
  });
});

describe("Sprachumschalter — stehende Meldungen wechseln mit", () => {
  /* Gefunden beim Durchgang durch alle Zustände der echten Anwendung
     (2026-08-13): Nach einem Fehlschlag stand die Fehlermeldung weiter auf
     Deutsch, während die Seite auf Englisch umschaltete. Eine einmal gesetzte
     Zeichenkette, die niemand mehr anfasst. */
  beforeEach(() => {
    statusNeuGeschrieben = 0;
  });

  it("jeder Wechsel schreibt die Statuszeile neu", async () => {
    langKnopf("en").click();
    await vi.waitFor(() => expect(aktuelleSprache).toBe("en"));
    expect(statusNeuGeschrieben).toBe(1);
  });

  it("ein abgebrochener Wechsel schreibt nichts neu", () => {
    state.lastData = { profileText: "x" };
    state.lastFile = { name: "a.jpg" };
    langKnopf("en").click();
    sichtbaresModal().querySelector(".sw-knopf--bleiben").click();
    expect(statusNeuGeschrieben).toBe(0);
  });
});

describe("Sprachumschalter — die Rückfrage handelt vom Sprachwechsel", () => {
  /* Ein Anlauf setzte die Löschwarnung als Überschrift. Vor jemandem, der nur
     die Sprache wechseln wollte, stand damit eine Schreckmeldung ohne
     Zusammenhang — und der Bestätigungsknopf hiess „Neu analysieren", obwohl
     nach einem Neuladen gar nichts analysiert werden kann. */
  const faelle = [
    ["fertig, Bild da", { lastData: { profileText: "x" }, lastFile: { name: "a.jpg" } }],
    ["fertig, Bild weg", { lastData: { profileText: "x" }, lastFile: null }],
    ["Analyse läuft", { isAnalyzing: true, lastFile: { name: "a.jpg" } }],
  ];

  it.each(faelle)("%s: Überschrift und Knöpfe sind dieselben", (_name, zustand) => {
    Object.assign(state, zustand);
    langKnopf("en").click();
    const modal = sichtbaresModal();
    expect(modal).not.toBeNull();
    expect(modal.querySelector("h2").dataset.swKey).toMatch(/^sprache\.(fertig|laeuft)\.titel$/);
    /* Immer derselbe Bestätigungstext — der Nutzer bestätigt den
       SPRACHWECHSEL, nicht wechselnde Nebenwirkungen. */
    expect(modal.querySelector(".sw-knopf--wechseln").dataset.swKey).toMatch(/^sprache\.(fertig|laeuft)\.wechseln$/);
    expect(modal.querySelector(".sw-knopf--bleiben").dataset.swKey).toMatch(/^sprache\.(fertig|laeuft)\.bleiben$/);
  });
});
