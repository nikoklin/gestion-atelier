/**
 * Sauvegarde locale sur un disque externe (lancée chaque soir par launchd sur le Mac
 * de l'atelier, et quand un disque est branché). Lecture seule sur la base.
 *
 *   npx tsx scripts/local-backup.ts "/Volumes/LaCie/Sauvegardes atelier"
 *
 * Écrit backup_AAAA-MM-JJ.xlsx (à lire : pointages, forfaits, résidents…) et
 * backup_AAAA-MM-JJ.json (complet, restaurable avec scripts/restore-backup.ts).
 * Disque absent : ne fait rien (nouvel essai au prochain lancement).
 * Sauvegarde du jour déjà faite : ne fait rien.
 */
import "dotenv/config";
import { existsSync, mkdirSync, writeFileSync, renameSync } from "fs";
import { join } from "path";
import { generateExcelExport } from "../server/exportService";
import { generateJsonBackup } from "../server/jsonBackup";
import { getParisDateString } from "../server/_core/timezone";

const target = process.argv[2];
const stamp = () => new Date().toLocaleString("fr-FR", { timeZone: "Europe/Paris" });

if (!target) {
  console.error("Indiquer le dossier de sauvegarde, par ex. \"/Volumes/LaCie/Sauvegardes atelier\".");
  process.exit(1);
}

// Le disque doit être branché : on vérifie le volume (/Volumes/<nom>), pour ne
// jamais créer par erreur un faux dossier /Volumes/<nom> sur le disque du Mac.
const volume = target.match(/^\/Volumes\/[^/]+/)?.[0];
if (volume && !existsSync(volume)) {
  console.log(`[${stamp()}] Disque ${volume} non branché : sauvegarde reportée.`);
  process.exit(0);
}

const day = getParisDateString(new Date());
const xlsxPath = join(target, `backup_${day}.xlsx`);
const jsonPath = join(target, `backup_${day}.json`);
if (existsSync(xlsxPath) && existsSync(jsonPath)) {
  console.log(`[${stamp()}] Sauvegarde du ${day} déjà présente : rien à faire.`);
  process.exit(0);
}

try {
  mkdirSync(target, { recursive: true });
  // Écriture dans un fichier temporaire puis renommage : jamais de fichier à moitié écrit.
  const write = (path: string, data: Buffer | string) => {
    writeFileSync(`${path}.partiel`, data);
    renameSync(`${path}.partiel`, path);
  };
  write(xlsxPath, await generateExcelExport());
  const json = await generateJsonBackup();
  write(jsonPath, JSON.stringify(json));
  console.log(`[${stamp()}] Sauvegarde du ${day} écrite dans ${target} (${json.tables.attendances.length} pointages, ${json.tables.residents.length} résidents).`);
  process.exit(0);
} catch (error) {
  console.error(`[${stamp()}] Échec de la sauvegarde locale :`, error);
  process.exit(1);
}
