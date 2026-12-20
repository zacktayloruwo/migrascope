// Browser-side access to the exported data (web/public/data/, written by
// data-raw/10_export_web.R): the manifest, JSON files, and the series_facts
// rows behind each view.
//
// Each partition file (theme x geo_level) is sorted by series and facet, and
// the manifest indexes every (series, facet) block's row range, so only the
// blocks a view uses are decoded - for a Total view a few thousand rows
// rather than a whole file of up to a million. Decoding, and everything
// computed from the rows, runs in a Web Worker (engine.ts, data.worker.ts);
// the page gets back the chart data and short lists. prefetch() fetches the
// next likely file (PT) when the browser is idle. See docs/wasm-port-plan.md,
// "Loading strategy".

import type { Engine, BlockRef, ListsRequest, ListsResult, ViewRequest, ViewResult } from './engine'
import type { WorkerRequest, WorkerResponse } from './data.worker'
import type { ViewParams } from './plotData'

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** Column-wise index of a partition's blocks: block k is series[k] x facet[k], rows [start[k], end[k]). */
export interface BlockIndex {
  series: string[]
  facet: string[]
  start: number[]
  end: number[]
  /** source_table_id values behind each block. */
  sources: string[][]
}

export interface PartitionEntry {
  theme: string
  geo_level: string
  path: string
  rows: number
  bytes: number
  blocks: BlockIndex
}

export interface Manifest {
  built_at: string
  data_through: string
  /** Date (YYYY-MM-DD) the source files were last downloaded from the Open Government Portal. */
  data_pulled?: string
  n_tables: number
  series_facts: PartitionEntry[]
  files: { path: string; bytes: number; hash: string }[]
}

/** Which rows a view reads: a series' blocks for some facets in one (theme, geo_level) partition. */
export interface ViewLoad {
  theme: string
  geoLevel: string
  series: string
  facets: string[]
}

export class DataStore {
  private manifestPromise: Promise<Manifest> | null = null
  private worker: Worker | null = null
  /** Used instead of the worker where there is none. */
  private engine: Promise<Engine> | null = null
  private nextId = 0
  private waiting = new Map<number, (r: WorkerResponse) => void>()

  /** `baseUrl` points at the exported data directory, e.g. `${import.meta.env.BASE_URL}data/`. */
  constructor(readonly baseUrl: string) {
    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./data.worker.ts', import.meta.url), { type: 'module' })
        this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
          this.waiting.get(e.data.id)?.(e.data)
          this.waiting.delete(e.data.id)
        }
      } catch { this.worker = null }
    }
    // loaded only here, so the Parquet reader isn't part of the page's own JavaScript
    if (!this.worker) this.engine = import('./engine').then((m) => new m.Engine())
  }

  manifest(): Promise<Manifest> {
    this.manifestPromise ??= fetch(new URL('manifest.json', this.url()), { cache: 'no-cache' })
      .then((r) => this.ok(r).json() as Promise<Manifest>)
    return this.manifestPromise
  }

  async json<T>(path: string): Promise<T> {
    const m = await this.manifest()
    const entry = m.files.find((f) => f.path === path)
    // The hash makes the URL change whenever the content does, so caches never go stale.
    const url = new URL(entry ? `${path}?v=${entry.hash}` : path, this.url())
    return this.ok(await fetch(url)).json() as Promise<T>
  }

  /** Source tables behind a whole series at one geographic level (the manifest's block index). */
  async seriesSources(v: ViewLoad): Promise<string[]> {
    const b = (await this.partition(v.theme, v.geoLevel)).blocks
    const out = new Set<string>()
    for (let k = 0; k < b.series.length; k++) if (b.series[k] === v.series) for (const id of b.sources[k] ?? []) out.add(id)
    return [...out]
  }

  /** Drill-down choices for a breakdown (query/drill.ts). */
  async lists(v: ViewLoad, r: Omit<ListsRequest, 'blocks'>): Promise<ListsResult> {
    const req: ListsRequest = { ...r, blocks: await this.blockRefs(v) }
    if (this.engine) return (await this.engine).lists(req)
    return (await this.request({ kind: 'lists', req })) as ListsResult
  }

  /** A view's chart data, partial periods and source tables. `params` must be a plain object. */
  async view(v: ViewLoad, params: ViewParams, dataThrough: string): Promise<ViewResult> {
    const req: ViewRequest = { blocks: await this.blockRefs(v), params, dataThrough }
    if (this.engine) return (await this.engine).view(req)
    return (await this.request({ kind: 'view', req })) as ViewResult
  }

  /** Fetch a partition file without blocking, when the browser has nothing better to do. */
  prefetch(theme: string, geoLevel: string): void {
    const run = () => {
      this.partition(theme, geoLevel).then((entry) => {
        const url = this.fileUrl(entry)
        return this.engine ? this.engine.then((e) => e.fetch(url)) : this.request({ kind: 'fetch', url }).then(() => {})
      }).catch(() => {})
    }
    if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 5000 })
    else setTimeout(run, 1000)
  }

  private async partition(theme: string, geoLevel: string): Promise<PartitionEntry> {
    const m = await this.manifest()
    const entry = m.series_facts.find((p) => p.theme === theme && p.geo_level === geoLevel)
    if (!entry) throw new Error(`No data for ${theme} at ${geoLevel}`)
    return entry
  }

  private fileUrl(entry: PartitionEntry): string {
    return new URL(entry.path, this.url()).href
  }

  private async blockRefs(v: ViewLoad): Promise<BlockRef[]> {
    const entry = await this.partition(v.theme, v.geoLevel)
    const b = entry.blocks
    const url = this.fileUrl(entry)
    const refs: BlockRef[] = []
    for (let k = 0; k < b.series.length; k++) {
      if (b.series[k] === v.series && v.facets.includes(b.facet[k])) {
        refs.push({ key: `${url}#${b.start[k]}`, url, start: b.start[k], end: b.end[k] })
      }
    }
    return refs
  }

  private async request(msg: DistributiveOmit<WorkerRequest, 'id'>): Promise<ListsResult | ViewResult | null> {
    const id = ++this.nextId
    const r = await new Promise<WorkerResponse>((resolve) => {
      this.waiting.set(id, resolve)
      this.worker!.postMessage({ ...msg, id } as WorkerRequest)
    })
    if (!r.ok) throw new Error(r.error)
    return r.result
  }

  private url(): string {
    return new URL(this.baseUrl, location.href).href
  }

  private ok(res: Response): Response {
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${res.url}`)
    return res
  }
}
