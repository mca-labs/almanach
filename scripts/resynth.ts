/**
 * Régénère le BILLET d'une ou plusieurs éditions à partir des données déjà sur
 * disque, sans toucher à `data/weather/`, `data/birds/` ni `data/sky/`.
 *
 * Pourquoi ne pas simplement relancer `daily --force` : l'orchestrateur
 * ré-interroge Tempest et BirdWeather. Pour une date vieille de plusieurs
 * semaines, ces API peuvent renvoyer moins — ou rien — et l'on écraserait des
 * relevés qu'on vient justement de réparer. Ici on ne régénère que le texte.
 *
 * Usage :
 *   node --import tsx scripts/resynth.ts --dates 2026-12-14,2026-12-24
 *   node --import tsx scripts/resynth.ts --from 2026-12-06 --to 2026-12-27
 *
 * Les dates sont traitées dans l'ordre chronologique, pour que la rotation des
 * citations (qui regarde les 7 jours précédents) reste cohérente.
 */

import { readdir } from 'node:fs/promises';
import { synthesize, type Quote } from '../src/synthesize.js';
import { readJson, writeJson } from '../src/util/json.js';
import { localDate } from '../src/util/date.js';
import type { WeatherDaily } from '../src/sources/tempest.js';
import type { BirdsDaily } from '../src/sources/birdweather.js';
import type { SkyDaily } from '../src/almanac.js';

const DATA_DIR = 'data';

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? null);
}

function shift(date: string, days: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

async function recentQuoteIds(beforeDate: string, days: number): Promise<Set<string>> {
  const ids = new Set<string>();
  const files = await readdir(`${DATA_DIR}/editions`).catch(() => [] as string[]);
  const dates = files
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''))
    .filter((d) => d < beforeDate)
    .sort()
    .slice(-days);
  for (const d of dates) {
    const e = await readJson<{ fragment_quote_id?: string | null }>(
      `${DATA_DIR}/editions/${d}.json`,
    );
    if (e?.fragment_quote_id) ids.add(e.fragment_quote_id);
  }
  return ids;
}

async function resynth(date: string): Promise<void> {
  const weather = await readJson<WeatherDaily>(`${DATA_DIR}/weather/${date}.json`);
  const birds = await readJson<BirdsDaily>(`${DATA_DIR}/birds/${date}.json`);
  const skyDate = localDate(new Date(`${date}T12:00:00Z`), 1);
  const sky = await readJson<SkyDaily>(`${DATA_DIR}/sky/${skyDate}.json`);
  if (!birds || !sky) {
    console.warn(`  ${date} : données incomplètes (birds ou sky manquant) — ignoré.`);
    return;
  }

  const quotes =
    (await readJson<{ citations: Quote[] }>(`${DATA_DIR}/quotes.json`)) ?? { citations: [] };
  const recent = await recentQuoteIds(date, 7);
  const eligible = quotes.citations.filter((q) => !recent.has(q.id));
  const finalQuotes = eligible.length >= 3 ? eligible : quotes.citations;

  const ancien = await readJson<{ summary?: string }>(`${DATA_DIR}/editions/${date}.json`);
  const billet = await synthesize({
    date,
    sky_date: skyDate,
    weather,
    birds,
    sky,
    quotes_available: finalQuotes,
  });
  await writeJson(`${DATA_DIR}/editions/${date}.json`, {
    entry_date: date,
    generated_at: new Date().toISOString(),
    // Trace de la régénération : le billet d'origine reposait sur des relevés
    // faux (station muette lue comme sécheresse). On garde la mémoire du fait,
    // pas le texte.
    resynthesized_from: ancien?.summary ?? null,
    resynthesized_at: new Date().toISOString(),
    resynthesis_reason:
      'Relevés de précipitations corrigés : la station était muette, ses zéros ont été lus comme une sécheresse.',
    ...billet,
  });
  console.log(
    `  ${date} : ${weather?.precip_day_mm ?? 'inconnu'} mm / ${weather?.precip_days_since ?? '?'} j — « ${billet.summary.slice(0, 72)}… »`,
  );
}

async function main(): Promise<void> {
  const list = arg('dates');
  let dates: string[];
  if (list) {
    dates = list.split(',').map((s) => s.trim()).filter(Boolean);
  } else {
    const from = arg('from');
    const to = arg('to');
    if (!from || !to) {
      console.error('Usage: resynth.ts --dates a,b,c   |   --from YYYY-MM-DD --to YYYY-MM-DD');
      process.exit(1);
    }
    dates = [];
    for (let d = from; d <= to; d = shift(d, 1)) dates.push(d);
  }
  dates.sort();
  console.log(`Régénération de ${dates.length} billet(s) — données inchangées, texte seul.`);
  for (const d of dates) await resynth(d);
  console.log('✓ terminé.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
