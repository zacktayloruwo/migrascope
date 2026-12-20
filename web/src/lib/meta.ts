// Metadata files written by data-raw/10_export_web.R. The small ones load at
// startup so the selectors and title can render before any Parquet is
// decoded; the larger ones load when the page first needs them.

import type { DataStore } from '../query/loader'
import type { DrawData } from '../query/plotData'

/** One (theme, series, facet, geo_level) combination - R: build_series_summary(). */
export interface SummaryRow {
  theme: string
  series: string
  facet: string
  geo_level: string
  geo_depth: number
  has_breakdown_2: boolean
  has_breakdown_3: boolean
  has_month: boolean
  /** Monthly rows only at quarter ends (quarterly source): no Monthly view. */
  quarterly_only?: boolean
  /** First year with monthly rows, when earlier years are annual only (pre-2015 extracts). */
  month_min_year?: number | null
  /** Plotted draw by draw from draws.json (Express Entry rounds), not by period. */
  draws?: boolean | null
  /** "level": a score, not a count (drawn as lines, lowest value per period). */
  measure?: 'level' | null
  is_stock: boolean
  min_year: number
  max_year: number
}

/** Geographic unit picker choices - R: list_series_geo_units(); "All" first. */
export interface GeoUnitsEntry {
  theme: string
  series: string
  facet: string
  geo_level: string
  values: string[]
  labels: string[]
}

export interface SourceRecord {
  hash: string
  agency: string
  table_name: string
  format: string
  url: string
  dataset_url: string
  updated_at: string
  /** Citation wording: IRCC/IRB files on the Open Government Portal, a Statistics Canada table, a canada.ca page's data file, or the IRB's own statistics pages. */
  portal?: 'open_canada' | 'statcan' | 'canada_ca' | 'irb'
  /** One of IRCC's frozen pre-2015 ad hoc extracts (data-raw/09c): the caption says where it's joined. */
  historical?: boolean
  /** French names, where the source publishes them (Statistics Canada). */
  agency_fr?: string
  table_name_fr?: string
  dataset_url_fr?: string
  url_fr?: string
}

/** A source record with its French names swapped in, where it has them. */
export function localizeSource(s: SourceRecord, lang: 'en' | 'fr'): SourceRecord {
  if (lang === 'en') return s
  return { ...s, agency: s.agency_fr ?? s.agency, table_name: s.table_name_fr ?? s.table_name,
           dataset_url: s.dataset_url_fr ?? s.dataset_url, url: s.url_fr ?? s.url }
}

export interface StringsFile {
  strings: Record<string, { en: string; fr: string }>
  series_facet_fr: Record<string, string>
}

export interface DefaultView {
  theme: string
  series: string
  facet: string
  geo_level: string
  granularity: string
  years: [number, number]
  top_n: number
  display_as: string
  category_order: string[]
  period_order: string[]
  rows: { category: string | null; period: string; period_sort: number; value: number }[]
}

/** category_translations, unscoped rows only (the app never asks for a table-scoped one). */
export type Translations = Map<string, Map<string, string>>

/**
 * What the page needs before it can draw: a few small files. The rest
 * (geography lists, French category names, the About pages, the Express
 * Entry draws) load when something asks for them - see the loaders below.
 */
export interface Meta {
  summary: SummaryRow[]
  sources: SourceRecord[]
  strings: StringsFile
  dataThrough: string
  dataPulled: string | null
  /** Whether draws.json was exported (the Express Entry rounds draw by draw). */
  hasDraws: boolean
}

/** French category names (translations.parquet). The Parquet reader loads with it. */
export async function loadTranslations(store: DataStore): Promise<Translations> {
  const m = await store.manifest()
  const entry = m.files.find((f) => f.path === 'translations.parquet')
  const out: Translations = new Map()
  if (!entry) return out
  const [buf, { parquetRead }, { compressors }] = await Promise.all([
    fetch(new URL(`translations.parquet?v=${entry.hash}`, new URL(store.baseUrl, location.href))).then((r) => r.arrayBuffer()),
    import('hyparquet'), import('hyparquet-compressors')
  ])
  await parquetRead({
    file: buf,
    columns: ['en_text', 'context', 'table_id', 'fr_text'],
    compressors,
    rowFormat: 'object',
    onComplete: (rows) => {
      for (const r of rows as unknown as { en_text: string; context: string; table_id: string | null; fr_text: string | null }[]) {
        if (r.table_id != null || !r.fr_text) continue
        let ctx = out.get(r.context)
        if (!ctx) { ctx = new Map(); out.set(r.context, ctx) }
        if (!ctx.has(r.en_text)) ctx.set(r.en_text, r.fr_text)
      }
    }
  })
  return out
}

export async function loadMeta(store: DataStore): Promise<Meta> {
  const [summary, sources, strings, manifest] = await Promise.all([
    store.json<SummaryRow[]>('series_summary.json'),
    store.json<SourceRecord[]>('sources.json'),
    store.json<StringsFile>('strings.json'),
    store.manifest()
  ])
  return { summary, sources, strings, dataThrough: manifest.data_through, dataPulled: manifest.data_pulled ?? null,
           hasDraws: manifest.files.some((f) => f.path === 'draws.json') }
}

/** The geographic units at each level, for the place menus. */
export const loadGeoUnits = (store: DataStore) => store.json<GeoUnitsEntry[]>('geo_units.json')

/** Express Entry rounds, draw by draw. */
export const loadDrawData = (store: DataStore) => store.json<DrawData>('draws.json')

/** The About page's HTML in one language. */
export async function loadAbout(store: DataStore, lang: 'en' | 'fr'): Promise<string> {
  const path = `about_${lang}.html`
  const m = await store.manifest()
  const f = m.files.find((x) => x.path === path)
  const res = await fetch(new URL(f ? `${path}?v=${f.hash}` : path, new URL(store.baseUrl, location.href)))
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${res.url}`)
  return res.text()
}
