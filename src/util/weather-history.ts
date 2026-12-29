/**
 * Sondes d'historique sur data/weather/. Partagé par l'orchestrateur quotidien
 * (src/daily.ts), le rafraîchissement ponctuel (scripts/refresh-weather.ts) et
 * la passe de rattrapage (scripts/backfill-precip.ts), pour que les trois
 * chemins d'écriture ne puissent pas diverger.
 *
 * Tout raisonne sur les PRÉCIPITATIONS (`precip_day_mm`), pas sur la pluie.
 * Le capteur du Val est haptique : il ne voit pas la neige, par conception. Un
 * « 0 mm de pluie » en décembre ne dit donc rien de la sécheresse — c'est une
 * limite d'instrument, pas une observation. La grandeur vraie toute l'année est
 * le total de précipitations, quitte à ce que sa forme reste indéterminée.
 */

import { readJson } from './json.js';

const DATA_DIR = 'data';

/** Seuil « mesurable » : sous 0,2 mm, c'est de la rosée ou du bruit de capteur. */
export const PRECIP_MEASURABLE_MM = 0.2;

interface DayPrecip {
  precip_day_mm?: number | null;
  precip_source?: string | null;
}

/**
 * Trois états, pas deux : il est tombé quelque chose, il n'est rien tombé, ou
 * **on ne sait pas**.
 *
 * Le troisième manquait, et c'est lui qui fabriquait les fausses sécheresses :
 * une valeur à `null` passait par `?? 0` et devenait une journée sèche. En
 * décembre 2026, le compteur a ainsi grimpé jusqu'à « 24 jours sans pluie » en
 * traversant 241 mm de précipitations réelles.
 */
export function precipStateOf(w: DayPrecip | null): 'wet' | 'dry' | 'unknown' {
  if (w === null) return 'unknown'; // fichier absent
  const mm = w.precip_day_mm;
  if (mm === null || mm === undefined) return 'unknown'; // journée sans relevé fiable
  return mm > PRECIP_MEASURABLE_MM ? 'wet' : 'dry';
}

/**
 * Jours écoulés depuis les dernières précipitations mesurables, jour courant
 * inclus (0 = il est tombé quelque chose aujourd'hui, 1 = hier).
 *
 * Retourne `null` dès que la réponse est inconnaissable. Le prompt de synthèse
 * sait déjà se taire sur un champ `null` : il suffit que le champ dise la
 * vérité pour que la prose cesse de mentir.
 */
export async function daysSincePrecip(
  date: string,
  currentDayMm: number | null,
  maxDaysBack = 365,
): Promise<number | null> {
  const today = precipStateOf({ precip_day_mm: currentDayMm });
  if (today === 'wet') return 0;
  if (today === 'unknown') return null;
  const base = new Date(`${date}T12:00:00Z`);
  for (let d = 1; d <= maxDaysBack; d++) {
    const probe = new Date(base.getTime() - d * 86400000);
    const ds = probe.toISOString().slice(0, 10);
    const w = await readJson<DayPrecip>(`${DATA_DIR}/weather/${ds}.json`);
    const state = precipStateOf(w);
    if (state === 'wet') return d;
    if (state === 'unknown') return null; // on ne conclut pas par-dessus un trou
  }
  return null;
}

/**
 * Total sur 7 jours (jour courant + 6 précédents).
 *
 * Retourne `null` si un seul jour de la fenêtre est inconnu : un total amputé
 * d'une journée n'est pas un total, c'est un plancher présenté comme un bilan.
 */
export async function precipWeekTotal(
  date: string,
  currentDayMm: number | null,
): Promise<number | null> {
  if (precipStateOf({ precip_day_mm: currentDayMm }) === 'unknown') return null;
  let total = currentDayMm ?? 0;
  const base = new Date(`${date}T12:00:00Z`);
  for (let d = 1; d <= 6; d++) {
    const probe = new Date(base.getTime() - d * 86400000);
    const ds = probe.toISOString().slice(0, 10);
    const w = await readJson<DayPrecip>(`${DATA_DIR}/weather/${ds}.json`);
    if (precipStateOf(w) === 'unknown') return null;
    total += w?.precip_day_mm ?? 0;
  }
  return total;
}
