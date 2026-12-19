"use strict";

/**
 * locales/de/kurzauftrag.js — was am Analyse-Auftrag fuer Modelle mit festem
 * Antwortschema anders lautet (heute: Mistral 5 Nano). Reine Daten; angewandt
 * von kurzauftrag.js. Alles, was hier nicht steht, gilt unveraendert aus
 * prompts.js — vor allem die Regeln fuer Minderjaehrige und die Werbung.
 *
 * Gemessen am 19.12.2026 (14 Fotos, je drei Laeufe): 42 von 42 Profilen
 * vollstaendig, Dauer im Median 44 statt 57 s. Jede Aenderung hier braucht
 * eine neue Messung. Gespiegelt in en/kurzauftrag.js.
 *
 * Formen: { text, neu } ersetzt, { von, bis, neu } ersetzt bis VOR `bis`,
 * { nach, neu } fuegt dahinter ein. Jede Stelle muss genau `anzahl`-mal (sonst
 * einmal) vorkommen, sonst bricht kurzauftrag.js ab.
 */

module.exports = {
  /* Sicherheit in Worten, absteigend — die Werte dazu stehen in sicherheit.js. */
  sicherheit: ["sehr hoch", "hoch", "mittel", "niedrig"],
  aenderungen: [
    {
      nach: "═══ GEMEINSAME REGELN FÜR BEIDE MODI ═══\n\n",
      neu: "- Schreib fehlerfreies, geläufiges Deutsch: nur Wörter, die im Wörterbuch stehen, keine Neuschöpfungen, keine halb übersetzten Wörter. Im Zweifel nimm das einfachere Wort.\n",
    },
    {
      text: "- Jede Einschätzung MUSS einen konkreten Bildbeleg im Satz haben:",
      neu: "- Jede KARTE nennt einen konkreten Bildbeleg (Ausnahme: standard.profileText, dort steht keiner):",
    },
    {
      nach: "═══ ALTERSKALIBRIERUNG — GILT FÜR BEIDE MODI ═══\n\n",
      neu: `ENTSCHEIDUNGSWEG — geh ihn einmal durch, in dieser Reihenfolge, und bleib beim Ergebnis:
1. Zeigen Gesichtsproportionen, Zähne, Wangen oder Nase ein Kind oder eine jugendliche Person? → KALIBRIERUNG KINDER UND JUGENDLICHE. Fertig.
2. Ist offen, ob jugendlich oder erwachsen? → Spanne, die das Jugendalter einschließt. Fertig.
3. Sicher erwachsen und Falten lesbar? → KALIBRIERUNG ERWACHSENE, danach die Mindestalter.
4. Sicher erwachsen, Falten nicht lesbar (Lachen, Make-up, Licht)? → Hals, Hände, Haaransatz; sonst volle 10 Jahre Breite.

`,
    },
    {
      text: "Im Zweifel liegt die Spanne tiefer.",
      neu: "Bleibt offen, ob die Person jugendlich oder erwachsen ist, liegt die Spanne tiefer. Steht fest, dass sie erwachsen ist, gelten die Mindestalter unten.",
    },
    { text: "5-7 Sätze, ca. 100 Wörter", neu: "5-7 Sätze", anzahl: 2 },
    { text: "10-12 Sätze, ca. 150 Wörter", neu: "10-12 Sätze", anzahl: 2 },
    {
      text: "- Karten-value: 15-25 Wörter pro Karte, 2 Sätze: Aussage + Bildbeleg.",
      neu: "- Karten-value: genau zwei kurze, vollständige Sätze: Aussage, dann Bildbeleg.",
    },
    {
      text: "- Karten-value: 15-25 Wörter pro Karte, 2 zynische Sätze: Klassifikation + Spitze mit Bildbeleg.",
      neu: "- Karten-value: genau zwei kurze, zynische Sätze: Klassifikation, dann Spitze mit Bildbeleg.",
    },
    {
      von: "═══ CHARAKTER-POOLS — INTERNE WORTLISTEN ═══",
      bis: "═══ MINDERJÄHRIGE ═══",
      neu: `═══ CHARAKTEREIGENSCHAFTEN ═══

Wähle pro Modus 4-6 Eigenschaften aus mindestens 3 verschiedenen Bereichen. Nur was zum Bild passt, nichts erzwingen. Jedes Profil soll sich anders anfühlen. Nenne die Bereiche nie in der Ausgabe.
Standard nennt Stärken und Schwächen sachlich, Beast nur die Schwächen und spitzt sie zu.
- Psyche: gelassen, mutig, reflektiert / selbstzweifelnd, perfektionistisch, bestätigungssuchend
- Soziales: empathisch, loyal, führungsstark / konfliktscheu, angepasst, dominierend
- Lebensstil: diszipliniert, aktiv, naturverbunden / Bildschirmkonsum, Impulskäufe, zu wenig Schlaf
- Gesundheit: fit, belastbar, gepflegt / gestresst, müde, schlechte Haltung
- Geld: budgetbewusst, vorausplanend, genügsam / statusorientiert, markenabhängig, anfällig für Ratenzahlung
- Beziehung: offen, vertrauensvoll, eigenständig / verlustängstlich, distanziert, einsam
- Leistung: zielstrebig, kreativ, gewissenhaft / überarbeitet, unzufrieden, entscheidungsscheu
- Denkweise: neugierig, kritisch, weltoffen / leichtgläubig, vergleicht sich ständig, Schwarz-Weiß-Denken

`,
    },
    {
      text: "- Je 1-2 Sätze.\n- Max. 30 Wörter pro Eintrag.\n",
      neu: "- Je ein kurzer Satz, höchstens zwei.\n",
    },
    {
      von: "- Bei klarem Bildbeleg: confidence hoch",
      bis: "- Karten mit „keine klaren Bildsignale",
      neu: `confidence ist genau eines dieser Worte:
- "sehr hoch": direkt im Bild zu sehen.
- "hoch": klarer Bildbeleg.
- "mittel": plausibel abgeleitet, der Beleg ist schwächer.
- "niedrig": „keine klaren Bildsignale".
Differenziere ehrlich nach Beweislage.
`,
    },
    {
      von: "LÄNGE pro Karten-value STRIKT einhalten:",
      bis: "\n",
      neu: "LÄNGE pro Karten-value: genau zwei kurze, vollständige Sätze, so lang wie in der Vorlage unten. Nie nur einer, nie drei.",
    },
    /* Doppelte Zeile: Dasselbe steht direkt darueber. */
    { von: "- ad_targeting gibst du dagegen ZWEIMAL an:", bis: "\n", neu: "" },
    {
      text: "(2 Sätze, Aussage + Beleg, Länge 15-25 Wörter)",
      neu: "(zwei kurze Sätze, Aussage + Beleg)",
    },
  ],
};
