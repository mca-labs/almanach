/**
 * Rang historique d'une journée, pour la même date, à la station de référence.
 *
 * Raison d'être : le 24 décembre 2026, la synthèse a spontanément écrit « la
 * journée la plus lourde de longue mémoire ». C'était vrai — mais devinéy : le
 * modèle ne disposait que de 26 jours d'historique. Un superlatif juste par
 * chance reste un superlatif inventé, et la fois suivante il sera faux.
 *
 * La règle du prompt interdit donc tout superlatif, SAUF à partir des champs
 * calculés ici. Même remède que pour les durées de sécheresse : on ne durcit
 * pas la consigne, on fournit le fait.
 *
 * La vérification du 28 décembre 2026 illustre pourquoi ça compte : le 24 était
 * bien un double record (119,9 mm contre 34,9 en 2020 ; 8,5 °C contre 5,9 en
 * 2015), mais le 25 n'en était pas un — 2020 le dépasse sur les deux grandeurs.
 * Deviner aurait donné faux une fois sur deux.
 */

import { config } from '../config.js';

const ENDPOINT = 'https://api.weather.gc.ca/collections/climate-daily/items';

export interface RankInfo {
  /** 1 = record. */
  rank: number;
  /** Nombre d'années où la grandeur a effectivement été mesurée pour cette date. */
  of_years: number;
  /** Meilleure valeur des autres années, et son année. */
  previous_best: number | null;
  previous_year: number | null;
  value: number;
}

export interface DayRecords {
  precip: RankInfo | null;
  temp_max: RankInfo | null;
  source: string;
  /** Première et dernière année de la série consultée. */
  span: [number, number] | null;
}

interface Feature {
  properties?: {
    LOCAL_YEAR?: number;
    TOTAL_PRECIPITATION?: number | null;
    MAX_TEMPERATURE?: number | null;
  };
}

function rankOf(
  rows: Array<[number, number]>,
  year: number,
): RankInfo | null {
  const mine = rows.find(([y]) => y === year);
  if (!mine) return null;
  const sorted = [...rows].sort((a, b) => b[1] - a[1]);
  const rank = sorted.findIndex(([y]) => y === year) + 1;
  const others = sorted.filter(([y]) => y !== year);
  return {
    rank,
    of_years: rows.length,
    previous_best: others.length ? others[0]![1] : null,
    previous_year: others.length ? others[0]![0] : null,
    value: mine[1],
  };
}

/**
 * Rang de `date` parmi toutes les années publiées pour le même jour calendaire.
 * Retourne `null` si la série est trop courte pour qu'un rang veuille dire
 * quelque chose : annoncer un record sur cinq années serait un superlatif
 * déguisé en statistique.
 */
export async function fetchDayRecords(
  date: string,
  minYears = 10,
): Promise<DayRecords | null> {
  const [, month, day] = date.split('-');
  const year = Number(date.slice(0, 4));
  const url =
    `${ENDPOINT}?CLIMATE_IDENTIFIER=${encodeURIComponent(config.fallback.eccc_climate_id)}` +
    `&LOCAL_MONTH=${Number(month)}&LOCAL_DAY=${Number(day)}&limit=300&f=json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`ECCC records HTTP ${res.status}`);
  const body = (await res.json()) as { features?: Feature[] };

  const precipRows: Array<[number, number]> = [];
  const tempRows: Array<[number, number]> = [];
  const years: number[] = [];
  for (const f of body.features ?? []) {
    const p = f.properties ?? {};
    const y = p.LOCAL_YEAR;
    if (!y) continue;
    years.push(y);
    if (typeof p.TOTAL_PRECIPITATION === 'number') precipRows.push([y, p.TOTAL_PRECIPITATION]);
    if (typeof p.MAX_TEMPERATURE === 'number') tempRows.push([y, p.MAX_TEMPERATURE]);
  }
  if (years.length === 0) return null;

  const precip = precipRows.length >= minYears ? rankOf(precipRows, year) : null;
  const temp_max = tempRows.length >= minYears ? rankOf(tempRows, year) : null;
  if (!precip && !temp_max) return null;

  return {
    precip,
    temp_max,
    source: `eccc:${config.fallback.eccc_station_name}`,
    span: [Math.min(...years), Math.max(...years)],
  };
}
