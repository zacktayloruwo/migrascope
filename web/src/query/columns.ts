// Decodes one series_facts partition (theme x geo_level Parquet file written
// by data-raw/10_export_web.R) into plain column arrays with hyparquet. The
// partition columns (theme, geo_level) aren't stored in the file; callers
// know them from the manifest. Runs the same in the browser and in Node, so
// the parity tests exercise exactly this code.

import { parquetRead, type FileMetaData } from 'hyparquet'
import { compressors } from 'hyparquet-compressors'

export interface SeriesFactsColumns {
  length: number
  series: (string | null)[]
  facet: (string | null)[]
  breakdown_1: (string | null)[]
  breakdown_2: (string | null)[]
  breakdown_3: (string | null)[]
  geo_1: (string | null)[]
  geo_2: (string | null)[]
  geo_3: (string | null)[]
  period_year: (number | null)[]
  period_quarter: (number | null)[]
  period_month: (number | null)[]
  value: (number | null)[]
  source_table_id: (string | null)[]
  /** "month", "year", or IRCC's own "quarter_total" / "year_total" (people counted once per period). */
  period_type?: (string | null)[]
}

export const STRING_COLUMNS = ['series', 'facet', 'breakdown_1', 'breakdown_2', 'breakdown_3',
  'geo_1', 'geo_2', 'geo_3', 'source_table_id', 'period_type'] as const
export const NUMBER_COLUMNS = ['period_year', 'period_quarter', 'period_month', 'value'] as const
const COLUMNS = [...STRING_COLUMNS, ...NUMBER_COLUMNS]

/** hyparquet yields undefined for some nulls and BigInt for 64-bit ints; normalise both. */
function toNumber(x: unknown): number | null {
  if (x == null) return null
  return typeof x === 'bigint' ? Number(x) : (x as number)
}

/** Decode options: a row range (rows [rowStart, rowEnd) of the file) and the file's parsed footer, if known. */
export interface DecodeOptions {
  rowStart?: number
  rowEnd?: number
  metadata?: FileMetaData
}

/**
 * Decode a partition file, or just rows [rowStart, rowEnd) of it - one
 * (series, facet) block from the manifest's index. hyparquet then decodes
 * only the row groups that overlap the range.
 */
export async function decodeSeriesFacts(buffer: ArrayBuffer, o: DecodeOptions = {}): Promise<SeriesFactsColumns> {
  const chunks: Record<string, { rowStart: number; data: ArrayLike<unknown> }[]> = {}
  await parquetRead({
    file: buffer,
    metadata: o.metadata,
    columns: COLUMNS,
    compressors,
    rowStart: o.rowStart,
    rowEnd: o.rowEnd,
    onChunk: ({ columnName, columnData, rowStart }) => {
      (chunks[columnName] ??= []).push({ rowStart, data: columnData })
    }
  })

  // chunks can run past the requested range (whole pages): keep only its rows
  const start = o.rowStart ?? 0
  const end = o.rowEnd ?? Infinity
  const assemble = (name: string): unknown[] => {
    const parts = (chunks[name] ?? []).sort((a, b) => a.rowStart - b.rowStart)
    const out: unknown[] = []
    for (const p of parts) {
      const from = Math.max(0, start - p.rowStart)
      const to = Math.min(p.data.length, end - p.rowStart)
      for (let i = from; i < to; i++) out.push(p.data[i])
    }
    return out
  }

  const cols = {} as Record<string, unknown[]>
  for (const name of STRING_COLUMNS) cols[name] = assemble(name).map((x) => (x == null ? null : String(x)))
  for (const name of NUMBER_COLUMNS) cols[name] = assemble(name).map(toNumber)
  return { length: cols.series.length, ...cols } as unknown as SeriesFactsColumns
}

/** Several decoded blocks as one set of columns (row order kept, block by block). */
export function concatColumns(parts: SeriesFactsColumns[]): SeriesFactsColumns {
  if (parts.length === 1) return parts[0]
  const out = { length: 0 } as Record<string, unknown>
  for (const name of COLUMNS) out[name] = parts.flatMap((p) => (p as unknown as Record<string, unknown[]>)[name] ?? [])
  out.length = parts.reduce((n, p) => n + p.length, 0)
  return out as unknown as SeriesFactsColumns
}
