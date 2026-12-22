/* gemeinsam.d.ts — Formen, die Browser und Server teilen: was der Server
   zurueckgibt und der Browser anzeigt.

   Nur fuer den Pruefer (scripts/typpruefung.mjs). Die Datei wird nie
   ausgeliefert und nie geladen. Ohne import/export: Jeder Name hier gilt in
   allen geprueften Dateien, ohne dass man ihn holen muss. */

/** Eine Karte im Profil („Alter & Geschlecht“, „Kaufkraft“ …). */
interface Karte {
  label: string;
  value: string;
  confidence: number;
}

/** Karten je Schluessel; ein Schluessel kann fehlen. */
type Karten = Partial<Record<string, Karte>>;

/** Ein fertiges Profil (serioese Ansicht oder Beast-Ansicht). */
interface Profil {
  categories: Karten;
  ad_targeting: string[];
  manipulation_triggers: string[];
  profileText: string;
}

/** Eine Karte, die schon waehrend der Analyse ankommt. */
interface LiveKarte {
  schluessel: string;
  bezeichnung: string;
  wert: string;
}

/** Kamera-Angaben, die der Server bekommt — nie GPS, nie Aufnahmezeit. */
interface Kameradaten {
  make?: string;
  model?: string;
}

/** Das gespeicherte und angezeigte Ergebnis einer Analyse. */
interface Ergebnis {
  profiles: { normal: Profil; boost: Profil } | null;
  /** Schluessel des Hinweises, wenn es kein Profil gibt (`blocked.…`). */
  blockedReason?: string;
  privacyRisks: string[];
  exif: Kameradaten;
  meta: {
    mode: "multimodal" | "animal" | "blocked";
    subject?: string;
    alterUnlesbar?: boolean;
  };
}

/** Zustand eines Auftrags in der Warteschlange. */
type AuftragsStatus = "queued" | "processing" | "done" | "failed" | "abandoned";

/** Antwort der Statusabfrage (GET /api/job-status). */
interface Statusantwort {
  status: AuftragsStatus;
  position?: number;
  etaSeconds?: number | null;
  errorReason?: string;
  /* Vorgriff auf das Ergebnis, waehrend die KI noch schreibt */
  liveText?: string;
  liveTextStand?: number | null;
  liveTextVersuch?: number;
  liveTextBeast?: string;
  liveKartenStandard?: LiveKarte[];
  liveKartenBeast?: LiveKarte[];
  tippAnlaufMs?: number;
  /* nur bei status "done" */
  result?: Ergebnis | null;
  tokenRequired?: boolean;
  rcTicket?: string;
}

/** Sagt dem Pruefer, was die zwei Fragen beantworten: Es ist eine Zahl. */
interface NumberConstructor {
  isInteger(wert: unknown): wert is number;
  isFinite(wert: unknown): wert is number;
}
