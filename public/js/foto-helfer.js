/* foto-helfer.js — Anbindung des Ausweichwegs fuer unlesbare Fotos
   (Begruendung und Messung: ../foto-helfer-sw.js).

   Zwei Aufgaben:
   1. starteFotoHelfer(): beim Laden der Seite die Hilfsdatei anmelden und,
      sobald sie die Seite steuert, gleich wieder ABMELDEN. Eine abgemeldete
      Hilfsdatei arbeitet fuer die offene Seite weiter, bis der Tab zu ist,
      und wird dann vom Browser entfernt — die Datenschutzerklaerung sagt
      "kein dauerhafter Speicher ... Tab zu – alles weg".
   2. leseUeberHelfer(datei): das Foto ueber die Hilfsdatei holen. Geht NUR,
      wenn sie die Seite gerade steuert; sonst ginge die Anfrage ans Netz, und
      das Foto darf das Geraet nie verlassen. */

/* NIE ERREICHBARE ADRESSE (09.11.2026, Befund der unabhaengigen Pruefung):
   Startet die Hilfsdatei im Moment der Anfrage nicht (etwa bei Speicherdruck),
   schickt der Browser die Anfrage laut Fetch-Standard ganz normal ans Netz.
   Unter einer Adresse der eigenen Seite kaeme das Originalfoto dann bei
   unserem Hosting an. Darum geht die Anfrage an eine Endung, die es nach
   RFC 6761 nie gibt (.invalid): Die Hilfsdatei beantwortet sie, das Netz
   findet kein Ziel — es kann nichts ankommen. Die CSP erlaubt genau diese
   Adresse (firebase.json, connect-src). */
const PFAD = "https://foto-lokal.invalid/foto";
const SKRIPT = "/foto-helfer-sw.js";

function swVorhanden() {
  return (
    typeof navigator !== "undefined" &&
    navigator.serviceWorker &&
    typeof navigator.serviceWorker.register === "function"
  );
}

/* ZWEITER TAB (09.11.2026, am Pruefgeraet gemessen): Ist die Seite schon in
   einem Tab offen, holt register() im neuen Tab die abgemeldete Hilfsdatei
   zurueck, steuert den neuen Tab aber nicht — controllerchange kam nie, und
   die Anmeldung ueberstand Schliessen und Neustart. Darum: die Hilfsdatei per
   Nachricht bitten, auch diesen Tab zu uebernehmen, hoechstens 5 s warten, und
   abmelden IMMER (finally), auch wenn die Steuerung nie kommt. */
const STEUERUNG_FRIST_MS = 5000;

/* TAB VORHER ZU (P4-K04): Schliesst jemand den Tab, bevor die Hilfsdatei
   steuert, liefe das Abmelden unten nie, und sie bliebe im Browser. Darum
   meldet auch das Verlassen der Seite ab, selbst wenn die Anmeldung gerade
   noch laeuft (soweit der Browser das dann noch ausfuehrt). Bei einem Absturz hilft das nicht;
   Abwaegung in docs/SECURITY-MODEL.md, „Die Foto-Hilfsdatei im Browser“. */
export async function starteFotoHelfer() {
  /** @type {ServiceWorkerRegistration|null} */
  let anmeldung = null;
  /** @type {Promise<ServiceWorkerRegistration>|null} */
  let laufend = null;
  const beimVerlassen = () => {
    if (anmeldung) anmeldung.unregister().catch(() => {});
    else if (laufend) laufend.then((a) => a.unregister()).catch(() => {});
  };
  try {
    if (!swVorhanden()) return "kein-sw";
    window.addEventListener("pagehide", beimVerlassen);
    laufend = navigator.serviceWorker.register(SKRIPT, { scope: "/" });
    anmeldung = await laufend;
    if (!navigator.serviceWorker.controller) {
      const gesteuert = new Promise((fertig) => {
        navigator.serviceWorker.addEventListener("controllerchange", fertig, { once: true });
      });
      const uebernehmen = (async () => {
        const bereit = await navigator.serviceWorker.ready;
        if (bereit && bereit.active) bereit.active.postMessage("uebernehmen");
        await gesteuert;
      })();
      await Promise.race([uebernehmen, new Promise((fertig) => setTimeout(fertig, STEUERUNG_FRIST_MS))]);
    }
    return navigator.serviceWorker.controller ? "bereit" : "nicht-gesteuert";
  } catch (_) {
    /* Bestmoeglich: ohne Hilfsdatei laeuft alles wie bisher. */
    return "fehler";
  } finally {
    if (anmeldung) {
      try {
        await anmeldung.unregister();
      } catch (_) {
        /* bestmoeglich */
      }
    }
    window.removeEventListener("pagehide", beimVerlassen);
  }
}

/** Liefert { bytes, ergebnis }. ergebnis ist ein festes Stichwort fuer die
   Fehlermeldung ("ok", "kein-helfer", "status-422:NotReadableError",
   "leer", ein Fehlername) — nie Inhalt oder Dateiname.
   @param {File} datei
   @returns {Promise<Leseergebnis>} */
export async function leseUeberHelfer(datei) {
  try {
    if (!swVorhanden() || !navigator.serviceWorker.controller) return { bytes: null, ergebnis: "kein-helfer" };
    const formular = new FormData();
    formular.append("foto", datei);
    const antwort = await fetch(PFAD, { method: "POST", body: formular, cache: "no-store", credentials: "omit" });
    if (!antwort.ok) {
      const grund = antwort.headers.get("X-Foto-Fehler") || "";
      return { bytes: null, ergebnis: `status-${antwort.status}${grund ? ":" + grund : ""}`.slice(0, 40) };
    }
    const bytes = await antwort.arrayBuffer();
    if (!bytes || bytes.byteLength === 0) return { bytes: null, ergebnis: "leer" };
    return { bytes, ergebnis: "ok" };
  } catch (err) {
    return {
      bytes: null,
      ergebnis: /** @type {string} */ ((err && /** @type {Error} */ (err).name) || "Fehler").slice(0, 40),
    };
  }
}
