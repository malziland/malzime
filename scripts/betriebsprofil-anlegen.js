/**
 * Legt den Einstellungssatz in der ECHTEN Datenbank an.
 *
 * DAS IST DER ERSTE SCHRITT DER AUSLIEFERUNG von v4.4. Reihenfolge:
 *
 *   1. dieses Skript          Satz anlegen und nachmessen
 *   2. sh scripts/deploy.sh   erst danach ausliefern
 *
 * Umgekehrt entstünde ein Zeitraum, in dem die neue Fassung läuft, aber kein
 * Satz da ist — dann läuft keine Analyse. Der Satz kann gefahrlos vorher
 * liegen: Die alte Fassung liest ihn nicht.
 *
 * SICHERUNGEN, weil dieses Skript in die Produktionsdatenbank schreibt:
 *   · Es weigert sich, wenn FIRESTORE_EMULATOR_HOST gesetzt ist (dann wäre
 *     der Emulant gemeint, nicht die echte Datenbank).
 *   · Es zeigt zuerst, WAS es schreiben würde, und verlangt eine ausdrückliche
 *     Bestätigung über --ausfuehren.
 *   · Es überschreibt einen vorhandenen Satz NICHT ohne --ueberschreiben.
 *   · Es misst danach nach, statt Erfolg zu behaupten.
 *
 * Aufruf:
 *   node scripts/betriebsprofil-anlegen.js                 nur anzeigen
 *   node scripts/betriebsprofil-anlegen.js --ausfuehren    wirklich schreiben
 *   … --projekt <projekt-id>                               anderes Projekt als "malzime"
 */
const pfad = require("path");
const wurzel = pfad.resolve(__dirname, "..");
const { createRequire } = require("module");
const req = createRequire(pfad.join(wurzel, "functions", "package.json"));

if (process.env.FIRESTORE_EMULATOR_HOST) {
  console.error("ABBRUCH: FIRESTORE_EMULATOR_HOST ist gesetzt.");
  console.error("         Dieses Skript ist fuer die ECHTE Datenbank gedacht.");
  console.error("         Fuer den Emulator: scripts/lasttest-satz-anlegen.js");
  process.exit(1);
}

const { initializeApp, applicationDefault } = req("firebase-admin/app");
const { getFirestore } = req("firebase-admin/firestore");
const { FIRESTORE_DATABASE_ID, ERLAUBTE_MODELLE } = require(pfad.join(wurzel, "functions", "src", "config.js"));
const { PFLICHTFELDER, _pruefe, _FELDER } = require(pfad.join(wurzel, "functions", "src", "betriebsprofil.js"));

/* Die Betriebswerte liegen als reines Datenmodul in functions/src/produktiv-satz.js.
   Sie standen frueher hier — und weil dieses Skript ausfuehrbar ist, konnte kein
   Test sie lesen. Die Doku behauptete deshalb monatelang Werte (7 und 65), die in
   der Produktion nicht liefen (4 und 40), ohne dass etwas rot wurde. */
const { PROFILE, T1_NORMAL, AKTIV } = require(pfad.join(wurzel, "functions", "src", "produktiv-satz.js"));

const ausfuehren = process.argv.includes("--ausfuehren");
const ueberschreiben = process.argv.includes("--ueberschreiben");

/* Projekt: ohne Angabe "malzime". Wer das Projekt selbst betreibt, nennt seines
   ausdruecklich (--projekt mein-projekt). Bewusst kein Griff in die Umgebung:
   Ein zufaellig gesetztes GCLOUD_PROJECT soll den Schreibweg nicht umlenken. */
const projektStelle = process.argv.indexOf("--projekt");
const PROJEKT = projektStelle === -1 ? "malzime" : process.argv[projektStelle + 1];
if (!PROJEKT || PROJEKT.startsWith("--")) {
  console.error("FEHLER: --projekt braucht eine Projekt-ID, etwa --projekt mein-projekt");
  process.exit(2);
}

/* PRUEFUNG VOR DEM SCHREIBEN — mit derselben Funktion, die auch im Betrieb
   entscheidet. Ein Satz, den das System ablehnen wuerde, darf gar nicht erst
   in die Datenbank. */
let fehlerhaft = 0;
/* Gegen JEDES erlaubte Modell (seit 19.11.2026): Das Modell wird im Betrieb
   umgeschaltet (scripts/modell-umschalten.js), ohne dass dieser Satz neu
   geschrieben wird — er muss also zu jedem passen. */
for (const [name, werte] of Object.entries(PROFILE)) {
  const felder = Object.keys(werte).length;
  for (const modell of ERLAUBTE_MODELLE) {
    const grund = _pruefe(werte, modell);
    if (grund) {
      console.error(`  ABGELEHNT  ${name} mit ${modell}: ${grund}`);
      fehlerhaft += 1;
    }
  }
  if (fehlerhaft === 0)
    console.log(`  geprueft   ${name}  (${felder} Felder, vollstaendig, ${ERLAUBTE_MODELLE.join(" + ")})`);
}
if (fehlerhaft > 0) {
  console.error(`\nABBRUCH: ${fehlerhaft} Satz/Saetze wuerden im Betrieb abgelehnt.`);
  process.exit(1);
}
if (Object.keys(T1_NORMAL).length !== PFLICHTFELDER.length) {
  console.error(
    `\nABBRUCH: t1-normal hat ${Object.keys(T1_NORMAL).length} Felder, ` +
      `erwartet werden ${PFLICHTFELDER.length}. Ein neues Pflichtfeld fehlt hier.`
  );
  process.exit(1);
}

console.log(`\nDatenbank:  ${FIRESTORE_DATABASE_ID}`);
console.log(`Projekt:    ${PROJEKT}`);
console.log(`Dokument:   config/betriebsprofil`);
console.log(`Aktiv:      ${AKTIV}`);
console.log(`Profile:    ${Object.keys(PROFILE).join(", ")}`);
console.log(`\nVier Obergrenzen sind Datenschutzzusagen und nicht ueberschreitbar:`);
for (const feld of ["jobAufbewahrungMs", "zustellfensterMs", "adressfensterMs", "stundenfensterMinuten"]) {
  console.log(
    `  ${feld.padEnd(24)} eingestellt ${String(T1_NORMAL[feld]).padStart(8)}  ` + `Grenze ${_FELDER[feld].max}`
  );
}

if (!ausfuehren) {
  console.log(`\nNur angezeigt. Zum wirklichen Schreiben:`);
  console.log(
    `  node scripts/betriebsprofil-anlegen.js${projektStelle === -1 ? "" : ` --projekt ${PROJEKT}`} --ausfuehren`
  );
  process.exit(0);
}

initializeApp({ credential: applicationDefault(), projectId: PROJEKT });
const db = getFirestore(FIRESTORE_DATABASE_ID);
const ref = db.doc("config/betriebsprofil");

(async () => {
  const vorher = await ref.get();
  if (vorher.exists && !ueberschreiben) {
    console.error(`\nABBRUCH: Es liegt bereits ein Satz. Aktiv: "${vorher.data().aktiv}".`);
    console.error(`         Zum Ersetzen: --ausfuehren --ueberschreiben`);
    process.exit(1);
  }

  /* Das Feld modell bleibt, wie es ist: Es ist ein Betriebsschalter
     (scripts/modell-umschalten.js), kein Teil des Satzes aus dem Repo. Ohne
     das wuerde ein Nachziehen des Satzes ein umgeschaltetes Modell still auf
     die Code-Vorgabe zuruecksetzen. */
  const modellVorher = vorher.exists ? vorher.data().modell : undefined;
  const freigabeVorher = vorher.exists ? vorher.data().modellFreigabe : undefined;
  await ref.set({
    aktiv: AKTIV,
    profile: PROFILE,
    ...(modellVorher === undefined ? {} : { modell: modellVorher }),
    ...(freigabeVorher === undefined ? {} : { modellFreigabe: freigabeVorher }),
  });

  /* NACHMESSEN, nicht behaupten: zurueckgelesen und erneut geprueft. */
  const zurueck = await ref.get();
  const daten = zurueck.data();
  const aktiv = daten.profile[daten.aktiv];
  const grund = _pruefe(aktiv, daten.modell === undefined ? undefined : daten.modell);

  console.log(`\nGESCHRIEBEN und nachgemessen:`);
  console.log(`  Dokument existiert:  ${zurueck.exists}`);
  console.log(`  aktiv:               ${daten.aktiv}`);
  console.log(`  modell:              ${daten.modell === undefined ? "(fehlt, Code-Vorgabe)" : daten.modell}`);
  console.log(`  Felder im Satz:      ${Object.keys(aktiv).length} von ${PFLICHTFELDER.length}`);
  console.log(`  Pruefung:            ${grund || "bestanden"}`);
  if (grund || Object.keys(aktiv).length !== PFLICHTFELDER.length) {
    console.error(`\nWARNUNG: Der zurueckgelesene Satz stimmt nicht. NICHT deployen.`);
    process.exit(1);
  }
  console.log(`\nBereit fuer den Deploy.`);
  process.exit(0);
})().catch((f) => {
  console.error(`\nFEHLER: ${f.message}`);
  process.exit(1);
});
