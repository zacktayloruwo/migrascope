// CSV export of exactly what the chart shows: one row per period, one column
// per visible category (legend order), values as displayed (counts, or
// percentages in "% of total" mode). Notes - title, partial periods, source,
// a link back to the view - follow the data after a blank line, so the table
// itself stays clean for spreadsheets and scripts.

import type { PlotData } from '../query/plotData'

export interface CsvOptions {
  /** Category keys to export, in column order (null = the missing-category bucket). */
  columns: (string | null)[]
  /** Display name for each column header. */
  header: (category: string | null) => string
  periodLabel: string
  percent: boolean
  notes: string[]
  /** Paired views (data.groups): a column per bar and category, headed "<group> – <category>". */
  groupLabel?: (group: string) => string
  /** Paired views: header of the column counting the genders not drawn (data.ungrouped; counts only). */
  ungroupedLabel?: string
}

const quote = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

export function buildCsv(data: PlotData, o: CsvOptions): string {
  const key = (c: string | null) => c ?? '\u0000NA'
  const groups = data.groups ?? [null]
  const cells = new Map<string, number>()
  for (const r of data.rows) {
    const k = `${r.group ?? ''}␟${key(r.category)}␟${r.period}`
    cells.set(k, (cells.get(k) ?? 0) + r.value)
  }
  const fmt = (v: number | undefined) =>
    v === undefined ? '' : o.percent ? v.toFixed(2) : String(Math.round(v * 100) / 100)

  const cols = groups.flatMap((g) => o.columns.map((c) => ({ g, c })))
  const headerOf = ({ g, c }: { g: string | null; c: string | null }) =>
    g == null ? o.header(c) : `${o.groupLabel ? o.groupLabel(g) : g} – ${o.header(c)}`
  const extra = data.groups && data.ungrouped && !o.percent && o.ungroupedLabel ? o.ungroupedLabel : null
  const lines = [[o.periodLabel, ...cols.map(headerOf), ...(extra ? [extra] : [])].map(quote).join(',')]
  for (const period of data.periodOrder) {
    lines.push([period, ...cols.map(({ g, c }) => fmt(cells.get(`${g ?? ''}␟${key(c)}␟${period}`))),
      ...(extra ? [fmt(data.ungrouped![period] ?? 0)] : [])].map(quote).join(','))
  }
  if (o.notes.length) {
    lines.push('')
    for (const n of o.notes) lines.push(quote(n))
  }
  // Byte-order mark so Excel opens the file as UTF-8 (accents, "→").
  return '﻿' + lines.join('\r\n') + '\r\n'
}

export function downloadText(filename: string, text: string, type = 'text/csv;charset=utf-8') {
  downloadBlob(filename, new Blob([text], { type }))
}

export function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** "Permanent Residents → All admissions" -> "permanent-residents_all-admissions" (ASCII, filesystem-safe). */
export function slug(parts: string[]): string {
  return parts
    .map((p) => p.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, ''))
    .filter(Boolean)
    .join('_')
    .slice(0, 120)
}
