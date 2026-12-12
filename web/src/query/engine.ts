// Everything that reads series_facts rows: fetching partition files,
// decoding the (series, facet) blocks a view needs, and building the chart
// data, partial periods, drill-down choices and citations from them. Runs in
// a Web Worker (data.worker.ts) so the page never pauses on a large
// breakdown, or in-process where there is no worker (tests, old browsers).
// Only small results go back to the page: the rows themselves stay here.

import { parquetMetadata, type FileMetaData } from 'hyparquet'
import { concatColumns, decodeSeriesFacts, type SeriesFactsColumns } from './columns'
import { drillableValues } from './drill'
import { partialPeriods, type PartialPeriod } from './partial'
import { buildPlotData, sourceTableIds, viewRows, type PlotData, type ViewParams } from './plotData'

/** One (series, facet) block: rows [start, end) of a partition file. */
export interface BlockRef {
  key: string
  url: string
  start: number
  end: number
}

export interface ListsRequest {
  blocks: BlockRef[]
  series: string
  facet: string
  /** Breakdown_1 values that split further, if the facet has a second level. */
  level1: boolean
  /** With drill1 set, its breakdown_2 values that split further. */
  drill1: string | null
}
export interface ListsResult { drill1Values: string[]; drill2Values: string[] }

export interface ViewRequest {
  blocks: BlockRef[]
  params: ViewParams
  dataThrough: string
}
export interface ViewResult {
  plotData: PlotData
  partial: PartialPeriod[]
  /** Source tables behind the plotted rows (and the Total behind a Suppressed Residual). */
  viewSources: string[]
}

/** Decoded rows kept in memory, in all: about the two largest blocks, a margin for iOS Safari. */
const MAX_CACHED_ROWS = 2_000_000
const MAX_FILES = 6

export class Engine {
  private files = new Map<string, Promise<{ buf: ArrayBuffer; metadata: FileMetaData }>>()
  private blocks = new Map<string, { rows: number; cols: Promise<SeriesFactsColumns> }>()

  /** Fetch a file ahead of need (no decoding). */
  async fetch(url: string): Promise<void> {
    await this.file(url)
  }

  async lists(r: ListsRequest): Promise<ListsResult> {
    const cols = await this.columns(r.blocks)
    return {
      drill1Values: r.level1 ? drillableValues(cols, r.series, r.facet) : [],
      drill2Values: r.drill1 != null ? drillableValues(cols, r.series, r.facet, r.drill1) : []
    }
  }

  async view(r: ViewRequest): Promise<ViewResult> {
    const cols = await this.columns(r.blocks)
    const p = r.params
    const rows = viewRows(cols, p)
    const view = sourceTableIds(cols, p.series, p.facet, p.years)
    // a paired gender view has no residual, so no Total behind it
    const total = p.facet !== 'Total' && p.drill1 == null && !p.genderPairs
      ? sourceTableIds(cols, p.series, 'Total', p.years) : []
    return {
      plotData: buildPlotData(cols, p, rows),
      partial: partialPeriods(cols, p, r.dataThrough, rows.rows),
      viewSources: [...new Set([...view, ...total])]
    }
  }

  /** The blocks' rows as one set of columns, decoding those not cached. */
  private async columns(refs: BlockRef[]): Promise<SeriesFactsColumns> {
    for (const ref of refs) {
      const hit = this.blocks.get(ref.key)
      if (hit) { this.blocks.delete(ref.key); this.blocks.set(ref.key, hit); continue } // most recently used
      const cols = this.file(ref.url).then(({ buf, metadata }) =>
        decodeSeriesFacts(buf, { rowStart: ref.start, rowEnd: ref.end, metadata }))
      cols.catch(() => this.blocks.delete(ref.key)) // let a failed load be retried
      this.blocks.set(ref.key, { rows: ref.end - ref.start, cols })
    }
    this.evict(new Set(refs.map((r) => r.key)))
    const parts = await Promise.all(refs.map((r) => this.blocks.get(r.key)!.cols))
    return parts.length > 0 ? concatColumns(parts) : EMPTY
  }

  private file(url: string) {
    let hit = this.files.get(url)
    if (hit) { this.files.delete(url); this.files.set(url, hit); return hit }
    hit = fetch(url).then(async (res) => {
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${res.url}`)
      const buf = await res.arrayBuffer()
      return { buf, metadata: parquetMetadata(buf) }
    })
    hit.catch(() => this.files.delete(url))
    this.files.set(url, hit)
    while (this.files.size > MAX_FILES) this.files.delete(this.files.keys().next().value!)
    return hit
  }

  /** Drop the least recently used blocks over the row budget, never the ones in `keep`. */
  private evict(keep: Set<string>) {
    let total = 0
    for (const v of this.blocks.values()) total += v.rows
    for (const [key, v] of this.blocks) {
      if (total <= MAX_CACHED_ROWS) break
      if (keep.has(key)) continue
      this.blocks.delete(key)
      total -= v.rows
    }
  }
}

const EMPTY: SeriesFactsColumns = {
  length: 0, series: [], facet: [], breakdown_1: [], breakdown_2: [], breakdown_3: [],
  geo_1: [], geo_2: [], geo_3: [], period_year: [], period_quarter: [], period_month: [],
  value: [], source_table_id: [], period_type: []
}
