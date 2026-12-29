/**
 * Arbitrage de la mesure de précipitations : d'où vient le chiffre du jour.
 *
 * Trois sources, par ordre de priorité :
 *   1. une correction manuelle (`data/weather-overrides.json`) — le dernier mot
 *      revient à l'observateur, qui était sur place ;
 *   2. Environnement Canada, quand la station du Val a été muette plus de
 *      `silent_hours_threshold` heures dans la journée ;
 *   3. la station elle-même, sinon.
 *
 * Pourquoi un arbitrage plutôt qu'une mesure : le capteur du Tempest est
 * haptique. Il compte des impacts de gouttes — donc il ne voit pas la neige,
 * par conception — et il ne voit rien du tout quand la batterie lâche. En
 * décembre 2026, la station n'a vécu que de 9 h à 20 h environ et a manqué
 * 241 mm en onze jours, dont les 119,9 mm du 24 pendant qu'elle était éteinte
 * toute la journée. Le pipeline lisait ces absences comme des zéros et
 * publiait « 24 jours sans pluie » au travers d'un épisode record.
 *
 * Règle absolue : un chiffre emprunté ne se présente jamais comme local.
 * `precip_source` est toujours renseigné, et le site l'affiche.
 */

import { config } from '../config.js';
import { fetchEcccPrecip, needsFallback, silentHours, type EcccDaily } from '../sources/eccc.js';
import { readJson } from './json.js';

const OVERRIDES_PATH = 'data/weather-overrides.json';

export interface PrecipOverride {
  precip_day_mm: number;
  source: string;
  reason?: string;
  applied_at?: string;
}

interface OverridesFile {
  days?: Record<string, PrecipOverride>;
}

let overridesCache: Record<string, PrecipOverride> | null = null;

async function overrides(): Promise<Record<string, PrecipOverride>> {
  if (overridesCache) return overridesCache;
  const f = await readJson<OverridesFile>(OVERRIDES_PATH);
  overridesCache = f?.days ?? {};
  return overridesCache;
}

/** Forme minimale d'un relevé, pour ne pas dépendre du type complet. */
export interface PrecipTarget {
  rain_day_final_mm?: number | null;
  hourly_temps_c?: (number | null)[];
  precip_day_mm?: number | null;
  precip_source?: string | null;
  precip_note?: string | null;
  snow_on_ground_cm?: number | null;
  snow_source?: string | null;
  station_silent_hours?: number | null;
}

/**
 * Renseigne `precip_*` et `snow_*` sur un relevé, en place.
 *
 * `eccc` est la table déjà récupérée pour la période (un seul appel réseau pour
 * plusieurs jours). Quand elle ne contient pas la date — ECCC publie avec
 * environ 24 h de décalage — et que la station était muette, on laisse
 * `precip_day_mm` à `null` : inconnu, pas sec. La passe de rattrapage repassera.
 */
export async function resolvePrecip(
  date: string,
  w: PrecipTarget,
  eccc: Map<string, EcccDaily>,
): Promise<void> {
  const silent = silentHours(w.hourly_temps_c);
  w.station_silent_hours = silent;

  // La neige au sol ne vient jamais de la station : elle ne la mesure pas.
  const ec = eccc.get(date);
  if (ec && ec.snow_on_ground_cm !== null) {
    w.snow_on_ground_cm = ec.snow_on_ground_cm;
    w.snow_source = `eccc:${ec.station_name}`;
  }

  const manual = (await overrides())[date];
  if (manual) {
    w.precip_day_mm = manual.precip_day_mm;
    w.precip_source = manual.source;
    w.precip_note = manual.reason ?? null;
    return;
  }

  if (needsFallback(w.hourly_temps_c)) {
    if (ec && ec.precip_mm !== null) {
      w.precip_day_mm = ec.precip_mm;
      w.precip_source = `eccc:${ec.station_name}`;
      w.precip_note =
        `Station du Val muette ${silent} h ce jour-là ; mesure relevée à ` +
        `${config.fallback.eccc_station_distance_km} km.`;
    } else {
      // Station muette ET repli pas encore publié : on ne sait pas.
      w.precip_day_mm = null;
      w.precip_source = null;
      w.precip_note = `Station muette ${silent} h ; relevé de repli pas encore publié.`;
    }
    return;
  }

  w.precip_day_mm = w.rain_day_final_mm ?? null;
  w.precip_source = 'station';
  w.precip_note = null;
}
