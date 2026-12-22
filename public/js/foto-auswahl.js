/* foto-auswahl.js — was mit einem gerade gewaehlten Foto zuerst geschieht.
   Herausgeloest am 09.11.2026 (app.js stiess an seine Groessengrenze). */

import { elements } from "./dom.js";
import { t } from "./i18n.js";
import { state } from "./state.js";
import { leseFoto, zeitsprungArt } from "./exif.js";
import { setStatus } from "./ui.js";
import { meldeSichtbarenFehler } from "./sichtbare-fehler.js";

const FOTO_ENDUNG = /\.(jpe?g|png|webp|gif|avif|hei[cf]|hif)$/i;
const beschaeftigt = () => state.isAnalyzing || state.uploadLaeuft || state.wartetAufVerbindung;

/** Die auf die Seite gezogene Datei, wenn sie ein Foto sein kann; sonst `null`.
   Ohne genauen Typ (HEIC) entscheidet die Pruefung am Inhalt; laeuft schon eine
   Analyse, muss dafuer die Endung passen, sonst braeche eine fremde Datei sie ab. Ordner und eindeutig Fremdes (PDF, Video) werden gar nicht erst
   gelesen; die Meldung dazu stoert keine laufende Analyse (S1-K03).
   @param {DataTransfer|null|undefined} ablage
   @param {Promise<unknown>} [texteBereit] die Meldung wartet auf die Sprachdatei
   @returns {File|null} */
export function fotoAusAblage(ablage, texteBereit = Promise.resolve()) {
  const datei = ablage?.files?.[0];
  if (!datei) return null;
  const ordner = ablage.items?.[0]?.webkitGetAsEntry?.()?.isDirectory === true;
  const ohneTyp = !datei.type || datei.type === "application/octet-stream";
  const kannFotoSein =
    datei.type.startsWith("image/") || (ohneTyp && (!beschaeftigt() || FOTO_ENDUNG.test(datei.name)));
  if (!ordner && kannFotoSein) return datei;
  texteBereit.then(() => {
    if (beschaeftigt()) return;
    setStatus(t("error.invalidFormat"), undefined, "error.invalidFormat");
    meldeSichtbarenFehler("error.invalidFormat", "ablage-kein-foto");
  });
  return null;
}

/** ZUERST LESEN (09.11.2026): Das gewaehlte Foto wird in den Speicher gelesen,
   BEVOR die Seite irgendetwas anderes an der Datei anfasst — Groesse, Zeit,
   Vorschau. Am Android-Pruefgeraet scheiterte der Ausweichweg fuer
   unlesbare Fotos (exif.js, ../foto-helfer-sw.js) 3 von 3, wenn Groesse und
   Zeit vorher abgefragt wurden. Die Vorschau entsteht deshalb aus den
   gelesenen Bytes, die Diagnose (Vergleich mit der vorigen Auswahl) erst
   danach — auch wenn das Lesen gescheitert ist. Das Promise der Bytes steht
   danach in state.fotoLesen; die Analyse wartet darauf (gelesenesFoto).
   Startet ein Sprachwechsel dieselbe Datei neu, gelten die schon gelesenen
   Bytes (P1-K11): Manche Android-Geraete geben eine Datei kein zweites Mal
   heraus. Zeitpunkt der Auswahl und Diagnose bleiben dann die der echten Wahl.
   @param {File} file */
export function lesenUndVorschau(file) {
  const meineAuswahl = state.auswahlNr;
  const schonGelesen = Boolean(state.fotoLesen && state.fotoLesen.datei === file);
  if (!schonGelesen) state.auswahlZeit = Date.now();
  const lesen = schonGelesen
    ? /** @type {{ lesen: Promise<ArrayBuffer> }} */ (state.fotoLesen).lesen
    : leseFoto(file, state.auswahlZeit);
  state.fotoLesen = { datei: file, lesen };
  const nachDemLesen = () => {
    if (schonGelesen) return;
    state.zeitsprung = zeitsprungArt(state.vorigeAuswahl, file);
    state.vorigeAuswahl = { name: file.name, size: file.size, lastModified: file.lastModified };
  };
  lesen.then(
    (bytes) => {
      if (state.auswahlNr !== meineAuswahl) return;
      nachDemLesen();
      if (!elements.imagePreview) return;
      const img = document.createElement("img");
      img.src = URL.createObjectURL(new Blob([bytes]));
      img.alt = t("preview.alt");
      elements.imagePreview.innerHTML = "";
      elements.imagePreview.appendChild(img);
    },
    () => {
      if (state.auswahlNr === meineAuswahl) nachDemLesen();
    }
  );
}

/** Die Bytes des Fotos: das Lesen, das app.js gleich bei der Auswahl begonnen
   hat — aber nur, wenn es zu GENAU dieser Datei gehoert (P1-K01); sonst ein
   eigenes, etwa beim Beispielbild.
   @param {File} file
   @returns {Promise<ArrayBuffer>} */
export function gelesenesFoto(file) {
  const gemerkt = state.fotoLesen;
  return gemerkt && gemerkt.datei === file ? gemerkt.lesen : leseFoto(file, state.auswahlZeit);
}
