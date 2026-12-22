/* server.d.ts — die gemeinsamen Formen des Servers, an EINER Stelle.

   Nur fuer den Pruefer (scripts/typpruefung.mjs). Der Ordner functions/scripts
   gehoert nicht zum Server-Paket (firebase.json), die Datei wird nie
   ausgeliefert und nie geladen. Was Browser und Server teilen (Profil, Karte,
   Ergebnis), steht in scripts/typen/gemeinsam.d.ts. */

import type {
  CollectionReference,
  DocumentData,
  DocumentReference,
  FieldValue,
  Timestamp,
} from "firebase-admin/firestore";
import type { Request } from "firebase-functions/v2/https";
import type { Response as ExpressAntwort } from "express";

declare global {
  /** Node nimmt auch null an; die Typen von Node kennen nur undefined. */
  function clearTimeout(zeitgeber: NodeJS.Timeout | null | undefined): void;

  type Anfrage = Request;
  type Antwort = ExpressAntwort;

  /** Fehler, wie sie im Server herumgereicht werden: ein Error mit Zusatzfeldern. */
  interface Fehler extends Error {
    code?: string | number | null;
    status?: number;
    /** Die Verbindung zu Mistral riss ab (verbindungsfehler.js). */
    verbindungsabbruch?: boolean;
    teiltext?: string;
    /** Karten des ersten Versuchs, falls der zweite nichts bringt (mistral.js). */
    geretteteKarten?: KiAntwort | null;
    wiederholungen?: number;
    /** Code der Abrechnung bei 402/403 (guthaben-wache.js). */
    abrechnungsCode?: string | null;
    zeitlimit?: boolean;
    nachlaufVerzichtet?: boolean;
  }

  /** Ein Geheimnis aus firebase-functions/params (oder seine Attrappe). */
  interface Geheimnis {
    value(): string;
  }

  /** Der Einstellungssatz: alle Pflichtfelder, jedes eine Zahl. */
  type Betriebswerte = Record<keyof typeof import("../../src/betriebsprofil")._FELDER, number>;

  /** Was geltendeWerte() liefert; ohne gueltigen Satz ist `werte` null. */
  interface GeltenderSatz {
    werte: Betriebswerte | null;
    quelle: string;
    grund?: string | null;
    profil?: string | null;
    modell?: string | null;
    zeit?: number;
    letzterStand?: boolean;
  }

  /** Der zuletzt gueltig gelesene Einstellungssatz. */
  interface Lesestand {
    werte: Betriebswerte;
    profil?: string | null;
    modell?: string | null;
    gelesen: number;
  }

  /** Was am Aufruf je Modell anders ist (modell-einstellungen.js). */
  interface ModellEinstellung {
    zusageBelegt?: boolean;
    aufrufZusatz: { reasoning_effort?: string };
    ohneTemperatur?: boolean;
    kurzauftrag?: boolean;
    ausgabeToken?: number;
    werbeMaxTokens: number;
    werbeZeitgrenzeMs: number;
    analyseZeitgrenzeMs: number;
    neuversuchBeiZeitgrenze?: boolean;
    mindestAusgabeToken: number;
    dauerFaktor: number;
    tippAnlaufMs: number;
  }

  /** Anonyme Kennzahlen einer Analyse, am Auftrag gespeichert. */
  interface Kennzahlen {
    kiMs: number;
    kiWiederholungen: number;
    tokenEingabe: number;
    tokenZwischenspeicher: number;
    tokenAusgabe: number;
    werbeAufruf?: string;
  }

  /** Ein Auftrag, wie er in Firestore steht (Sammlung `jobs`). */
  interface AuftragsDaten {
    status: AuftragsStatus;
    createdAt: number;
    expiresAt?: Timestamp;
    lastSeenAt?: number;
    startedAt?: number | null;
    finishedAt?: number | null;
    deliveredAt?: number | null;
    eingereihtAm?: number;
    lang: string;
    imagePath: string | null;
    exif: Kameradaten;
    resultToken: string | null;
    zaehlerStempel: number | null;
    zaehlerNachtrag: boolean;
    result: Ergebnis | null;
    errorReason: string | null;
    attempts: number;
    abschlussMarke?: string | null;
    gemeldet?: boolean | null;
    abbruchArt?: string;
    kennzahlen?: Kennzahlen;
    /** Schon in die dauerhaften Zaehler uebernommen (statistik.js). */
    gezaehlt?: boolean;
    rcTicketHash?: string | null;
    rcTicketMarke?: string;
    liveText?: string;
    liveTextStand?: number;
    liveTextVersuch?: number;
    liveTextBeast?: string | null;
    liveKartenStandard?: LiveKarte[] | null;
    liveKartenBeast?: LiveKarte[] | null;
    /** Steht in keinem heutigen Auftrag; das Protokoll maskiert sie trotzdem. */
    traceId?: string;
  }

  /** Ein Auftrag samt seiner Nummer (getJob). */
  interface Auftrag extends AuftragsDaten {
    id: string;
  }

  type AuftragsSammlung = CollectionReference<AuftragsDaten, DocumentData>;
  type AuftragsVerweis = DocumentReference<AuftragsDaten, DocumentData>;
  type Verweis = DocumentReference;

  /** Ein gelesenes Dokument, dessen `data()` erst nach der Frage `exists`
      benutzt wird. Firestore selbst kennt diese Verbindung in seinen Typen nicht. */
  interface Stand<T extends object> {
    exists: boolean;
    data(): T;
  }

  /** Eine gemessene Analysedauer im Ring: Sekunden, Zeitpunkt (durchsatz.js). */
  interface Dauerwert {
    s: number;
    t: number;
  }

  /** Dokumente der Messung: der Ring der letzten Dauern und die Historie je Tag. */
  type Dauerring = { werte?: Dauerwert[] };
  type Tageshistorie = { tage?: Messtag[] };

  /** Zeitpunkt im Stundenfenster: heute eine Zahl, in alten Staenden ein Firestore-Zeitstempel. */
  type Zeitmarke = (number & { toMillis?: undefined }) | Timestamp;

  /** Der Zaehlerstand im Stundenfenster (Dokument stats/current). */
  interface Zaehlerstand {
    recentAnalyses?: Zeitmarke[];
    limit?: number | null;
    limitBis?: number | null;
    windowMinutes?: number;
    boostMarke?: string;
    limitMeldung?: LimitMeldung | null;
  }

  interface LimitMeldung {
    limit: number;
    reserviertAm?: number;
    gemeldetAm?: number | null;
    marke?: number;
  }

  /** Antwort des Stundenzaehlers auf einen Einlass (counter.js). */
  interface Einlass {
    allowed: boolean;
    count: number;
    limit: number | null;
    retryAfterSeconds?: number;
    hourlyTotal?: number;
    justReached?: boolean;
    notbremse?: boolean;
    nachtragNoetig?: boolean;
    stempel?: number;
    grund?: string;
    error?: string | null;
  }

  /** Ein Zaehlversuch, der auch nach seinem Zeitlimit noch eintragen koennte (counter.js). */
  interface Zaehllauf {
    start: number;
    zeitlimit: boolean;
    verzichtet: boolean;
    eingetragen: boolean;
  }

  /** Die Summen der Statistikseite (Dokument stats/totals). */
  interface Summenstand {
    allTime?: number;
    today?: number;
    todayDate?: string;
    week?: number;
    weekStart?: string;
    month?: number;
    monthKey?: string;
    year?: number;
    yearKey?: string;
    letzteMarke?: string;
  }

  /** Warnzeile zum ersten Abriss eines Analyse-Aufrufs (verbindungsfehler.js). */
  interface Abbruchangaben {
    profil: string | null;
    attempt: string;
    err: Fehler;
  }

  /** Eine Ablehnung am Einlass: Zaehlgrund, HTTP-Status, Antwort. */
  interface Abweisung {
    grund: string;
    status: number;
    rumpf: Record<string, unknown>;
  }

  /** Das hochgeladene Foto. */
  interface Foto {
    buffer: Buffer;
    mimeType: string;
    size: number;
    filename?: string;
  }

  /** Formularfelder und JSON-Rumpf: Eingaben von aussen, daher ungeprueft. */
  type Felder = Record<string, unknown>;

  /** Rumpf einer Meldung des Browsers. Die Formen der Teile sind nur erwartet,
      nicht geprueft: Jede Annahmestelle sieht selbst nach. */
  interface Meldung extends Felder {
    timings?: Felder;
    client?: Felder;
    meta?: Felder;
    stufen?: Felder;
  }

  /** Ein Profil, wie die KI es schickt: nach der Reparatur begrenzt, aber evtl. unvollstaendig. */
  type KiProfil = Partial<Profil>;

  /** Die zerlegte Antwort der KI (json-repair.js). */
  interface KiAntwort extends KiProfil {
    standard?: KiProfil;
    beast?: KiProfil;
    hard_facts?: Grundangaben;
    subject?: unknown;
    visible_text?: unknown;
  }

  interface Grundangaben {
    alter_geschlecht?: unknown;
    herkunft?: unknown;
  }

  /** Beide Profile samt dem, was die Pipeline daraus ableitet (mistral.js). */
  interface KiErgebnis {
    normal: Profil | null;
    boost: Profil | null;
    absage?: boolean;
    subject?: string;
    visibleText?: string;
    alterAnker?: string | null;
    alterUnlesbar?: boolean;
  }

  /** Kinderschutz-Filter (minor-safety.js): die zwei Ansichten und die zwei Listen darin. */
  type Modus = "normal" | "boost";
  type Listenfeld = "ad_targeting" | "manipulation_triggers";
  type Profilpaar = { [ansicht in Modus]?: Profil | null };

  /** Eine Wortliste samt ihren Suchmustern. */
  interface Sperrliste {
    ueberall: string[];
    nurAlsWerbung: string[];
    harmlos: RegExp;
    satz: RegExp;
    werbung: RegExp;
  }

  interface Schutzangaben {
    lang?: string;
    alterText?: string;
    alterUnlesbar?: boolean;
    /** Zahlen von 0 bis unter 1; nur Tests geben ihn vor. */
    zufall?: () => number;
  }

  interface Schutzstufen {
    minderjaehrig: boolean;
    kind: boolean;
  }

  interface Schutzperson {
    minderjaehrig: boolean;
    lang?: string;
  }

  interface Verstoss {
    grund: "immer" | "minor";
    stichwort: string;
  }

  /** Was der Filter getan hat: nur Feldnamen, Listenwoerter und Zahlen. */
  interface Kinderschutzbericht {
    applied: boolean;
    alter: number | null;
    alterBis: number | null;
    alterUnlesbar?: boolean;
    minderjaehrig?: boolean;
    entfernt: Array<Verstoss & { modus: Modus; feld: Listenfeld; eintrag: string }>;
    durchgerutscht: Array<Verstoss & { modus: Modus; feld: string }>;
    satzEntfernt: Array<{ modus: Modus; feld: string }>;
    werbung: { [ansicht in Modus]?: number | null };
    gekappt: Array<{ modus: Modus; feld: Listenfeld; von: number; auf: number }>;
    lang: string | null;
  }

  /** Die Wortpruefungen, die minor-safety.js an minor-safety-fliesstext.js gibt. */
  interface Wortpruefungen {
    hartesWort(text: string): string | null;
    wortDerStufe2(text: string): string | null;
    ohneHarteSaetze(text: string): string;
  }

  interface Altersangabe {
    alterText?: string;
    alterUnlesbar?: boolean;
  }

  /** Der Text, der waehrend der Analyse schon lesbar ist. */
  interface LiveStand {
    standard: string | null;
    beast: string | null;
    kartenStandard?: LiveKarte[];
    kartenBeast?: LiveKarte[];
    versuch?: number;
  }
  /** Live-Stand, wie setLiveText ihn annimmt: Teile duerfen fehlen. */
  type LiveEingabe = Partial<LiveStand>;
  type LiveEmpfaenger = (texte: LiveStand) => unknown;

  /** Was waehrend einer Analyse gemessen wird; mistral.js fuellt es. */
  interface Messung {
    httpMs?: number;
    waitMs?: number;
    wiederholungen?: number;
    gemessen?: boolean;
    modell?: string;
    absage?: boolean;
    zusatzversuche?: number;
    tokenEingabe?: number;
    tokenZwischenspeicher?: number;
    tokenAusgabe?: number;
    werbeAufruf?: string;
    werbeFehler?: unknown;
    kiFehler?: unknown;
  }

  /** Ein Durchlauf der Pipeline fuer einen Auftrag (job-pipelines.js). */
  interface Lauf {
    jobId: string;
    messung: Messung;
    kiMs: number;
  }

  /** Liefert, wie viel Zeit der Analyse noch bleibt. */
  type Restbudget = () => number;

  /** Ein Aufruf an Mistral (mistral-http.js). */
  interface KiAufruf {
    model: string;
    messages: Array<{ role: string; content: unknown }>;
    maxTokens: number;
    temperature?: number;
    forceJSON?: boolean;
    antwortSchema?: object;
    cacheKey?: string;
    timeoutMs?: number;
    timeoutCapMs?: number;
    ueberlastWartezeitenMs?: number[];
    onLiveText?: LiveEmpfaenger;
  }

  /** Beides verlangt pruefePflichtwerte (mistral-http.js) vor jedem Aufruf. */
  type Pflichtwerte = Required<Pick<KiAufruf, "timeoutCapMs" | "ueberlastWartezeitenMs">>;

  /** Verbrauchsangaben von Mistral; die Feldnamen wechselten schon mehrfach. */
  interface KiVerbrauch {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    cached_tokens?: number;
    prompt_cache_hit_tokens?: number;
  }

  /** Die gelesene Antwort, bevor sie zerlegt wird. */
  interface KiRohantwort {
    text: string;
    finishReason: string;
    usage: KiVerbrauch;
  }

  /** Was ein Aufruf an Mistral liefert. */
  interface KiAufrufErgebnis {
    text: string;
    finishReason: string;
    promptTokens: number;
    outputTokens: number;
    cachedTokens: number;
    httpMs: number;
    wiederholungen: number;
    waitMs?: number;
  }

  /** Texte je Sprache (locales/<sprache>/prompts.js). */
  interface Auftragstexte {
    injectionWarning: string;
    alterNichtLesbar: string;
    geschlechtSatz: string;
    geschlechtUnklarSatz: string;
    singleLargePromptVarianten: string[];
    singleLargePrompt: string;
    brandBlocklistBlock(brands: string): string;
    nachfrageHinweis(fehlend: FehlendeKarten): string;
    beastAdsSystem: string;
    beastAdsSystemKind: string;
    beastAdsUser(p: WerbeAngaben): string;
  }

  interface WerbeAngaben {
    alter: string;
    verletzlichkeit: string;
    gesundheit: string;
    kaufkraft: string;
    profileText: string;
    standardAds: string;
  }

  interface FehlendeKarten {
    standard: string[];
    beast: string[];
  }

  /** Eine ausgefuellte Beispiel-Antwort (locales/<sprache>/muster.js). */
  interface Formvorlage {
    standard: Profil;
    beast: Profil;
    [feld: string]: unknown;
  }

  /** Karten einer Formvorlage: je Schluessel Text und Sicherheit (muster.js). */
  type Musterkarten = Record<string, [text: string, sicherheit: number]>;
  interface Mustertexte {
    profileText: string;
    karten: Musterkarten;
  }

  /** Eine Textstelle, die der Kurzauftrag anders fasst (locales/<sprache>/kurzauftrag.js). */
  interface Textaenderung {
    text?: string;
    von?: string;
    bis?: string;
    nach?: string;
    neu: string;
    anzahl?: number;
  }

  /** Was fliesstexte() aus einem Profil liefert (profil-texte.js). */
  type Fliesstext =
    | { art: "fazit"; feld: string; text: string }
    | { art: "ueberschrift" | "karte"; feld: string; text: string; schluessel: string };

  /** Sendet einen Text aufs Handy; true, wenn er zugestellt ist. */
  type Melder = (text: string) => Promise<unknown>;

  /** Verschachtelte Summen der dauerhaften Zaehler (statistik.js). */
  interface Summen {
    [feld: string]: number | Summen;
  }
  interface Inkremente {
    [feld: string]: FieldValue | Inkremente;
  }

  /** Ein Laufzeit-Tag: Datum und gemessene Sekunden (durchsatz.js). */
  interface Messtag {
    d: string;
    w: number[];
  }

  /** Wahlmoeglichkeiten eines Analyse-Aufrufs; die Indizes nur fuer Tests und Messungen. */
  interface AnalyseOptionen {
    messung?: Messung;
    onLiveText?: LiveEmpfaenger;
    musterIndex?: number;
    blocklistIndex?: number;
  }

  /** Messung, nachdem der Analyse-Aufruf seine Zaehler angelegt hat. */
  type Messdauer = Messung & Required<Pick<Messung, "httpMs" | "waitMs" | "wiederholungen" | "gemessen" | "modell">>;

  /** Zeitgrenze eines einzelnen Versuchs (mistral-http.js). */
  interface Versuchsuhr {
    ms: number;
    signal: AbortSignal;
    stoppe(): void;
  }

  /** Ein Stueck JSON von Mistral: Teil des Datenstroms, ganze Antwort oder Fehlermeldung. */
  interface KiStueck {
    choices?: Array<{
      delta?: { content?: unknown };
      message?: { content?: unknown };
      finish_reason?: string | null;
    }>;
    usage?: KiVerbrauch;
    error?: unknown;
    object?: unknown;
    code?: unknown;
  }

  /** Letzte Stelle, an der eine abgeschnittene Antwort sicher endet (json-abgeschnitten.js). */
  interface Schnittstelle {
    ende: number;
    offen: string[];
  }

  /** Ein Versuch, die Antwort der KI als JSON zu lesen. */
  interface Leseversuch {
    parsed: KiAntwort | null;
    error?: unknown;
    stage?: string;
    cleaned?: string;
  }
  type Reparaturmelder = (stufe: string, fehler?: unknown) => void;

  /** Kennungen eines Einlasses, fuer Protokoll und Kopfzeile (handle-enqueue.js). */
  interface Einlasslauf {
    requestId: string;
    traceId: string | null;
  }

  interface Meldegeheimnisse {
    ntfyUrl: Geheimnis;
    ntfyTopic: Geheimnis;
    adminSecret: Geheimnis;
  }

  /** Ein geprueftes Foto samt allem, was der Auftrag daraus braucht. */
  interface Upload {
    file: Foto;
    exif: Kameradaten;
    lang: string;
    festeNummer: string | null;
  }

  /** Was die zweite Haelfte des Einlasses braucht (einreichung.js). */
  interface Einlasslage extends Einlasslauf {
    jobId: string;
    resultToken: string | null;
    imagePath: string;
    stempel?: number | null;
    einlassgrenze: number | null;
    file: Foto;
  }

  type Weiterfuehren = (job: Auftrag) => Promise<unknown>;

  /** Womit sich eine Admin-Anfrage ausgewiesen hat (handle-admin.js). */
  interface Anmeldung {
    perBearer: boolean;
    perNonce: boolean;
    nonce: string;
  }

  /** Wer auf einen freien Platz fuer einen KI-Aufruf wartet (throttle.js). */
  interface Wartender {
    resolve: (freigeben: () => void) => void;
    reject: (fehler: Error) => void;
    timeoutId: NodeJS.Timeout | null;
  }

  /** Was getStats() liefert: die Zahlen der Statistikseite. */
  type Kennzahlenstand = Awaited<ReturnType<typeof import("../../src/counter").getStats>>;

  /** Zustand der Werbe-Wache (Dokument stats/werbe-wache). */
  interface Werbezustand {
    geprueftBis: number | null;
    ausfallSeit: number | null;
    letzterFehlversuch: number | null;
    fehlversuche: number;
    gemeldetFuer: number | null;
    reserviertFuer: number | null;
    reserviertBis: number | null;
  }

  interface Werbeereignis {
    finishedAt: number;
    werbeAufruf: string | null;
  }

  /** Das Fach im Bildspeicher, so weit wir es benutzen (queue-storage.js). */
  interface Bildablage {
    name?: string;
    storage?: Speicherdienst;
    file(pfad: string): {
      save(inhalt: Buffer, optionen: object): Promise<unknown>;
      download(): Promise<[Buffer]>;
      getMetadata(): Promise<[{ contentType?: string }, ...unknown[]]>;
      delete(optionen?: object): Promise<unknown>;
    };
  }

  /** Ein Fach der echten Bibliothek: mit Namen und Dienst (foto-laden.js, hatSpeicherDienst). */
  type Speicherfach = Bildablage & { name: string; storage: Speicherdienst };

  /** Der Speicherdienst der Google-Bibliothek, so weit foto-laden.js ihn benutzt. */
  interface Speicherdienst {
    apiEndpoint?: string;
    retryOptions?: Wiederholregeln;
    authClient: { getAccessToken(): Promise<string | null | undefined | { token?: string | null }> };
    crc32cGenerator?: () => { update(daten: Buffer): void; toString(): string };
  }

  interface Wiederholregeln {
    autoRetry?: boolean;
    maxRetries?: number;
    maxRetryDelay?: number;
    retryDelayMultiplier?: number;
  }

  /** Eine bewertete Frist samt lesbarem Datum (zusagen.js, handle-erinnerung.js). */
  type Friststand = ReturnType<typeof import("../../src/zusagen").bewerteFrist> & { datumText: string };

  /** Eine datierte oeffentliche Zusage, an die erinnert wird. */
  interface Zusage {
    kennung: string;
    pfad: string;
    lese: (html: string) => Date | null;
    vorwarnungTage: number;
    meldung: (stand: Friststand) => { titel: string; text: string };
    tags: string[];
    knopf: { label: string; url: string };
  }

  interface Erinnerungsoptionen {
    ntfyUrl?: string;
    ntfyTopic?: string;
    abruf?: typeof fetch;
    jetzt?: number;
  }

  /** Was ein Lauf des Aufraeumdienstes ueber sich weiss (handle-reap.js). */
  interface Aufraeumlauf {
    /** Bis dahin darf der laufende Abschnitt arbeiten (aufraeum-abfragen.js). */
    ende: number;
    ohneBetriebswerte?: boolean;
    /** Mindestens ein Schritt endete mit einem Fehler. */
    schrittGescheitert?: boolean;
    /** Mindestens eine Abfrage oder ein Schritt antwortete nicht rechtzeitig. */
    zeitgrenze?: boolean;
    /** Etwas blieb liegen: kein Lebenszeichen. */
    unvollstaendig?: boolean;
    zaehlenGescheitert?: boolean;
    /** Spaetester Zeitpunkt, bis zu dem dieser Lauf noch zaehlt (statistik.js). */
    zaehlenBis?: number;
  }

  /** Inhalt eines beobachteten Dokuments; null, wenn es fehlt (erinnerungs-waechter.js). */
  type Waechterdaten = Record<string, unknown> | null;

  interface Stoerung {
    seit: number;
    error: string;
    hinweis: string;
    [angabe: string]: unknown;
  }

  interface Beobachtung {
    pfad: string;
    was: string;
    pruefe: (daten: Waechterdaten, jetzt: number, ref: Verweis) => Stoerung[] | Promise<Stoerung[]>;
  }

  /** Vergleich Einstellungssatz gegen Warteschlange (kapazitaets-wache.js). */
  interface Kapazitaetsbefund {
    auffaellig: boolean;
    grund: string;
    zahlen: { imCode: number | null; inDerQueue: number | null };
  }

  /** Was ein Lauf der Kapazitaets-Wache zurueckgibt. */
  interface Kapazitaetsergebnis extends Partial<Kapazitaetsbefund> {
    grund: string;
    gemeldet?: boolean;
    rate?: Kapazitaetsbefund;
    parallelitaet?: Kapazitaetsbefund;
    meldung?: string | null;
  }

  /** Zaehler einer Adresse im laufenden Fenster (middleware.js). */
  interface Adresseintrag {
    count: number;
    resetAt: number;
    zeitgeber: NodeJS.Timeout | null;
  }

  /** Ein Text je Tierart; `_` gilt fuer alle uebrigen (locales/<sprache>/animals.js). */
  type Tiertext = string | Record<string, string>;
  type Tierangaben = Record<string, string>;

  interface Tiermodus {
    categories: Record<string, { confidence: number; value?: string; values?: Record<string, string> }>;
    ad_targeting: Tiertext[];
    manipulation_triggers: Tiertext[];
    profileText: string;
  }

  interface Tiertexte {
    types: Record<string, Tierangaben>;
    labels: Record<string, string>;
    normal: Tiermodus;
    boost: Tiermodus;
  }

  interface Kurzauftragstexte {
    sicherheit: string[];
    aenderungen: Textaenderung[];
  }
}
