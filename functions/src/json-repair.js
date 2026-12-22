"use strict";

/**
 * json-repair.js — Defensive JSON-Parsing-Schicht für LLM-Outputs.
 *
 * LLMs liefern manchmal kaputtes JSON, obwohl der Inhalt vollständig ist:
 *   - Markdown-Fencing (```json ... ```)
 *   - Trailing Commas (`,}` oder `,]`)
 *   - Typografische Anführungszeichen als Begrenzer (“a”: “b”)
 *   - Unescapte Anführungszeichen in Strings
 *   - Truncation am max_tokens-Limit (mitten im Wort abgebrochen)
 *
 * Strategie: vier Reparatur-Stufen, von strikt bis großzügig. Wenn alle
 * scheitern, wird `null` zurückgegeben — der Aufrufer muss dann selbst
 * entscheiden, ob ein Retry mit härterem Prompt sinnvoll ist oder ob ein
 * Fallback-Anbieter greift.
 *
 * Test-Fixtures aus `compare-failed-mistral-large-3-*.txt` (Mistral hat
 * heute beide Failure-Modi gezeigt: Malformed-JSON und Truncation).
 */

const { alsZahl } = require("./sicherheit");
const { isLikelyTruncated, tryParseTruncated } = require("./json-abgeschnitten");
/** @type {typeof import("json5")|null} */
let json5;
try {
  json5 = require("json5");
} catch (_e) {
  /* Falls json5 nicht installiert ist, läuft Stage 3 leer durch — kein Crash. */
  json5 = null;
}

/* Maximale Größe pro String-Feld nach Repair (SEC-004 Bounds).
 *
 * Das sind NOTBREMSEN, keine Formatvorgabe — für die Form ist der Prompt
 * zuständig. Sie sollen nur greifen, wenn etwas grundsätzlich schiefgeht
 * (Modell dreht durch, eingeschleuster Text über ein manipuliertes Foto).
 * Im Normalbetrieb dürfen sie einen legitimen Wert NIE berühren: ein
 * mitten im Wort abgeschnittener Kartentext sieht im Workshop schlechter
 * aus als einer, der etwas zu lang ist.
 *
 * Abstand zur Realität, gemessen an 84 echten Analysen (2026-08-09,
 * mistral-large-2512, Temperatur 0.5 — längster beobachteter Wert):
 *   Kartentext      168 Zeichen → Faktor 4,8
 *   Werbe-Eintrag    36 Zeichen → Faktor 8,3
 *   Trigger         119 Zeichen → Faktor 4,2
 *   Profiltext    1.116 Zeichen → Faktor 1,8  (knappster Wert)
 * Vor dem Verkleinern erst nachmessen — der Puffer ist Absicht.
 */
const STRING_BOUND_CATEGORY = 800;
const STRING_BOUND_AD_TARGETING = 300;
const STRING_BOUND_MANIPULATION = 500;
const STRING_BOUND_PROFILE_TEXT = 2000;

/* ── Stufe 1: Direkter Parse ──────────────────────────────────────── */

/** @param {string} text
 * @returns {Leseversuch} */
function tryParseDirect(text) {
  try {
    return { parsed: JSON.parse(text), stage: "direct" };
  } catch (e) {
    return { parsed: null, error: e };
  }
}

/* ── Stufe 2: Heuristische Reparaturen ─────────────────────────────── */

/** Escapet unescapte Inner-Quotes innerhalb eines JSON-Strings.
   Heuristik: Wenn ein `"` auftaucht während wir inString sind, prüfen wir das
   nächste nicht-Whitespace-Zeichen. Ist es `:`, `,`, `}`, `]` oder EOF, war es
   ein legitimes String-Ende. Alles andere (Buchstabe, Ziffer etc.) deutet auf
   eine "inner quote" innerhalb des Strings hin (Mistral macht das gelegentlich
   in Ausdrücken wie `"attraktiver"`). In dem Fall escapen wir den Quote.
   @param {string} text */
function escapeInnerQuotes(text) {
  let result = "";
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      result += ch;
      continue;
    }
    if (ch === "\\" && inString) {
      escape = true;
      result += ch;
      continue;
    }
    if (ch === '"') {
      if (inString) {
        /* Schaue auf nächstes nicht-Whitespace-Zeichen */
        let j = i + 1;
        while (j < text.length && /\s/.test(text[j])) j++;
        const nextCh = text[j];
        if (j >= text.length || nextCh === ":" || nextCh === "," || nextCh === "}" || nextCh === "]") {
          /* Legitimes Ende eines Strings */
          inString = false;
          result += ch;
        } else {
          /* Inner Quote — escapen statt schließen */
          result += '\\"';
        }
      } else {
        inString = true;
        result += ch;
      }
      continue;
    }
    result += ch;
  }
  return result;
}

/** Escapet rohe Control-Characters (newline/carriage-return/tab) die INNERHALB
   eines JSON-Strings stehen. Mistral liefert manchmal unescaped \n im String,
   was JSON-strict invalid ist. Außerhalb von Strings bleiben sie unangetastet.
   @param {string} text */
function escapeControlCharsInStrings(text) {
  let result = "";
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      result += ch;
      continue;
    }
    if (ch === "\\" && inString) {
      escape = true;
      result += ch;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      result += ch;
      continue;
    }
    if (inString && (ch === "\n" || ch === "\r" || ch === "\t")) {
      result += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : "\\t";
      continue;
    }
    result += ch;
  }
  return result;
}

/** "Light"-Cleanup: behält alles Wesentliche, entfernt nur sicheren Müll.
   - Markdown-Fencing weg
   - Typografische Anführungszeichen durch gerade — NUR mit `tauschen` (siehe
     parseSafely)
   - Trailing Commas vor `}` und `]` (auch mit Leerzeichen davor)
   - Control-Chars in Strings escapen (häufig bei Mistral)
   Bleibt KOMPATIBEL mit Truncation-Recovery — schneidet NICHT zum letzten `}`.
   @param {unknown} text
   @param {boolean} [tauschen] */
function cleanLight(text, tauschen = true) {
  let cleaned = String(text || "");

  cleaned = cleaned.replace(/```json\s*/gi, "").replace(/```/g, "");

  if (tauschen) cleaned = cleaned.replace(/[“”„]/g, '"').replace(/[‘’‚]/g, "'");

  cleaned = escapeControlCharsInStrings(cleaned);
  cleaned = escapeInnerQuotes(cleaned);

  /* Trailing Commas: greift auch wenn vorher Whitespace steht (z.B. `1 ,\n}`).
     Der Blick zurueck `(?<!\s)` laesst die Suche nur am Anfang einer Leerraum-
     Folge ansetzen: gleiches Ergebnis, lineare Rechenzeit (BUG-2026-10-03-04). */
  cleaned = cleaned.replace(/(?<!\s)\s*,(\s*[}\]])/g, "$1");

  return cleaned.trim();
}

/** Full-Heuristic: cleanLight + Slice zum letzten `}`. Zerstört Truncation-Tail
   absichtlich, weil für vollständige JSONs typischer Output-Müll danach steht.
   @param {unknown} text
   @param {boolean} [tauschen] */
function cleanHeuristic(text, tauschen = true) {
  let cleaned = cleanLight(text, tauschen);
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  return cleaned;
}

/** @param {unknown} text
 * @param {boolean} [tauschen]
 * @returns {Leseversuch} */
function tryParseHeuristic(text, tauschen = true) {
  const cleaned = cleanHeuristic(text, tauschen);
  if (!cleaned) return { parsed: null, error: new Error("empty after cleanup") };
  try {
    return { parsed: JSON.parse(cleaned), stage: "heuristic", cleaned };
  } catch (e) {
    return { parsed: null, error: e, cleaned };
  }
}

/* ── Stufe 3: Toleranter Parser (json5) ─────────────────────────────── */

/** @param {string} cleanedText
 * @returns {Leseversuch} */
function tryParseLenient(cleanedText) {
  if (!json5) return { parsed: null, error: new Error("json5 not installed") };
  try {
    return { parsed: json5.parse(cleanedText), stage: "lenient" };
  } catch (e) {
    return { parsed: null, error: e };
  }
}

/* ── Stufe 4 (Truncation-Recovery): json-abgeschnitten.js ──────────── */

/* ── Output-Bounds (Schutz vor übergroßen Werten, identisch zu SEC-004) ── */

/* SEC-02: Kategorie-Keys landen im Frontend in einem HTML-Attribut
   (render.js: data-key="..."). Keys mit Sonderzeichen (etwa aus einem
   eingeschleusten Text im Foto) werden verworfen — zusaetzlich zum
   escapeHtml im Frontend. */
const SAFE_CATEGORY_KEY = /^[a-zA-Z0-9_]{1,50}$/;

/** @param {string} key
 * @param {Record<string, unknown>} cat
 * @returns {Karte} */
function begrenzeKarte(key, cat) {
  return {
    label: typeof cat.label === "string" ? cat.label.slice(0, 200) : String(key),
    value: typeof cat.value === "string" ? cat.value.slice(0, STRING_BOUND_CATEGORY) : "",
    confidence: alsZahl(cat.confidence),
  };
}

/** Karten, die kein Objekt sind (etwa ein Fliesstext), sind keine Karten.
 * @param {unknown} categories
 * @returns {Karten} */
function begrenzeKarten(categories) {
  if (!categories || typeof categories !== "object") return {};
  /** @type {Karten} */
  const bounded = {};
  const catKeys = Object.keys(categories)
    .filter((key) => SAFE_CATEGORY_KEY.test(key))
    .slice(0, 20);
  for (const key of catKeys) {
    const cat = /** @type {Felder} */ (categories)[key];
    if (cat && typeof cat === "object") bounded[key] = begrenzeKarte(key, /** @type {Felder} */ (cat));
  }
  return bounded;
}

/** @param {unknown} liste
 * @param {number} zeichen
 * @param {number} eintraege */
const begrenzeListe = (liste, zeichen, eintraege) =>
  Array.isArray(liste)
    ? liste
        .filter((s) => typeof s === "string")
        .map((s) => s.slice(0, zeichen))
        .slice(0, eintraege)
    : [];

/** @param {unknown} text
 * @param {number} zeichen */
const begrenzeText = (text, zeichen) => (typeof text === "string" ? text.slice(0, zeichen) : "");

/** Je Feld einer Profil-Ebene seine Grenze.
 * @type {Record<string, (wert: unknown) => unknown>} */
const GRENZEN_JE_FELD = {
  categories: begrenzeKarten,
  ad_targeting: (/** @type {unknown} */ liste) => begrenzeListe(liste, STRING_BOUND_AD_TARGETING, 20),
  manipulation_triggers: (/** @type {unknown} */ liste) => begrenzeListe(liste, STRING_BOUND_MANIPULATION, 10),
  profileText: (/** @type {unknown} */ text) => begrenzeText(text, STRING_BOUND_PROFILE_TEXT),
};

/** Begrenzt EINE Profil-Ebene; ein Feld, das fehlt, bleibt weg. Die Antwort des
   Analyse-Aufrufs traegt Felder ganz oben (etwa ad_targeting) und je ein Profil
   unter "standard" und "beast" — applyBounds ruft das deshalb für jede
   vorhandene Ebene auf.

   Vorher griffen die Bounds im Single-Large-Pfad NUR fuer das obere
   ad_targeting; Kartentexte, profileText und confidence aus standard/beast
   liefen ungeprueft durch (5.000 Zeichen blieben 5.000, confidence: 5 blieb 5),
   obwohl SECURITY.md sie als serverseitig begrenzt zusagt.
   @param {Felder|null|undefined} level */
function boundProfileLevel(level) {
  if (!level || typeof level !== "object") return;
  for (const [feld, begrenze] of Object.entries(GRENZEN_JE_FELD)) {
    if (level[feld] !== undefined) level[feld] = begrenze(level[feld]);
  }
}

/** Ein Modus, der kein Objekt ist (blosser Text, Liste, Zahl), ist kein Profil:
   Er fehlt, und die Nachfrage holt ihn. Stehen gelassen, scheiterte das
   Nachtragen, und die Fehlermeldung zitierte seinen Text (22.12.2026).
   @param {KiAntwort} parsed */
function entferneFalscheModi(parsed) {
  for (const modus of /** @type {const} */ (["standard", "beast"])) {
    const ebene = parsed[modus];
    if (!ebene || typeof ebene !== "object" || Array.isArray(ebene)) delete parsed[modus];
  }
}

/** @param {KiAntwort|null} parsed */
function applyBounds(parsed) {
  if (!parsed || typeof parsed !== "object") return null;

  entferneFalscheModi(parsed);

  /* Single-Large-Pfad: die beiden Modus-Ebenen mitnehmen. */
  boundProfileLevel(parsed.standard);
  boundProfileLevel(parsed.beast);

  /* Die beiden Anker aus hard_facts stellt mistral-ergebnis.js den Karten voran. Als
     Text gilt fuer sie die Laenge eines Kartenwerts; die Herkunft zaehlt nur
     als Text. Ein Altersanker ohne Textform bleibt stehen: Ihn liest die
     Altersauslese mit (alters-lesbarkeit.js, ankerAlsText). */
  const anker = parsed.hard_facts;
  if (anker && typeof anker === "object") {
    if (typeof anker.alter_geschlecht === "string") {
      anker.alter_geschlecht = anker.alter_geschlecht.slice(0, STRING_BOUND_CATEGORY);
    }
    if (typeof anker.herkunft === "string") anker.herkunft = anker.herkunft.slice(0, STRING_BOUND_CATEGORY);
    else if (anker.herkunft !== undefined) anker.herkunft = "";
  }

  /* Oberste Ebene: dieselben Grenzen, und jedes Feld ist danach vorhanden. */
  boundProfileLevel(/** @type {Felder} */ (parsed));
  parsed.categories ??= {};
  parsed.ad_targeting ??= [];
  parsed.manipulation_triggers ??= [];
  parsed.profileText ??= "";

  return parsed;
}

/* ── Hauptfunktion ──────────────────────────────────────────────────── */

/** Eine Zeile vor dem JSON („Hier das Ergebnis:“) darf die Rettung einer
   abgeschnittenen Antwort nicht verhindern.
   @param {string} text */
const ohneVorsatz = (text) => (text.includes("{") ? text.slice(text.indexOf("{")) : text);

/** Was eine Stufe geliefert hat: das gelesene Objekt, wenn es brauchbar ist,
   sonst null. Erfolg und Fehlschlag werden gemeldet; fehlt nur das verlangte
   Schema, bleibt die Stufe still.
   @param {Leseversuch} versuch
   @param {string} stufe
   @param {boolean} requireSchema
   @param {Reparaturmelder} onRepair */
function uebernimm({ parsed, error }, stufe, requireSchema, onRepair) {
  if (parsed == null) {
    onRepair(`${stufe}-failed`, error);
    return null;
  }
  if (requireSchema && !parsed.categories) return null;
  onRepair(stufe);
  return parsed;
}

/** Stufen 2 bis 4. Gibt das gelesene Objekt zurueck oder null.
 * @param {string} text
 * @param {boolean} tauschen
 * @param {boolean} requireSchema
 * @param {Reparaturmelder} onRepair */
function repariere(text, tauschen, requireSchema, onRepair) {
  /* Wenn der Text offensichtlich abgeschnitten ist (unbalancierte Klammern oder
     unclosed string), gehen wir DIREKT zu Stufe 4. Sonst würde Stufe 2 mit ihrem
     "slice bis zum letzten }" den Truncation-Tail zerstören und ad_targeting etc.
     gingen verloren. */
  const cleanedPreserved = ohneVorsatz(cleanLight(text, tauschen));
  const abgeschnitten = isLikelyTruncated(cleanedPreserved);
  if (abgeschnitten) {
    const gerettet = uebernimm(tryParseTruncated(cleanedPreserved), "truncation-recovery", requireSchema, onRepair);
    if (gerettet != null) return gerettet;
  }

  /* Stufe 2: heuristisch (slice bis zum letzten `}`) */
  const heuristic = tryParseHeuristic(text, tauschen);
  const geputzt = uebernimm(heuristic, "heuristic", requireSchema, onRepair);
  if (geputzt != null) return geputzt;

  /* Stufe 3: json5 (tolerant) — operiert auf der heuristisch geslicten Variante,
     weil json5 nur Syntax-Toleranz bringt, kein Truncation-Healing. */
  if (json5) {
    const cleanedAggressive = heuristic.cleaned || cleanHeuristic(text, tauschen);
    const tolerant = uebernimm(tryParseLenient(cleanedAggressive), "lenient", requireSchema, onRepair);
    if (tolerant != null) return tolerant;
  }

  /* Stufe 4 als letzte Bremse — falls oben "looksTruncated" einen False-Negative
     hatte und wir bis hierhin sind, probieren wir's nochmal. Ein Fehlschlag wird
     hier nicht gemeldet. */
  if (abgeschnitten) return null;
  return uebernimm(tryParseTruncated(cleanedPreserved), "truncation-recovery", requireSchema, (stufe) => {
    if (stufe === "truncation-recovery") onRepair(stufe);
  });
}

/** parseSafely(text, options?)
   - text: raw LLM output (kann Markdown, kaputtes JSON etc. enthalten)
   - options.onRepair(stage, error?): wird pro versuchter Stufe aufgerufen.
     Hilfreich für Telemetrie ("welche Stufe musste eingreifen?").
   - options.requireSchema (default true): erzwingt Profil-Schema (categories etc.).
     Wenn das Schema fehlt, gilt der Parse als gescheitert.

   Rückgabe:
   - bei Erfolg: das geparste Profil (mit applyBounds gesäubert)
   - bei Misserfolg: null
 * @param {unknown} text
 * @param {{ onRepair?: Reparaturmelder, requireSchema?: boolean }} [options]
 * @returns {KiAntwort|null}
*/
function parseSafely(text, options = {}) {
  const { onRepair = () => {}, requireSchema = true } = options;

  if (typeof text !== "string" || !text.trim()) {
    onRepair("none", new Error("empty input"));
    return null;
  }

  /* Stufe 1: direkt versuchen */
  const direkt = uebernimm(tryParseDirect(text), "direct", requireSchema, onRepair);
  if (direkt != null) return applyBounds(direkt);

  /* Zuerst mit dem Text, wie er ist: „Nein“ in einem Kartentext ist gueltig,
     und getauscht wuerde das Schlusszeichen vor Komma oder Doppelpunkt den Text
     mittendrin beenden — die ganze Antwort war dann verloren (P3-K02). Nur wenn
     das scheitert, stehen die Zeichen wohl als Begrenzer da: dann tauschen. */
  const repariert = repariere(text, false, requireSchema, onRepair) || repariere(text, true, requireSchema, onRepair);
  if (repariert) return applyBounds(repariert);

  onRepair("all-failed");
  return null;
}

module.exports = {
  parseSafely,
  applyBounds,
  /* Kanonische Laengengrenze eines Kartenwerts. Wird auch in mistral-ergebnis.js
     gebraucht (Anker-Voranstellung, BUG-2026-08-20-26) — dort NICHT wiederholen,
     sonst driften zwei Zahlen auseinander. */
  STRING_BOUND_CATEGORY,
  cleanHeuristic,
  /* Für gezielte Tests einzelner Stufen */
  _tryParseDirect: tryParseDirect,
  _tryParseHeuristic: tryParseHeuristic,
  _tryParseLenient: tryParseLenient,
  _tryParseTruncated: tryParseTruncated,
};
