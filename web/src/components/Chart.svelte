<script lang="ts">
  // Stacked bar chart of one view's PlotData with ECharts. Stack order
  // follows the R app: the first category in categoryOrder sits at the top of
  // each bar, the last (largest, then Other / NA / Suppressed Residual) at the
  // bottom.
  import * as echarts from 'echarts/core'
  import { BarChart, LineChart, ScatterChart } from 'echarts/charts'
  import { AriaComponent, GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
  import { CanvasRenderer, SVGRenderer } from 'echarts/renderers'
  import type { PlotData } from '../query/plotData'
  import { formatNumber, formatPercent, type I18n, type Lang } from '../lib/i18n'
  import { NA_LABEL, OTHER, SUPPRESSED_RESIDUAL } from '../query/constants'

  echarts.use([BarChart, LineChart, ScatterChart, GridComponent, TooltipComponent, LegendComponent, AriaComponent, SVGRenderer, CanvasRenderer])

  // `line`: a level series (e.g. the Express Entry CRS cutoff) - one set of
  // dots per category, not stacked bars, and no total in the tooltip.
  // `drawMode`: how a draw-by-draw view (data.draws) is drawn - see buildOption().
  let { data, lang, i18n, granularity, percent, partial = [], hidden = $bindable(new Set<string>()), nullLabel,
        line = false, drawMode = 'dots' }: {
    data: PlotData; lang: Lang; i18n: I18n; granularity: string; percent: boolean; line?: boolean
    drawMode?: 'dots' | 'bars'
    /** Period labels with incomplete data (e.g. "2026"): marked with an asterisk under the axis label. */
    partial?: string[]
    /** Display names of categories switched off in the legend (bindable, so the CSV export can skip them). */
    hidden?: Set<string>
    /** Label for rows with no category value; defaults to the translated "NA". */
    nullLabel?: string
  } = $props()

  /**
   * Category colours (docs/wasm-port-plan.md, 4.11), assigned largest
   * category first. The first four were checked for colour-blind safety; the
   * rest extend the set for top-N up to 15 and still need that check.
   */
  const PALETTE = ['#2348C4', '#5BC0EB', '#E8506A', '#FFB627', '#6C3FB4', '#2E9E6B', '#B4621B', '#9DB2FF',
                   '#C2185B', '#7A9A01', '#0E6E8C', '#E89BB0', '#8C6D1F', '#4C5BA8', '#3FB8AF']
  const FIXED: Record<string, string> = { [OTHER]: '#8E96A3', [NA_LABEL]: '#D5D9DF', [SUPPRESSED_RESIDUAL]: '#E3E7EC' }
  const NULL_KEY = '\u0000NA'
  const PAIR_MARKER = '\u0000pair:'
  /** "M"/"F" (or "H"/"F" in French): the first letter of the translated gender. */
  const pairLetter = (g: string) => i18n.category(g, lang).charAt(0).toUpperCase()

  /** "2026", "2026 Q3" and "2026-07" all start with the year. */
  const yearOf = (period: string) => period.slice(0, 4)
  /** Quarter of a monthly label ("2026-07" -> 3); null for labels with no month. */
  const quarterOf = (period: string) => {
    const m = /^\d{4}-(\d{2})$/.exec(period)
    return m ? Math.ceil(Number(m[1]) / 3) : null
  }

  /**
   * An invisible category axis matching the bars, used only to draw vertical
   * lines on the boundary before each category where `boundary(prev, cur)`.
   */
  function separatorAxis(periods: string[], boundary: (prev: string, cur: string) => boolean,
                         lineStyle: { color: string; width: number }) {
    return {
      type: 'category', data: periods, position: 'bottom',
      axisLine: { show: false }, axisLabel: { show: false },
      axisTick: { show: false, alignWithLabel: false },
      splitLine: {
        show: true, lineStyle,
        interval: (i: number) => i > 0 && i < periods.length && boundary(periods[i - 1], periods[i])
      }
    }
  }

  const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
  const fmt = (v: number) => (percent ? formatPercent(v, lang) : formatNumber(v, lang))

  /** Legend entries in legend order (top of the stack first), shared by the chart and the HTML legend. */
  const legend = $derived.by(() => {
    const hasNull = data.rows.some((r) => r.category === null)
    const stackOrder = [...(hasNull ? [NULL_KEY] : []), ...[...data.categoryOrder].reverse()]
    // Colours go by size, largest first, so the four colour-blind-checked
    // colours always land on the biggest categories, whatever the stack order.
    const totals = new Map<string, number>()
    for (const r of data.rows) if (r.category !== null) totals.set(r.category, (totals.get(r.category) ?? 0) + r.value)
    const ranked = stackOrder.filter((c) => c !== NULL_KEY && !(c in FIXED))
      .sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0))
    const colour = (c: string) => (c === NULL_KEY ? FIXED[NA_LABEL] : FIXED[c] ?? PALETTE[ranked.indexOf(c) % PALETTE.length])
    const single = data.categoryOrder.length <= 1 && !hasNull
    const name = (c: string) => (c === NULL_KEY ? nullLabel ?? i18n.category(null, lang) : i18n.category(c, lang))
    const items = [...data.categoryOrder, ...(hasNull ? [NULL_KEY] : [])]
      .map((c) => ({ key: c, name: name(c), colour: single ? '#2348C4' : colour(c), hatched: c === SUPPRESSED_RESIDUAL }))
    return { stackOrder, items, single, colour, name, hasNull }
  })

  // `hidden` (a prop): series the reader has switched off by clicking the legend.
  $effect(() => { void data; hidden = new Set() }) // a new view starts with everything shown

  function toggle(name: string) {
    const next = new Set(hidden)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    hidden = next
  }

  // The tooltip lists every category for the period under the pointer and
  // highlights the one the pointer is on. ECharts' axis tooltip doesn't say
  // which series that is, so it's worked out from the pointer's position:
  // the stack segment it's inside (bars), or the nearest dot within a few
  // pixels (dots). `activeAt` is set by the on-screen option.
  let pointer: [number, number] | null = null
  let activeAt: ((i: number) => string | null) | null = null
  /** Period index and category the tooltip last showed, to re-show it when the pointer changes category. */
  let shownIndex: number | null = null
  let shownActive: string | null = null

  /**
   * The chart's ECharts option. `forImage` is the slide export (renderImage):
   * no animation or tooltip, larger text, and ECharts' own legend in place of
   * the HTML one, listing only the categories shown.
   */
  /**
   * Which period labels fit the on-screen chart's width: every period where
   * there's room, otherwise every 2nd, 3rd... counted back from the last
   * period, so the latest (often partial, asterisked) one is always labelled.
   * Monthly keeps to quarter starts (every 3rd month, or a multiple of 3).
   */
  function labelInterval(n: number, rotated: boolean): (i: number) => boolean {
    const plotWidth = Math.max(120, width - 80) // less the value axis and margins
    const longest = Math.max(...data.periodOrder.map((p) => p.length))
    const need = rotated ? 30 : longest * 8 + 8 // px per label: digits at 12px, or a 45° label's footprint (with room for an asterisk line)
    let step = Math.max(1, Math.ceil(need / (plotWidth / Math.max(1, n))))
    if (granularity === 'Monthly') return ((m: number) => (i: number) => i % m === 0)(3 * Math.ceil(step / 3))
    return (i: number) => (n - 1 - i) % step === 0
  }

  function buildOption(forImage = false) {
    const { periodOrder, rows } = data
    // axis labels at medium weight, so years and values read at a glance
    const axisFont = { fontSize: forImage ? 19 : 12, fontWeight: 500 as const }
    // Bottom of the stack first; rows with a missing category go at the very bottom.
    const { stackOrder, single, colour, name } = legend
    const periodIndex = new Map(periodOrder.map((p, i) => [p, i]))
    const partialSet = new Set(partial)
    const partialLabel = lang === 'fr' ? 'partiel' : 'partial'
    // Paired views (data.groups): a stack per group, side by side; keys are `${group}\u0001${category}`.
    const groups: (string | null)[] = data.groups ?? [null]
    const sk = (g: string | null, c: string) => (g == null ? c : `${g}\u0001${c}`)
    const values = new Map(groups.flatMap((g) => stackOrder.map((c) =>
      [sk(g, c), new Array<number | null>(periodOrder.length).fill(null)] as const)))
    for (const r of rows) {
      const arr = values.get(sk(r.group ?? null, r.category ?? NULL_KEY))
      const i = periodIndex.get(r.period)
      if (arr && i !== undefined) arr[i] = (arr[i] ?? 0) + r.value
    }
    // Draw views (Express Entry rounds): a date axis with one bar or point per
    // draw, so the gaps between draws show. Every series has a point at every
    // draw (null where it has no value), which keeps the stacks aligned.
    const draws = data.draws
    const time = (period: string) => Date.parse(draws![period].date)
    const seriesData = (c: string) => draws
      ? periodOrder.map((period, i) => ({ value: [time(period), values.get(c)![i]], period }))
      : values.get(c)
    const paired = groups.length > 1
    // Draw views (Express Entry rounds) come two ways:
    //  - dots: one see-through dot per draw, smaller the more draws are in
    //    view (10px for a few dozen, 4px for all of 2015-2026),
    //  - bars: stacked bars, one per draw (the pool's score ranges can switch
    //    between dots and bars).
    // A level series outside a draw view is dots.
    const mode = draws ? drawMode : line ? 'dots' : 'bars'
    const dots = mode === 'dots'
    const dotSize = (draws ? Math.max(4, Math.min(10, Math.round(2400 / Math.max(1, periodOrder.length)))) : 10) *
      (forImage ? 1.6 : 1)
    const drawBarWidth = Math.max(1, Math.min(forImage ? 24 : 12, Math.floor((forImage ? 1600 : 800) / (periodOrder.length * 1.6))))
    if (!forImage) {
      activeAt = (i: number) => {
        if (!chart || !pointer) return null
        const toValue = (y: number) => (chart!.convertFromPixel({ gridIndex: 0 }, [pointer![0], y]) as number[])[1]
        const y = toValue(pointer[1])
        const shown = stackOrder.filter((c) => !hidden.has(name(c)))
        if (mode === 'bars') {
          // a paired view: the left or right bar, by which side of the period's centre the pointer is on
          const centre = paired ? (chart.convertToPixel({ xAxisIndex: 0 }, i) as number) : 0
          const g = paired ? groups[pointer[0] < centre ? 0 : 1] : null
          let base = 0
          for (const c of shown) {
            const v = values.get(sk(g, c))![i] ?? 0
            if (v <= 0) continue
            if (y >= base && y < base + v) return sk(g, c)
            base += v
          }
          return null
        }
        // dots: the nearest within 12px
        const tolerance = Math.abs(toValue(pointer[1] + 12) - y)
        let best: string | null = null
        let gap = tolerance
        for (const c of shown) {
          const v = values.get(c)![i]
          if (v == null) continue
          if (Math.abs(v - y) <= gap) { gap = Math.abs(v - y); best = c }
        }
        return best
      }
    }
    const longDate = (iso: string) => new Intl.DateTimeFormat(lang === 'fr' ? 'fr-CA' : 'en-CA',
      { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(iso))

    return {
      animation: !forImage,
      animationDuration: 300,
      aria: { enabled: true, decal: { show: false } },
      textStyle: forImage ? { fontFamily: "'Noto Sans', system-ui, sans-serif" } : undefined,
      grid: forImage
        ? { left: 0, right: 8, top: 36, bottom: legend.single ? 0 : 64, containLabel: true }
        : { left: 8, right: 16, top: 28, bottom: 8, containLabel: true },
      tooltip: forImage ? undefined : {
        trigger: 'axis', axisPointer: { type: draws || dots ? 'line' : 'shadow' }, confine: true,
        formatter: (items: { seriesName: string; seriesId?: string; value: number | null; color: string; axisValueLabel: string; dataIndex: number }[]) => {
          const index = items[0]?.dataIndex ?? null
          const active = index != null && activeAt ? activeAt(index) : null
          shownIndex = index
          shownActive = active
          const activeName = active == null ? null : name(active)
          const row = (seriesName: string, color: string, value: number, id?: string) => {
            const on = id !== undefined ? id === active : seriesName === activeName
            return `<div style="display:flex;justify-content:space-between;gap:16px;border-radius:3px;margin:0 -4px;padding:0 4px` +
              (on ? ';background:#E4EAFB;font-weight:700' : '') + `"><span>` +
              `<span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${color};margin-right:6px"></span>` +
              `${escapeHtml(seriesName)}</span><strong>${fmt(value)}</strong></div>`
          }
          const shown = items.filter((p) => !p.seriesName.startsWith(PAIR_MARKER) &&
            p.value != null && p.value !== 0).reverse()
          const total = shown.reduce((a, p) => a + (p.value ?? 0), 0)
          const lines = shown.map((p) => row(p.seriesName, p.color, p.value ?? 0))
          if (draws) {
            // every draw on the hovered date (two were held on one day in 2018), then the values
            const periods = [...new Set(items.map((p) => (p as unknown as { data: { period: string } }).data?.period).filter(Boolean))]
            const head = periods.map((key) => {
              const d = draws[key]
              const round = lang === 'fr' ? d.round_fr ?? d.round : d.round
              return `<div style="font-weight:700">${escapeHtml(i18n.t('draw_label', lang, d.draw))} · ${escapeHtml(longDate(d.date))}</div>` +
                `<div style="margin-bottom:4px">${escapeHtml(round)}` +
                (d.pool_as_on ? `<br>${escapeHtml(i18n.t('pool_as_on', lang, longDate(d.pool_as_on)))}` : '') + '</div>'
            }).join('')
            const values = items.filter((p) => {
              const v = (p as unknown as { data: { value: [number, number | null] } }).data?.value?.[1]
              return v != null && v !== 0
            }).reverse()
            const total = values.reduce((a, p) => a + ((p as unknown as { data: { value: [number, number] } }).data.value[1]), 0)
            return head + values.map((p) =>
              row(p.seriesName, p.color, (p as unknown as { data: { value: [number, number] } }).data.value[1])).join('') + (values.length > 1 && !percent && !line ? `<div style="text-align:right">${fmt(total)}</div>` : '')
          }
          const period = items[0]?.axisValueLabel ?? ''
          if (paired) {
            // one section per bar of the pair, then the genders not drawn
            const sections = groups.map((g) => {
              const inGroup = shown.filter((p) => p.seriesId?.startsWith(`${g}\u0001`))
              const sum = inGroup.reduce((a, p) => a + (p.value ?? 0), 0)
              return `<div style="font-weight:700;margin-top:4px">${escapeHtml(i18n.category(g, lang))}` +
                (!percent && inGroup.length ? ` · ${fmt(sum)}` : '') + '</div>' +
                inGroup.map((p) => row(p.seriesName, p.color, p.value ?? 0, p.seriesId)).join('')
            }).join('')
            const rest = data.ungrouped?.[period]
            return `<div style="font-weight:700">${escapeHtml(period)}` +
              (partialSet.has(period) ? ` <span style="font-weight:400">(${partialLabel})</span>` : '') + '</div>' + sections +
              (rest && !percent ? `<div style="margin-top:4px;color:#5A6577">${escapeHtml(i18n.t('gender_other', lang))}: ${formatNumber(rest, lang)}</div>` : '')
          }
          const head = `<div style="font-weight:700;margin-bottom:4px">${escapeHtml(period)}` +
            (partialSet.has(period) ? ` <span style="font-weight:400">(${partialLabel})</span>` : '') +
            (shown.length > 1 && !percent && !line ? ` · ${fmt(total)}` : '') + '</div>'
          return head + lines.join('')
        }
      },
      // Drawn as HTML below the chart (wraps on phones, readable by screen
      // readers); this hidden legend only carries which series are switched off.
      // The image has no HTML legend, so it shows ECharts' own, without the hidden categories.
      legend: {
        show: forImage && !legend.single,
        data: legend.items.map((i) => i.name).filter((n) => !forImage || !hidden.has(n)),
        selected: Object.fromEntries(legend.items.map((i) => [i.name, !hidden.has(i.name)])),
        bottom: 0, left: 'center', icon: 'roundRect', itemWidth: 18, itemHeight: 18, itemGap: 24,
        textStyle: { fontSize: 18, color: '#14213D' }
      },
      // Axis 0 carries the labels. Axes 1 and 2 are invisible copies whose
      // split lines fall on category boundaries (ticks not centred on bars):
      // a line between years in Quarterly/Monthly views, and a thinner one
      // between quarters in the Monthly view.
      xAxis: draws ? [{
        type: 'time',
        axisLabel: { color: '#3A4558', ...axisFont, hideOverlap: true },
        splitLine: { show: false }
      }] : [
        {
          type: 'category', data: periodOrder,
          axisLabel: {
            rotate: periodOrder.length > (forImage ? 20 : 12) ? 45 : 0, color: '#3A4558', ...axisFont,
            // every label up to 24 periods: the asterisk's two-line label otherwise makes ECharts skip some
            interval: forImage
              ? (granularity === 'Monthly' ? (i: number) => i % 3 === 0 : periodOrder.length <= 24 ? 0 : 'auto')
              : labelInterval(periodOrder.length, periodOrder.length > 12),
            // the spacing above counts back from the last period: keep its label (and asterisk)
            // even where ECharts' own overlap check would drop it
            showMaxLabel: forImage || granularity === 'Monthly' ? undefined : true,
            // a partial period's asterisk sits under its label
            formatter: (v: string) => (partialSet.has(v) ? `${v}\n{star|*}` : v),
            rich: { star: { fontSize: forImage ? 30 : 18, fontWeight: 700, color: '#14213D', lineHeight: forImage ? 26 : 16 } }
          },
          axisTick: { alignWithLabel: true }
        },
        separatorAxis(periodOrder, (prev, cur) => yearOf(prev) !== yearOf(cur) && granularity !== 'Annual',
                      { color: '#8E96A3', width: 1.5 }),
        separatorAxis(periodOrder, (prev, cur) => granularity === 'Monthly' && yearOf(prev) === yearOf(cur) &&
                      quarterOf(prev) !== quarterOf(cur), { color: '#D3D8DF', width: 1 })
      ],
      yAxis: {
        // scores sit far from zero (CRS 300-800), so a line's axis fits its data
        type: 'value', max: percent ? 100 : undefined, scale: line,
        axisLabel: { color: '#3A4558', ...axisFont, formatter: (v: number) => (percent ? `${v}%` : formatNumber(v, lang)) },
        splitLine: { lineStyle: { color: '#E6EAEE' } }
      },
      series: [...groups.flatMap((g, gi) => stackOrder.map((c) => ({
        id: sk(g, c),
        name: name(c),
        ...(dots
          // dots only (a line series with no line keeps the axis tooltip),
          // see-through so overlapping draws stay readable
          ? { type: 'line', symbol: 'circle', symbolSize: dotSize, showAllSymbol: true, lineStyle: { opacity: 0 } }
          : draws ? { type: 'bar', stack: 'total', barWidth: drawBarWidth }
          : paired ? { type: 'bar', stack: g, barMaxWidth: forImage ? 56 : 28, barGap: '12%' }
          : { type: 'bar', stack: 'total', barMaxWidth: forImage ? 96 : 48 }),
        emphasis: { focus: 'series', ...(dots ? { itemStyle: { opacity: 1 } } : {}) },
        data: seriesData(sk(g, c)),
        itemStyle: {
          color: single ? '#2348C4' : colour(c),
          opacity: dots ? 0.55 : undefined,
          // Suppressed Residual is drawn hatched, not just grey, so it reads as "missing" rather than a category.
          decal: c === SUPPRESSED_RESIDUAL
            ? { symbol: 'rect', symbolSize: 1, color: '#8E96A3', dashArrayX: [1, 0], dashArrayY: [2, 4], rotation: -Math.PI / 4 }
            : undefined
        }
      }))),
      // Paired views: a bold M / F above each bar - an empty segment on top of each stack, so the
      // letter follows the visible top when categories are hidden. Not in the legend or the tooltip.
      ...(paired ? groups.map((g) => ({
        name: `${PAIR_MARKER}${g}`, type: 'bar', stack: g, silent: true, barMaxWidth: forImage ? 56 : 28, barGap: '12%',
        data: periodOrder.map(() => 0), itemStyle: { color: 'transparent' },
        label: { show: true, position: 'top', distance: 3, formatter: pairLetter(g!), fontSize: forImage ? 22 : 12,
                 fontWeight: 800, color: '#14213D' }
      })) : [])
    ]
    }
  }
  const option = $derived.by(() => buildOption())

  /**
   * The chart drawn off screen at `width` x `height` CSS pixels, as a PNG data
   * URL - for the slide export. Waits for the web fonts so labels use Noto Sans.
   */
  export async function renderImage(width: number, height: number, pixelRatio = 1): Promise<string> {
    await document.fonts.load("20px 'Noto Sans'")
    const div = document.createElement('div')
    const img = echarts.init(div, undefined, { renderer: 'canvas', width, height, devicePixelRatio: pixelRatio })
    try {
      img.setOption(buildOption(true) as echarts.EChartsCoreOption)
      return img.getDataURL({ type: 'png', pixelRatio, backgroundColor: '#FFFFFF' })
    } finally {
      img.dispose()
    }
  }

  let el: HTMLDivElement
  /** The chart's width in CSS pixels, so axis labels can thin out on narrow screens. */
  let width = $state(1000)
  let chart: echarts.ECharts | undefined

  $effect(() => {
    chart = echarts.init(el, undefined, { renderer: 'svg' })
    // Moving within one period doesn't re-run the tooltip's formatter, so
    // re-show the tip when the pointer moves onto another category.
    const zr = chart.getZr()
    zr.on('mousemove', (e: { offsetX: number; offsetY: number }) => {
      pointer = [e.offsetX, e.offsetY]
      if (shownIndex == null || !activeAt || activeAt(shownIndex) === shownActive) return
      chart?.dispatchAction({ type: 'hideTip' })
      chart?.dispatchAction({ type: 'showTip', x: e.offsetX, y: e.offsetY })
    })
    zr.on('globalout', () => { pointer = null; shownIndex = null })
    const ro = new ResizeObserver(() => { chart?.resize(); width = el.clientWidth })
    ro.observe(el)
    return () => { ro.disconnect(); chart?.dispose(); chart = undefined }
  })

  /** Visitors who ask for less motion get plain swaps. */
  const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  /** How the chart is drawn: bars, paired bars, dots or draw-by-draw, by period granularity. */
  const shape = $derived(`${data.draws ? 'draws' : ''}|${data.groups ? 'paired' : ''}|${line}|${drawMode}|${granularity}`)
  let lastShape = ''

  $effect(() => {
    const o = option as echarts.EChartsCoreOption & { animation?: boolean }
    if (reducedMotion) o.animation = false
    if (!chart) return
    // Same shape: series are matched by id, so bars and dots move to their new
    // values. A different shape replaces the old chart entirely.
    if (shape === lastShape) chart.setOption(o, { replaceMerge: ['xAxis', 'yAxis', 'series'] })
    else chart.setOption(o, { notMerge: true })
    lastShape = shape
  })
</script>

<div class="chart" bind:this={el}></div>
{#if data.groups}
  <p class="pair-key">
    {#each data.groups as g (g)}
      <span><strong>{pairLetter(g)}</strong> {i18n.category(g, lang)}</span>
    {/each}
  </p>
{/if}
{#if !legend.single}
  <ul class="legend" aria-label={lang === 'fr' ? 'Légende (cliquer pour masquer une catégorie)' : 'Legend (click to hide a category)'}>
    {#each legend.items as item (item.key)}
      <li>
        <button type="button" aria-pressed={!hidden.has(item.name)} onclick={() => toggle(item.name)}>
          <span class="swatch" class:hatched={item.hatched} style:background-color={item.colour}></span>{item.name}
        </button>
      </li>
    {/each}
  </ul>
{/if}

<style>
  /* Leaves room above for the header, controls and title, and below for the legend, on a laptop screen. */
  /* overflow: hidden - ECharts parks its hidden tooltip off to the side, which otherwise widens the page. */
  .chart { width: 100%; height: clamp(250px, calc(100vh - 400px), 560px); overflow: hidden; }
  .legend { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px 6px; justify-content: center; }
  .legend button {
    display: inline-flex; align-items: center; gap: 8px; border: 0; background: transparent; cursor: pointer;
    padding: 3px 7px; border-radius: 6px; font-size: 13px; color: var(--ink); min-height: 28px;
  }
  .legend button:hover { background: var(--primary-tint); }
  .legend button[aria-pressed='false'] { color: #8A93A2; text-decoration: line-through; }
  .legend button[aria-pressed='false'] .swatch { opacity: 0.35; }
  .pair-key { margin: 0 0 4px; display: flex; gap: 16px; justify-content: center; font-size: 13px; color: var(--ink-2); }
  .pair-key > span { display: inline-flex; align-items: center; gap: 6px; }
  .swatch { width: 12px; height: 12px; border-radius: 3px; flex: none; }
  .swatch.hatched { background-image: repeating-linear-gradient(135deg, #8E96A3 0 2px, transparent 2px 6px); }
</style>
