// IRCC's own quarter and year totals (period_type "quarter_total" /
// "year_total") count each person once, so the Quarterly and Annual views use
// them instead of summing months; Monthly ignores them, and a period without
// a total still sums its months (data-raw/08_build_series_facts.R,
// UNIQUE_PERSON_THEMES).

import { describe, expect, test } from 'vitest'
import type { SeriesFactsColumns } from '../src/query/columns'
import { buildPlotData, type ViewParams } from '../src/query/plotData'

type Row = [type: string, year: number, quarter: number | null, month: number | null, value: number]

function columns(rows: Row[]): SeriesFactsColumns {
  const n = rows.length
  const nulls = () => new Array<null>(n).fill(null)
  return {
    length: n,
    series: new Array(n).fill('S'),
    facet: new Array(n).fill('Total'),
    breakdown_1: nulls(), breakdown_2: nulls(), breakdown_3: nulls(), geo_1: nulls(), geo_2: nulls(), geo_3: nulls(),
    period_type: rows.map((r) => r[0]),
    period_year: rows.map((r) => r[1]),
    period_quarter: rows.map((r) => r[2]),
    period_month: rows.map((r) => r[3]),
    value: rows.map((r) => r[4]),
    source_table_id: new Array(n).fill('study_permit_holders/abc12345__t')
  }
}

const params = (granularity: ViewParams['granularity']): ViewParams => ({
  series: 'S', facet: 'Total', geoLevel: 'National', geoDepth: 0, granularity, years: [2014, 2016],
  isStock: false, topN: 10, displayAs: 'absolute', geoUnitPrefix: [], drill1: null, drill2: null
})

// 2015: twelve months of 10 (sum 120), quarters of 28 (sum 112), year 100.
// 2016: months only, no IRCC totals. 2014: an annual-only figure.
const rows: Row[] = [
  ['year', 2014, null, null, 50],
  ...Array.from({ length: 12 }, (_, i): Row => ['month', 2015, Math.ceil((i + 1) / 3), i + 1, 10]),
  ...[1, 2, 3, 4].map((q): Row => ['quarter_total', 2015, q, null, 28]),
  ['year_total', 2015, null, null, 100],
  ...Array.from({ length: 12 }, (_, i): Row => ['month', 2016, Math.ceil((i + 1) / 3), i + 1, 5])
]

const values = (g: ViewParams['granularity']) =>
  Object.fromEntries(buildPlotData(columns(rows), params(g)).rows.map((r) => [r.period, r.value]))

describe('IRCC quarter and year totals', () => {
  test('Annual uses the year total where there is one', () => {
    expect(values('Annual')).toEqual({ 2014: 50, 2015: 100, 2016: 60 })
  })
  test('Quarterly uses quarter totals where there are some', () => {
    const v = values('Quarterly')
    expect(v['2015 Q1']).toBe(28)
    expect(v['2015 Q4']).toBe(28)
    expect(v['2016 Q1']).toBe(15)
    expect(v['2014']).toBe(50)
  })
  test('Monthly ignores the totals', () => {
    const v = values('Monthly')
    expect(v['2015-01']).toBe(10)
    expect(Object.keys(v).filter((k) => k.startsWith('2015')).length).toBe(12)
  })
})
