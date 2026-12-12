// The manifest's block index (data-raw/10_export_web.R) against the files
// themselves: blocks tile each file, every block decoded by row range is
// exactly that (series, facet)'s rows from a full decode, the sources
// listed are the block's own, and the Engine (what the web worker runs)
// gives the same chart, drills and citations as the full partition.

import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parquetMetadata } from 'hyparquet'
import { decodeSeriesFacts, type SeriesFactsColumns } from '../src/query/columns'
import { Engine } from '../src/query/engine'
import { buildPlotData, sourceTableIds, type ViewParams } from '../src/query/plotData'
import { drillableValues } from '../src/query/drill'
import type { Manifest } from '../src/query/loader'

const DATA = path.join(import.meta.dirname, '..', 'public', 'data')
const manifest = JSON.parse(fs.readFileSync(path.join(DATA, 'manifest.json'), 'utf8')) as Manifest

const column = (c: SeriesFactsColumns, name: string) => (c as unknown as Record<string, unknown[]>)[name]
const NAMES = ['series', 'facet', 'breakdown_1', 'breakdown_2', 'breakdown_3', 'geo_1', 'geo_2', 'geo_3',
  'period_year', 'period_quarter', 'period_month', 'value', 'source_table_id', 'period_type']

describe('block index', () => {
  for (const part of manifest.series_facts) {
    it(`${part.theme} / ${part.geo_level}`, async () => {
      const raw = fs.readFileSync(path.join(DATA, part.path))
      const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer
      const metadata = parquetMetadata(buf)
      const full = await decodeSeriesFacts(buf, { metadata })
      const b = part.blocks
      expect(full.length).toBe(part.rows)
      expect(b.start[0]).toBe(0)
      expect(b.end.at(-1)).toBe(part.rows)
      for (let k = 1; k < b.start.length; k++) expect(b.start[k]).toBe(b.end[k - 1])

      for (let k = 0; k < b.series.length; k++) {
        const block = await decodeSeriesFacts(buf, { rowStart: b.start[k], rowEnd: b.end[k], metadata })
        expect(block.length).toBe(b.end[k] - b.start[k])
        for (const name of NAMES) {
          expect(column(block, name), `${b.series[k]} / ${b.facet[k]}: ${name}`)
            .toEqual(column(full, name).slice(b.start[k], b.end[k]))
        }
        expect(new Set(block.series)).toEqual(new Set([b.series[k]]))
        expect(new Set(block.facet)).toEqual(new Set([b.facet[k]]))
        const sources = [...new Set(block.source_table_id.filter((x) => x != null))].sort()
        expect(sources).toEqual([...b.sources[k]].sort())
      }
    }, 60_000) // the PT files decode in about 7 s on GitHub's runners
  }

  it('Engine answers match the full partition', async () => {
    const part = manifest.series_facts.find((p) => p.theme === 'temporary_workers_imp' && p.geo_level === 'PT')!
    const raw = fs.readFileSync(path.join(DATA, part.path))
    const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer
    const full = await decodeSeriesFacts(buf)
    const url = 'file://' + part.path
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(buf)) as typeof fetch
    try {
      const engine = new Engine()
      const b = part.blocks
      const series = 'All permits (Year became effective)'
      const facet = 'Program'
      const blocks = b.series.flatMap((s, k) => s === series && (b.facet[k] === facet || b.facet[k] === 'Total')
        ? [{ key: String(k), url, start: b.start[k], end: b.end[k] }] : [])
      expect(blocks.length).toBe(2)
      const params = { series, facet, geoLevel: 'PT', geoDepth: 1, granularity: 'Annual', years: [2016, 2026],
        isStock: false, topN: 10, displayAs: 'absolute', geoUnitPrefix: ['Ontario'], drill1: null, drill2: null,
        level: false } as unknown as ViewParams
      const v = await engine.view({ blocks, params, dataThrough: '2026-10' })
      expect(v.plotData).toEqual(buildPlotData(full, params))
      expect(new Set(v.viewSources)).toEqual(new Set([...sourceTableIds(full, series, facet, params.years),
        ...sourceTableIds(full, series, 'Total', params.years)]))
      const lists = await engine.lists({ blocks, series, facet, level1: true, drill1: null })
      expect(lists.drill1Values).toEqual(drillableValues(full, series, facet))
    } finally {
      globalThis.fetch = realFetch
    }
  }, 60_000)
})
