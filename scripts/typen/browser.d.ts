/* browser.d.ts — Formen der Dateien unter public/.

   Nur fuer den Pruefer (scripts/typpruefung.mjs); wird nie ausgeliefert. Ohne
   import/export: Jeder Name gilt in allen Browser-Dateien. Was Server und
   Browser teilen (Ergebnis, Profil, Statusantwort), steht in gemeinsam.d.ts. */

/** Die festen Elemente von index.html (dom.js). Dass es jedes davon dort gibt,
    prueft public/__tests__/typpruefung.test.js. Auf stats.html fehlen sie. */
interface Seitenelemente {
  fileInput: HTMLInputElement;
  imagePreview: HTMLElement;
  biasSwitch: HTMLInputElement;
  biasToggleWrap: HTMLElement;
  dataValue: HTMLElement;
  scanAnim: HTMLElement;
  scanText: HTMLElement;
  status: HTMLElement;
  facts: HTMLElement;
  privacy: HTMLElement;
  gpsMap: HTMLElement;
  targeting: HTMLElement;
  simulation: HTMLElement;
  exportPdf: HTMLElement;
  limitBanner: HTMLElement;
  limitCountdown: HTMLElement;
  maintenanceModal: HTMLElement;
  maintenanceMessage: HTMLElement;
  maintenanceReload: HTMLElement;
  resultsPanel: HTMLElement;
  srAnnounce: HTMLElement;
  liveKarte: HTMLElement;
  liveTextFest: HTMLElement;
  liveTextRausch: HTMLElement;
  liveCursor: HTMLElement;
  liveWarten: HTMLElement;
  realCheck: HTMLElement;
  rcZeilen: HTMLElement;
  rcAbsenden: HTMLButtonElement;
  rcErgebnis: HTMLElement;
  rcProzent: HTMLElement;
  rcRingWert: SVGElement;
  rcVergleich: HTMLElement;
  rcBalkenAndere: HTMLElement;
  rcMarkeDu: HTMLElement;
  rcAndereWert: HTMLElement;
  rcDuWert: HTMLElement;
  rcWenige: HTMLElement;
  rcAntwort: HTMLElement;
}

type Zeitgeber = ReturnType<typeof setTimeout>;

/** Der Browser nimmt auch null an; die mitgelieferten Typen kennen nur undefined. */
declare function clearTimeout(zeitgeber: number | null | undefined): void;
declare function clearInterval(zeitgeber: number | null | undefined): void;

/** Ort aus den Bilddaten; verlaesst den Browser nie in Richtung malziME. */
interface Koordinaten {
  latitude: number;
  longitude: number;
}

/** Das im Browser vorbereitete Foto (prepareImage). */
interface Aufbereitung {
  imageBase64: string;
  mimeType: string;
  dateiname: string;
  exif: Kameradaten;
  dateTimeOriginal: string | null;
  gps: Koordinaten | null;
}

/** Was die Anzeige aus dem Browser ergaenzt: Ort und Aufnahmezeit. */
interface Anzeigedaten extends Kameradaten {
  gpsLatitude?: number;
  gpsLongitude?: number;
  dateTimeOriginal?: string;
}

/** Das Ergebnis des Servers samt den im Browser ergaenzten Bilddaten. */
interface Anzeigeergebnis extends Omit<Ergebnis, "exif"> {
  exif: Anzeigedaten;
}

type Ansicht = "standard" | "beast";

/** Was eine fruehere Auswahl fuer den Vergleich hinterlaesst. */
type Dateikennung = Pick<File, "name" | "size" | "lastModified">;

/** Der gemeinsame Zustand der Seite (state.js). */
interface Zustand {
  gpsMapInstance: import("leaflet").Map | null;
  isAnalyzing: boolean;
  currentAbortController: AbortController | null;
  pendingGeocode: Promise<string | null> | null;
  geocodeCache: { lat: number; lng: number; address: string } | null;
  geocodeAbortController: AbortController | null;
  lastPrepared: Aufbereitung | null;
  lastFile: File | null;
  auswahlZeit: number | null;
  vorigeAuswahl: Dateikennung | null;
  zeitsprung: string;
  lastData: Anzeigeergebnis | null;
  requestId: number;
  auswahlNr: number;
  fotoLesen: { datei: File; lesen: Promise<ArrayBuffer> } | null;
  lastTraceId: string | null;
  statsReady: Promise<void> | null;
  sprachwechsel: Promise<boolean | null> | null;
  statsDaten: Statistikantwort | null;
  lastPollOk: number;
  uploadLaeuft: boolean;
  wartetAufVerbindung: boolean;
}

/** Messwerte eines Durchgangs, gehen ohne Geraeteangaben in die Telemetrie. */
interface Zeiten {
  prepareImageMs?: number;
  enqueueMs?: number;
  totalMs?: number;
  versuche?: number;
}

/** Ein Durchgang vom Foto bis zum Ergebnis (api.js). */
interface Durchgang {
  myId: number;
  traceId: string;
  beginn: number;
  timings: Zeiten;
}

/** Durchgang eines frisch eingereichten Fotos: das Hochladen laesst sich abbrechen. */
interface Uploadlauf extends Durchgang {
  abbruch: AbortController;
}

/** Wie die Abfrage eines Auftrags endet; null = von einem neueren Durchgang abgeloest. */
interface Ausgang {
  result?: Anzeigeergebnis;
  error?: string;
  reason?: string;
  transient?: boolean;
  abandoned?: boolean;
  aufgegeben?: boolean;
}

/** Ein eingereihter Auftrag dieses Tabs. */
interface Auftragsmarke {
  jobId: string;
  resultToken: string | null;
}

/** Antwort mit einem Leser, dessen Zeitgrenze bis zum Ende des Rumpfs gilt (netz-hilfen.js). */
interface Netzantwort extends Response {
  jsonMitTimeout: () => Promise<unknown>;
}

/** Rumpf einer Ablehnung beim Einreihen. */
interface Ablehnungsrumpf {
  blocked?: string;
  retryAfterSeconds?: number;
  maintenance?: boolean;
  message?: string;
}

/** Fehler rund ums Foto mit den Diagnosefeldern der Datei. */
interface Fotofehler extends Error {
  fileFormat?: string;
  errorDetail?: string;
  fileSizeKb?: number;
  msSeitAuswahl?: number | null;
  zweiterLeseweg?: string;
  kopfLesetest?: string;
  ausweichweg?: string;
  dateizeit?: string;
  versuche?: number;
}

/** Zusatzangaben zu einer Fehlermeldung (error-logger.js prueft jeden Wert). */
interface Fehlerkontext {
  phase?: string;
  durationMs?: number;
  requestId?: string;
  traceId?: string;
  httpStatus?: number;
  versuche?: number;
  wakeLock?: string;
  fileFormat?: string;
  errorDetail?: string;
  fileSizeKb?: number;
  msSeitAuswahl?: number | null;
  zweiterLeseweg?: string;
  kopfLesetest?: string;
  ausweichweg?: string;
  dateizeit?: string;
  zeitsprung?: string;
  timings?: object;
}

/** Zusatzangaben zu einer Erfolgsmeldung (telemetry-logger.js). */
interface Messkontext {
  durationMs?: number;
  versuche?: number;
  timings?: object;
  meta?: object;
}

/** Grobe Geraete- und Netzangaben zu einer Fehlermeldung. */
interface Geraeteangaben {
  effectiveType?: string;
  downlinkMbps?: number;
  rttMs?: number;
  saveData?: boolean;
  language?: string;
  automatisiert?: boolean;
  screen?: "small" | "medium" | "large";
}

/** Ein Weg, die Bytes eines Fotos zu holen, und wie er ausging. */
interface Leseergebnis {
  bytes: ArrayBuffer | null;
  ergebnis: string;
}

/** Antwort von GET /api/stats. */
interface Statistikantwort {
  current: {
    count: number;
    limit: number;
    hourlyTotal: number;
    limitActive: boolean;
    retryAfterSeconds: number;
  };
  totals: { allTime: number; today: number; week: number; month: number };
  maintenance?: { enabled: boolean; message?: string };
  realitaetsCheck?: { eingaben: number; mittelProzent: number | null };
}

/** Eine Welle des Live-Texts, wie sie die Statusabfrage liefert. */
interface Livewelle {
  standard: string;
  beast: string | null;
  kartenStandard: LiveKarte[] | null;
  kartenBeast: LiveKarte[] | null;
  versuch?: number;
  tippAnlaufMs?: number;
}

/** Text einer Ansicht: was da ist und wie viel davon schon getippt wurde. */
interface Tippstand {
  text: string;
  fest: number;
}

/** Ein Lauf der Live-Anzeige (live-anzeige.js). */
interface Livelauf {
  stop: boolean;
  tippt: boolean;
  aktiv: Ansicht;
  spinnerZustand: "warten" | "beastWartet" | null;
  rotationRunde: number;
  schnellvorlauf: boolean;
  vorlaufTempo?: number;
  tippStartAb: number;
  tippRunde: number;
  nachscrollZuletzt: number;
  puffer: Record<Ansicht, Tippstand>;
}

/** Die Enthuellung des fertigen Ergebnisses, Karte fuer Karte. */
interface Enthuellung {
  stop: boolean;
  einheiten?: Enthuellungsteile;
}

interface Enthuellungsteile {
  boxen: Array<Element | null>;
  faktenKinder: Element[];
  dvKarte: Element | null;
  dvZahl: Element | null;
  dvEndText: string | null;
}

/** Die Seite fuehrt den Blick, bis jemand selbst scrollt. */
interface Fuehrung {
  aktiv: boolean;
  listener: ((ereignis: Event) => void) | null;
  tippPhase?: boolean;
}

/** Zustand des Hinweises auf den Beast-Umschalter (beast-lockruf.js). */
interface Lockruf {
  schalter: HTMLElement;
  pille: Element;
  spur: Element;
  gelaufen: boolean;
  benutzt: boolean;
  startUhr: Zeitgeber | null;
  endUhr: Zeitgeber | null;
  fuellung: Element | null;
  wache: IntersectionObserver | null;
}

/** Eine Karte auf dem Bildschirm; vor dem Ergebnis noch ohne Sicherheit. */
type Kartentext = Pick<Karte, "label" | "value"> & { confidence?: number };

/** Texte des Echtheits-Nachweises in einer Sprache (echtheit-pruefen.js). */
interface Echtheitstexte {
  unmoeglich: string;
  holen: string;
  nichtErreichbar: (grund: string) => string;
  keineDateien: string;
  gescheitert: string;
  veroeffentlicht: string;
  fassung: string;
  zuPruefen: string;
  dateien: string;
  pruefe: (fertig: number, gesamt: number) => string;
  nichtLadbar: (pfad: string, grund: string) => string;
  abweichung: (pfad: string) => string;
  ok: (pfad: string) => string;
  messproblemZeile: (anzahl: number) => string;
  messproblemSatz: (anzahl: number) => string;
  abweichungZeile: (anzahl: number, gesamt: number) => string;
  abweichungSatz: (anzahl: number, gesamt: number) => string;
  gutZeile: (anzahl: number, gesamt: number) => string;
  gutSatz: (anzahl: number, fassung: string) => string;
  nochmal: string;
}

/** Frage des Realitaets-Checks. */
interface Checkfrage {
  key: string;
  labelKey: string;
  folgenKey: string;
  binaer?: boolean;
}

/** Was der Sprachumschalter von der Seite braucht; jede Seite gibt nur, was sie hat. */
interface Sprachwechselhaken {
  analysiere?: (datei: File) => void;
  zuruecksetze?: () => void;
  zeichneNeu?: () => void;
}

/* ── Der HEIC-Dekoder (public/lib/libheif) ── */

interface HeicBild {
  get_width(): number;
  get_height(): number;
  display(ziel: ImageData, fertig: (ergebnis: ImageData | null) => void): void;
}

interface HeicModul {
  calledRun?: boolean;
  onRuntimeInitialized?: () => void;
  HeifDecoder: new () => { decode(bytes: Uint8Array): HeicBild[] };
}

/* ── Was nur manche Browser kennen ── */

/** Netzangaben (Network Information API); fehlt in Safari und Firefox. */
interface Netzangaben {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
}

interface Navigator {
  connection?: Netzangaben;
  mozConnection?: Netzangaben;
  webkitConnection?: Netzangaben;
}

interface Window {
  /** Safari vor Version 14.1. */
  webkitAudioContext?: typeof AudioContext;
  libheif?: (einstellungen: { wasmBinary: ArrayBuffer }) => HeicModul;
}
