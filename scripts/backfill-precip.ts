/**
 * Passe de rattrapage des précipitations.
 *
 * Environnement Canada publie ses totaux quotidiens avec environ 24 h de
 * décalage, alors que le cron rédige l'édition à 00 h 05 pour la veille. Au
 * moment où le billet s'écrit, le repli n'existe donc pas encore : la journée
 * reste à `precip_day_mm: null` — inconnu, jamais « sec » — et la prose se tait
 * sur la question, ce qu'elle sait faire depuis que le champ dit la vérité.
 *
 * Ce script repasse ensuite sur les derniers jours, récupère ce qu'ECCC a
 * publis depuis, écrit la valeur avec sa source, et recalcule les compteurs —
 * y compris pour les jours SUIVANTS, puisqu'un jour corrigé change le décompte
 * de tous ceux d'après.
 *
 * Il ne touche jamais aux billets : un texte publié qui n'affirmait rien de
 * faux n'a pas à être réécrit. Seule la carte météo se corrige.
 *
 * Usage : node --import tsx scripts/backfill-precip.ts [--days N] [--from YYYY-MM-DD]
 */

import { config } from '../src/config.js';
import { fetchEcccPrecip } from '../src/sources/eccc.js';
import { fetchDayRecords } from '../src/sources/eccc-records.js';
import { resolvePrecip } from '../src/util/precip.js';
import { daysSincePrecip, precipWeekTotal } from '../src/util/weather-history.js';
import { readJson, writeJson } from '../src/util/json.js';
import type { WeatherDaily } from '../src/sources/tempest.js';

const DATA_DIR = 'data';

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? null);
}

function localToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: config.location.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function shift(date: string, days: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

async function main(): Promise<void> {
  const days = Number(arg('days') ?? config.fallback.backfill_days);
  const end = arg('from') ?? shift(localToday(), -1);
  const start = shift(end, -(days - 1));

  console.log(`Rattrapage précipitations : ${start} → ${end}`);
  const eccc = await fetchEcccPrecip(start, end);
  console.log(`  ECCC : ${eccc.size} jour(s) publié(s) à ${config.fallback.eccc_station_name}`);

  // 1) Réarbitrer la source pour chaque jour de la fenêtre.
  const touched: string[] = [];
  for (let d = start; d <= end; d = shift(d, 1)) {
    const w = await readJson<WeatherDaily>(`${DATA_DIR}/weather/${d}.json`);
    if (!w) continue;
    const avant = { mm: w.precip_day_mm ?? null, src: w.precip_source ?? null };
    await resolvePrecip(d, w, eccc);
    if (avant.mm !== (w.precip_day_mm ?? null) || avant.src !== (w.precip_source ?? null)) {
      touched.push(d);
      console.log(
        `  ${d} : ${avant.mm ?? 'inconnu'} (${avant.src ?? '—'}) → ` +
          `${w.precip_day_mm ?? 'inconnu'} mm (${w.precip_source ?? '—'})`,
      );
    }
    // Rang historique : seule base autorisée pour un superlatif dans la prose.
    // Un appel par jour, mais seulement si le rang manque encore.
    if (w.records === undefined) {
      try {
        w.records = await fetchDayRecords(d);
      } catch (err) {
        console.warn(`    ${d} : rangs indisponibles — ${(err as Error).message}`);
      }
    }
    await writeJson(`${DATA_DIR}/weather/${d}.json`, w);
  }

  // 2) Recalculer les dérivés depuis le premier jour touché jusqu'à aujourd'hui :
  //    un jour corrigé invalide le compteur de tous les jours suivants.
  const from = touched.length ? touched[0]! : start;
  const last = shift(localToday(), -1);
  let recalc = 0;
  for (let d = from; d <= last; d = shift(d, 1)) {
    const w = await readJson<WeatherDaily>(`${DATA_DIR}/weather/${d}.json`);
    if (!w) continue;
    const avant = w.precip_days_since ?? null;
    w.precip_week_total_mm = await precipWeekTotal(d, w.precip_day_mm ?? null);
    w.precip_days_since = await daysSincePrecip(d, w.precip_day_mm ?? null);
    await writeJson(`${DATA_DIR}/weather/${d}.json`, w);
    if (avant !== (w.precip_days_since ?? null)) recalc++;
  }

  console.log(`✓ ${touched.length} jour(s) ré-arbitré(s), ${recalc} compteur(s) recalculé(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
