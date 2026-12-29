/**
 * Environnement Canada — précipitations quotidiennes, source de repli.
 *
 * Pourquoi un repli existe : le capteur du Tempest est haptique. Il compte des
 * impacts de gouttes, donc il ne voit pas la neige — par conception, même en
 * parfait état — et il ne voit rien du tout quand la batterie lâche. En
 * décembre 2026, la station du Val n'a vécu que de 9 h à 20 h environ et a
 * manqué 241 mm de précipitations en onze jours, dont 119,9 mm le 24 pendant
 * qu'elle était éteinte toute la journée.
 *
 * ECCC publie un TOTAL de précipitations, toutes formes confondues. C'est la
 * seule grandeur vraie en hiver, et c'est pour ça que l'almanach parle
 * désormais de « précipitations » plutôt que de « pluie » : la station de
 * Charlevoix (MRC) laisse ses champs pluie et neige vides, la forme n'est donc
 * pas déterminable automatiquement. Mieux vaut une grandeur exacte et moins
 * précise qu'une grandeur précise et fausse.
 *
 * API ouverte (OGC API Features), sans clé ni quota déclaré.
 * Décalage de publication : environ 24 h — d'où la passe de rattrapage.
 */

import { config } from '../config.js';

const ENDPOINT = 'https://api.weather.gc.ca/collections/climate-daily/items';

export interface EcccDaily {
  date: string;
  /** Précipitations totales du jour, toutes formes (mm d'équivalent en eau). */
  precip_mm: number | null;
  /**
   * Neige au sol, en centimètres. La station du Val ne mesure pas la neige du
   * tout. On retient l'enneigement (un état, qui varie doucement d'un lieu à
   * l'autre) plutôt que la neige tombée : cette dernière n'est publiée qu'au
   * Mont Ste-Anne, à 43 km et plusieurs centaines de mètres plus haut, donc
   * systématiquement plus neigeuse que le Val. Emprunter ses centimètres
   * reviendrait à présenter une mesure d'ailleurs comme locale.
   */
  snow_on_ground_cm: number | null;
  station_name: string;
  temp_min_c: number | null;
  temp_max_c: number | null;
}

interface Feature {
  properties?: {
    STATION_NAME?: string;
    LOCAL_DATE?: string;
    TOTAL_PRECIPITATION?: number | null;
    SNOW_ON_GROUND?: number | null;
    MIN_TEMPERATURE?: number | null;
    MAX_TEMPERATURE?: number | null;
  };
}

/**
 * Précipitations pour `from`..`to` à la station configurée.
 * Renvoie une entrée par jour effectivement publié : un jour absent de la
 * réponse, ou publié avec une valeur nulle, n'apparaît pas — on ne comble pas
 * un trou d'ECCC par un zéro, ce serait refaire l'erreur qu'on corrige.
 */
export async function fetchEcccPrecip(from: string, to: string): Promise<Map<string, EcccDaily>> {
  const want = config.fallback.eccc_station_name;
  // Filtrage par identifiant de station, jamais par zone : une boîte
  // géographique ramène toutes les stations de la région, et la limite de
  // l'API tronque alors la série sans le dire — 14 jours reçus sur 26 publiés,
  // lors du premier essai.
  const url =
    `${ENDPOINT}?datetime=${from}/${to}` +
    `&CLIMATE_IDENTIFIER=${encodeURIComponent(config.fallback.eccc_climate_id)}` +
    `&limit=400&f=json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`ECCC HTTP ${res.status}`);
  const body = (await res.json()) as { features?: Feature[]; numberMatched?: number };
  const got = body.features?.length ?? 0;
  if (typeof body.numberMatched === 'number' && body.numberMatched > got) {
    console.warn(`ECCC: ${body.numberMatched} jours disponibles mais ${got} reçus — série tronquée.`);
  }
  const out = new Map<string, EcccDaily>();
  for (const f of body.features ?? []) {
    const p = f.properties ?? {};
    if (p.STATION_NAME !== want) continue;
    const date = (p.LOCAL_DATE ?? '').slice(0, 10);
    const mm = p.TOTAL_PRECIPITATION;
    const sog = p.SNOW_ON_GROUND;
    // Une journée sans total de précipitations peut quand même porter un
    // enneigement : on la garde pour ça, avec precip_mm à null.
    if (!date || ((mm === null || mm === undefined) && (sog === null || sog === undefined))) continue;
    out.set(date, {
      date,
      precip_mm: mm ?? null,
      snow_on_ground_cm: sog ?? null,
      station_name: want,
      temp_min_c: p.MIN_TEMPERATURE ?? null,
      temp_max_c: p.MAX_TEMPERATURE ?? null,
    });
  }
  return out;
}

/**
 * Nombre d'heures sans aucune mesure dans la journée, d'après le tableau
 * horaire des températures (24 cases, une par heure locale).
 *
 * C'est le bon indicateur plutôt que `obs_count` : les pannes du Val sont des
 * heures entières contiguës — la station meurt la nuit et revient avec le
 * soleil — pas des minutes éparpillées. Un `obs_count` à 52 % peut aussi bien
 * décrire une station qui transmet moins souvent toute la journée qu'une
 * station éteinte douze heures ; le profil horaire, lui, tranche.
 */
export function silentHours(hourlyTemps: (number | null)[] | null | undefined): number {
  if (!hourlyTemps || hourlyTemps.length === 0) return 24;
  return hourlyTemps.filter((t) => t === null || t === undefined).length;
}

/** La station a-t-elle été muette assez longtemps pour qu'on ne lui fasse plus confiance ? */
export function needsFallback(hourlyTemps: (number | null)[] | null | undefined): boolean {
  return silentHours(hourlyTemps) > config.fallback.silent_hours_threshold;
}
