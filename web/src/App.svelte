<script lang="ts">
  import { DataStore } from './query/loader'
  import { loadAbout, loadDrawData, loadGeoUnits, loadMeta, loadTranslations, localizeSource, type DefaultView, type Meta, type Translations } from './lib/meta'
  import { Explorer } from './lib/state.svelte'
  import { I18n, formatDate, formatMonth, themeLabel } from './lib/i18n'
  import { buildCsv, downloadBlob, downloadText, slug } from './lib/csv'
  import { GENDER_SUB_PREFIX } from './query/constants'
  import type { PlotData } from './query/plotData'
  import { renderSlide } from './lib/slide'
  import Header from './components/Header.svelte'
  import Controls from './components/Controls.svelte'
  // ECharts is most of the JavaScript: it loads as its own file, alongside the
  // data, so the page and its controls can draw before it arrives.
  type ChartComponent = typeof import('./components/Chart.svelte').default
  let Chart = $state.raw<ChartComponent | null>(null)
  import('./components/Chart.svelte').then((m) => { Chart = m.default })
  import Citation from './components/Citation.svelte'

  const store = new DataStore(`${import.meta.env.BASE_URL}data/`)

  let app = $state<Explorer | null>(null)
  let i18n = $state<I18n | null>(null)
  let loadError = $state<string | null>(null)
  let partitionError = $state<string | null>(null)

  // The larger metadata loads on demand (lib/meta.ts). A link that starts in
  // French, or at a named place, waits for what it needs to draw correctly.
  const startHash = new URLSearchParams(location.hash.replace(/^#/, ''))
  let translationsLoad: Promise<Translations> | null = null
  const translations = () => (translationsLoad ??= loadTranslations(store))
  let geoUnitsLoad: ReturnType<typeof loadGeoUnits> | null = null
  const geoUnits = () => (geoUnitsLoad ??= loadGeoUnits(store))

  Promise.all([loadMeta(store), startHash.get('lang') === 'fr' ? translations() : null, startHash.has('u') ? geoUnits() : null])
    .then(([meta, tr, units]: [Meta, Translations | null, Awaited<ReturnType<typeof loadGeoUnits>> | null]) => {
      const explorer = new Explorer(meta)
      if (units) explorer.geoUnits = units
      explorer.fromHash(location.hash)
      i18n = new I18n(meta, tr ?? undefined)
      app = explorer
    })
    .catch((e) => (loadError = String(e?.message ?? e)))

  // Place lists: once the first chart is up, so they don't hold it back.
  $effect(() => {
    // (until then a place menu offers only "All"; a link naming a place waited for them above)
    if (!app || app.geoUnits || (!app.plotData && !partitionError)) return
    const explorer = app
    geoUnits().then((u) => { if (!explorer.geoUnits) explorer.setGeoUnits(u) }).catch((e) => (loadError = String(e?.message ?? e)))
  })

  // French category names, the first time the page is in French.
  let translated = false
  $effect(() => {
    if (!app || app.lang !== 'fr' || translated) return
    translated = true
    const meta = app.meta
    translations().then((tr) => { i18n = new I18n(meta, tr) }).catch((e) => (loadError = String(e?.message ?? e)))
  })

  // Express Entry draws: for a draw-by-draw view, and for the About page's dates.
  $effect(() => {
    if (!app || app.drawData || !app.meta.hasDraws) return
    if (!(app.scope?.draws || app.view === 'about')) return
    const explorer = app
    loadDrawData(store).then((d) => { explorer.drawData = d }).catch((e) => (loadError = String(e?.message ?? e)))
  })

  // The About page, in each language as it's first opened.
  let aboutHtml = $state<{ en?: string; fr?: string }>({})
  const aboutLoading = new Set<string>()
  $effect(() => {
    if (!app || app.view !== 'about') return
    const lang = app.lang
    if (aboutHtml[lang] !== undefined || aboutLoading.has(lang)) return
    aboutLoading.add(lang)
    loadAbout(store, lang).then((html) => { aboutHtml[lang] = html }).catch((e) => (loadError = String(e?.message ?? e)))
  })

  // Ask the data worker (query/engine.ts) for what the current view needs.
  // Each answer is kept only if it still matches the view when it arrives.
  $effect(() => {
    if (!app || !app.viewLoad) return
    const key = app.viewKey
    const v = $state.snapshot(app.viewLoad)
    store.seriesSources(v)
      .then((ids) => { if (app && app.viewKey === key) app.seriesSources = { key, ids } })
      .catch(() => {})
    // Most people go from National to Province/Territory next.
    if (v.geoLevel === 'National' && app.geoAvailable.has('PT')) store.prefetch(v.theme, 'PT')
  })

  $effect(() => {
    if (!app || !app.viewLoad || !app.listsRequest) return
    const key = app.listsKey
    store.lists($state.snapshot(app.viewLoad), $state.snapshot(app.listsRequest))
      .then((r) => { if (app && app.listsKey === key) app.lists = { key, ...r } })
      .catch((e) => { if (app?.listsKey === key) partitionError = String(e?.message ?? e) })
  })

  $effect(() => {
    if (!app || !app.viewLoad || !app.params || !app.builtKey) return
    const key = app.builtKey
    const viewKey = app.viewKey
    partitionError = null
    store.view($state.snapshot(app.viewLoad), $state.snapshot(app.params), app.meta.dataThrough)
      .then((r) => { if (app && app.builtKey === key) app.built = { key, viewKey, ...r } })
      .catch((e) => { if (app?.builtKey === key) partitionError = String(e?.message ?? e) })
  })

  $effect(() => { app?.validateDrills() })

  // The theme's pre-aggregated first chart: a few KB, so it shows before the partition decodes.
  $effect(() => {
    if (!app || !app.theme || app.defaultViews[app.theme]) return
    const theme = app.theme
    store.json<DefaultView>(`views/${theme}.default.json`)
      .then((v) => { if (app) app.defaultViews = { ...app.defaultViews, [theme]: v } })
      .catch(() => {}) // optional: the live query covers it
  })

  let chartCard = $state<HTMLElement>()
  let fullscreen = $state(false)
  /** Categories hidden via the chart legend - shared with the CSV export. */
  let hiddenCategories = $state(new Set<string>())

  /**
   * In a drilled view, rows with no category value are the drilled-into
   * category itself, with no finer breakdown in the source - label them that
   * way rather than "NA". Dead-end drills aren't offered (query/drill.ts), so
   * this is a safety net.
   */
  const nullLabel = $derived.by(() => {
    const parent = app?.params?.drill2 ?? app?.params?.drill1
    if (!app || !i18n || !parent) return undefined
    return `${i18n.category(parent, app.lang)} ${app.lang === 'fr' ? '(aucune ventilation)' : '(no further breakdown)'}`
  })
  const categoryName = (c: string | null) => (c === null && nullLabel ? nullLabel : i18n!.category(c, app!.lang))

  /** Source records behind the current view (as Citation.svelte picks them). */
  const sourceTables = $derived.by(() => {
    if (!app) return []
    const ids = [...new Set(app.sourceIds.view.length ? app.sourceIds.view : app.sourceIds.series)]
    return ids.map((id) => app!.meta.sources.find((s) => id.includes(`/${s.hash}__`)))
      .filter((s) => s !== undefined).map((s) => localizeSource(s, app!.lang))
  })
  /** IRCC/IRB's suppression note - Statistics Canada's estimates and the Express Entry draws aren't suppressed. */
  const suppressed = $derived(!sourceTables.length || sourceTables.some((s) => ['open_canada', 'irb'].includes(s.portal ?? 'open_canada')))
  /** The view joins IRCC's pre-2015 extracts to the monthly tables (data-raw/09c). */
  const spliced = $derived(sourceTables.some((s) => s.historical))
  /** A year-end permit holder snapshot ("(at December 31)"), which misses stays that begin and end within a year. */
  const yearEnd = $derived(!!app && app.series.includes('(at December 31)'))
  /** A male and a female bar per period (the Gender control's By gender). */
  const paired = $derived(!!app?.plotData?.groups)

  /**
   * What the chart draws. While a new view's data is on its way the last chart
   * stays up, dimmed, and morphs into the new one when it arrives.
   */
  type Shown = { data: PlotData; granularity: string; percent: boolean; partial: string[]; line: boolean; drawMode: 'dots' | 'bars' }
  const current = $derived.by((): Shown | null => {
    const d = app?.plotData
    if (!app || !d || d.rows.length === 0) return null
    return { data: d, granularity: app.params?.granularity ?? 'Annual', percent: app.params?.displayAs === 'percent',
             partial: app.partial.map((p) => p.period), line: app.params?.level ?? false, drawMode: app.drawMode }
  })
  let lastShown = $state.raw<Shown | null>(null)
  $effect(() => { if (current) lastShown = current })
  const shown = $derived(current ?? (app && !app.plotData && !partitionError ? lastShown : null))
  const chartLoading = $derived(!!app?.chartPending && !partitionError)

  /** Download file name (without extension) describing the current view. */
  function fileBase(): string {
    const p = app!.params!
    return slug(['migrascope', themeLabel(app!.theme, 'en'), app!.series,
      p.facet === 'Total' ? '' : p.facet, p.drill1 ?? '', p.drill2 ?? '',
      p.geoUnitPrefix.at(-1) ?? (p.geoLevel === 'National' ? '' : p.geoLevel),
      p.granularity, p.displayAs === 'percent' ? 'percent' : '', `${p.years[0]}-${p.years[1]}`])
  }

  /** Download what the chart currently shows as CSV. */
  function exportCsv() {
    if (!app || !i18n || !app.plotData || !app.params) return
    const l = app.lang
    const data = app.plotData
    const hasNull = data.rows.some((r) => r.category === null)
    const columns = [...data.categoryOrder, ...(hasNull ? [null] : [])]
      .filter((c) => !hiddenCategories.has(categoryName(c)))
    const percent = app.params.displayAs === 'percent'
    const notes = [
      title + (percent ? (l === 'fr' ? ' (pourcentage du total)' : ' (percentage of total)') : ''),
      ...(partialNote ? [`* ${partialNote}`] : []),
      ...(suppressed ? [i18n.t('suppression_note', l)] : []),
      ...(yearEnd ? [i18n.t('year_end_note', l)] : []),
      ...(paired ? [i18n.t('gender_note', l)] : []),
      ...(spliced ? [i18n.t('splice_note', l)] : []),
      ...sourceTables.map((s) => `${l === 'fr' ? 'Source :' : 'Source:'} ${s!.agency}, "${s!.table_name}", ` +
        `${s!.url}${i18n!.t('citation_last_updated', l, s!.updated_at)} (${s!.dataset_url})`),
      `${l === 'fr' ? 'Téléchargé de MigraScope le' : 'Downloaded from MigraScope on'} ${new Date().toISOString().slice(0, 10)}${l === 'fr' ? ' :' : ':'} ${location.href}`
    ]
    const csv = buildCsv(data, {
      columns,
      header: categoryName,
      periodLabel: data.draws ? (l === 'fr' ? 'Date et ronde' : 'Date and draw') : l === 'fr' ? 'Période' : 'Period',
      percent,
      notes,
      groupLabel: (g) => i18n!.category(g, l),
      ungroupedLabel: i18n.t('gender_other', l)
    })
    downloadText(`${fileBase()}.csv`, csv)
  }

  let chartRef = $state<{ renderImage: (w: number, h: number) => Promise<string> }>()
  let exportingPng = $state(false)

  /** Download the chart as a 16:9 slide (PNG) with title, notes, sources and the app's address. */
  async function exportPng() {
    if (!app || !i18n || !app.params || !chartRef || exportingPng) return
    const l = app.lang
    const p = app.params
    const gran = i18n.t(({ Monthly: 'monthly', Quarterly: 'quarterly', Annual: 'annual', Draw: 'by_draw' } as Record<string, string>)[p.granularity], l)
    const years = p.years[0] === p.years[1] ? `${p.years[0]}` : `${p.years[0]}–${p.years[1]}`
    const subtitle = [`${gran}, ${years}`, ...(p.displayAs === 'percent' ? [i18n.t('percentage_total', l)] : [])].join(' · ')
    const agency = [...new Set(sourceTables.map((s) => s!.agency))].join(' / ')
    const sources = sourceTables.length
      ? i18n.t('citation_source', l) + agency +
        i18n.t((sourceTables[0]!.portal ?? 'open_canada') === 'open_canada' ? 'citation_portal' : 'citation_portal_statcan', l) +
        sourceTables.map((s) => `“${s!.table_name}”${i18n!.t('citation_last_updated', l, s!.updated_at)}`)
          .join(l === 'fr' ? ' ; ' : '; ') + '.'
      : ''
    // The suppression note only matters when the chart shows a Suppressed Residual.
    const residual = app.plotData?.rows.some((r) => r.category === 'Suppressed Residual') &&
      !hiddenCategories.has(i18n.category('Suppressed Residual', l))
    const notes = [...(partialNote ? [`* ${partialNote}`] : []),
      ...(yearEnd ? [i18n.t('year_end_note', l)] : []),
      ...(paired ? [i18n.t('gender_note', l)] : []),
      ...(residual ? [i18n.t('suppression_note', l)] : []), ...(spliced ? [i18n.t('splice_note', l)] : []),
      ...(sources ? [sources] : [])]
    const url = new URL('.', location.href).href.replace(/^https?:\/\//, '').replace(/\/$/, '')
    exportingPng = true
    try {
      const png = await renderSlide({ title, subtitle, notes, leadNote: !!partialNote, url },
                                    (w, h) => chartRef!.renderImage(w, h))
      downloadBlob(`${fileBase()}.png`, png)
    } finally {
      exportingPng = false
    }
  }
  $effect(() => {
    const onChange = () => (fullscreen = document.fullscreenElement === chartCard)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  })
  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen()
    else chartCard?.requestFullscreen?.()
  }

  // Keep the URL in step with the view, so it can be shared or bookmarked.
  $effect(() => {
    if (!app) return
    const hash = app.toHash()
    if (hash !== location.hash) history.replaceState(null, '', hash)
  })
  $effect(() => {
    const onHash = () => { if (app && location.hash !== app.toHash()) app.fromHash(location.hash) }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  })
  $effect(() => { if (app) document.documentElement.lang = app.lang })

  /**
   * The About page split at its #### headings: the text before the first
   * heading, then one section per heading. Each section's title spans the
   * page with a rule above it, and its own text flows in columns under it,
   * so a section's columns stay together beneath their title. Short
   * sections stay in one column rather than splitting a paragraph or two.
   */
  function aboutSections(html: string): { intro: string; sections: { id: string; title: string; html: string; multi: boolean }[] } {
    const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html')
    const root = doc.body.firstElementChild!
    let intro = ''
    const sections: { id: string; title: string; html: string; multi: boolean }[] = []
    for (const el of [...root.children]) {
      if (el.tagName === 'H4' || el.tagName === 'H3') {
        const title = el.textContent ?? ''
        sections.push({ id: `about-${slug([title]) || sections.length}`, title, html: '', multi: false })
      } else if (sections.length) {
        sections[sections.length - 1].html += el.outerHTML
      } else {
        intro += el.outerHTML
      }
    }
    for (const sec of sections) sec.multi = sec.html.replace(/<[^>]+>/g, '').length > 700
    return { intro, sections }
  }
  const about = $derived(app && i18n ? aboutSections(aboutHtml[app.lang] ?? '') : { intro: '', sections: [] })

  /** The section in view, highlighted in the contents rail. */
  let currentSection = $state('')
  /** The section a rail click is scrolling to: highlighted until the scroll ends, whatever passes by. */
  let scrollingTo: string | null = null
  function goToSection(id: string) {
    const el = document.getElementById(id)
    if (!el) return
    // scroll rather than set location.hash, which holds the app's view state
    scrollingTo = id
    currentSection = id
    window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 12, behavior: 'smooth' })
  }
  /** The last section whose title has reached the top of the window (at the page's end, the last one in view). */
  function trackSection() {
    if (scrollingTo) return
    const tops = about.sections.map((sec) => ({ id: sec.id, top: document.getElementById(sec.id)?.getBoundingClientRect().top ?? Infinity }))
    const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4
    const line = atEnd ? window.innerHeight * 0.8 : 120
    currentSection = tops.filter((t) => t.top <= line).at(-1)?.id ?? tops[0]?.id ?? ''
  }
  $effect(() => {
    if (app?.view !== 'about' || !about.sections.length) return
    let idle: ReturnType<typeof setTimeout> | undefined
    const onScroll = () => {
      clearTimeout(idle)
      // a rail click's smooth scroll is over once scrolling pauses; the clicked section stays highlighted
      idle = setTimeout(() => { if (scrollingTo) scrollingTo = null; else trackSection() }, 120)
      trackSection()
    }
    const raf = requestAnimationFrame(trackSection)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => { cancelAnimationFrame(raf); clearTimeout(idle); window.removeEventListener('scroll', onScroll) }
  })

  /**
   * The Note's first sentence when some plotted periods are incomplete, e.g.
   * "* Partial periods: 2026 covers January–July." - the asterisk matches the
   * one the chart draws above those bars. Stock
   * series show a single month's snapshot, so they name that month instead.
   */
  const partialNote = $derived.by(() => {
    if (!app || !app.partial.length) return ''
    const l = app.lang
    const month = (m: number) => new Intl.DateTimeFormat(l === 'fr' ? 'fr-CA' : 'en-CA', { month: 'long' })
      .format(new Date(2000, m - 1, 1))
    const stock = app.scope?.is_stock
    const parts = app.partial.map((p) => {
      if (!p.months) {
        return l === 'fr' ? `${p.period} ne comprend que les données publiées à ce jour` : `${p.period} includes only data published to date`
      }
      const [a, b] = p.months
      if (stock) {
        return l === 'fr' ? `${p.period} présente ${month(b)}, le dernier mois disponible` : `${p.period} shows ${month(b)}, the latest month available`
      }
      if (a === b) return l === 'fr' ? `${p.period} couvre ${month(a)} seulement` : `${p.period} covers ${month(a)} only`
      return l === 'fr' ? `${p.period} couvre ${month(a)} à ${month(b)}` : `${p.period} covers ${month(a)}–${month(b)}`
    })
    const lead = l === 'fr' ? 'Périodes partielles : ' : 'Partial periods: '
    return `${lead}${parts.join(l === 'fr' ? ' ; ' : '; ')}.`
  })

  /** Date of the latest Express Entry draw in draws.json (fetched after every draw, so later than dataThrough). */
  const lastDraw = $derived(app?.drawData?.draws.date.reduce((a, d) => (d > a ? d : a), '') || null)

  /** app.R: output$plot_title */
  const title = $derived.by(() => {
    if (!app || !i18n || !app.scope || !app.params) return ''
    const l = app.lang
    const parts = [themeLabel(app.theme, l), i18n.translate(app.series, 'series', l)]
    if (app.params.genderSub) parts.push(i18n.translate(app.catLevel.slice(GENDER_SUB_PREFIX.length), 'facet', l))
    else if (app.scope.facet !== 'Total' && !app.params.genderPairs) parts.push(i18n.translate(app.scope.facet, 'facet', l))
    if (app.params.genderPairs) parts.push(i18n.t('gender_by', l))
    if (app.params.drill1) parts.push(i18n.category(app.params.drill1, l))
    if (app.params.drill2) parts.push(i18n.category(app.params.drill2, l))
    let t = parts.join(' → ')
    if (app.params.geoUnitPrefix.length) t += ` — ${app.params.geoUnitPrefix[app.params.geoUnitPrefix.length - 1]}`
    // a draw-by-draw view shows each count as it was, with nothing to sum
    if (app.scope.is_stock && app.params?.granularity !== 'Draw') t += ` ${i18n.t('stock_suffix', l)}`
    return t
  })
</script>

{#if loadError}
  <main class="page"><p class="message" role="alert">Couldn’t load the data: {loadError}</p></main>
{:else if !app || !i18n}
  <main class="page"><p class="message" aria-live="polite">Loading…</p></main>
{:else}
  <Header {app} {i18n} />
  <main class="page">
    {#if app.view === 'about'}
      <article class="card about">
        <h1>{i18n.t('about_page_title', app.lang)}</h1>
        <!-- Rendered at build time from app/ABOUT*.md, which is part of this repo. -->
        <div class="about-layout">
          <nav class="about-rail" aria-label={app.lang === 'fr' ? 'Sommaire' : 'Contents'}>
            <p class="rail-title">{app.lang === 'fr' ? 'Sommaire' : 'Contents'}</p>
            <ul>
              {#each about.sections as sec (sec.id)}
                <li><button type="button" aria-current={currentSection === sec.id ? 'true' : undefined}
                            onclick={() => goToSection(sec.id)}>{sec.title}</button></li>
              {/each}
            </ul>
          </nav>
          <div class="about-body">
            <div class="about-text">{@html about.intro}</div>
            {#each about.sections as sec (sec.id)}
              <section class="about-section" id={sec.id} aria-labelledby={`${sec.id}-h`}>
                <h2 id={`${sec.id}-h`}>{sec.title}</h2>
                <div class="about-text" class:multi={sec.multi}>{@html sec.html}</div>
              </section>
            {/each}
        {#if app.meta.dataPulled}
          <p class="pulled">
            {#if app.lang === 'fr'}
              Données téléchargées du Portail du gouvernement ouvert le <strong>{formatDate(app.meta.dataPulled, 'fr')}</strong>;
              elles couvrent la période jusqu’à <strong>{formatMonth(app.meta.dataThrough, 'fr')}</strong>.
              {#if lastDraw}Les rondes d’invitations d’Entrée express vont jusqu’à celle du <strong>{formatDate(lastDraw, 'fr')}</strong>.{/if}
            {:else}
              Data last pulled from the Open Government Portal on <strong>{formatDate(app.meta.dataPulled, 'en')}</strong>,
              covering up to <strong>{formatMonth(app.meta.dataThrough, 'en')}</strong>.
              {#if lastDraw}Express Entry rounds of invitations run to the draw of <strong>{formatDate(lastDraw, 'en')}</strong>.{/if}
            {/if}
          </p>
        {/if}
          </div>
        </div>
      </article>
    {:else}
      <Controls {app} {i18n} />
      <section class="card chart-card" class:fullscreen aria-labelledby="chart-title" bind:this={chartCard}>
        <div class="chart-head">
          <h1 id="chart-title">{title}</h1>
          <div class="chart-actions">
          {#if app.scoreDrawView && app.plotData?.rows.length}
            <div class="segmented" role="group" aria-label={app.lang === 'fr' ? 'Présentation' : 'Chart style'}>
              <button type="button" aria-pressed={app.drawStyle === 'dots'} onclick={() => (app!.drawStyle = 'dots')}>
                {app.lang === 'fr' ? 'Points' : 'Dots'}</button>
              <button type="button" aria-pressed={app.drawStyle === 'bars'} onclick={() => (app!.drawStyle = 'bars')}>
                {app.lang === 'fr' ? 'Barres empilées' : 'Stacked bars'}</button>
            </div>
          {/if}
          {#if app.plotData?.rows.length}
            <button type="button" class="icon-button" onclick={exportCsv}
                    aria-label={app.lang === 'fr' ? 'Télécharger les données affichées (CSV)' : 'Download the data shown (CSV)'}
                    title={app.lang === 'fr' ? 'Télécharger les données affichées (CSV)' : 'Download the data shown (CSV)'}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 4v12" /><path d="m7 11 5 5 5-5" /><path d="M5 20h14" />
              </svg>
            </button>
          {/if}
          {#if app.plotData?.rows.length}
            <button type="button" class="icon-button" onclick={exportPng} disabled={exportingPng}
                    aria-label={app.lang === 'fr' ? 'Télécharger le graphique en diapositive 16:9 (PNG)' : 'Download the chart as a 16:9 slide (PNG)'}
                    title={app.lang === 'fr' ? 'Télécharger le graphique en diapositive 16:9 (PNG)' : 'Download the chart as a 16:9 slide (PNG)'}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
              </svg>
            </button>
          {/if}
          {#if document.fullscreenEnabled}
            <button type="button" class="icon-button" onclick={toggleFullscreen}
                    aria-label={fullscreen ? (app.lang === 'fr' ? 'Quitter le plein écran' : 'Exit full screen')
                                           : (app.lang === 'fr' ? 'Plein écran' : 'Full screen')}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                {#if fullscreen}<path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" />
                {:else}<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />{/if}
              </svg>
            </button>
          {/if}
          </div>
        </div>
        {#if partitionError}
          <p class="message chart-slot" role="alert">{partitionError}</p>
        {:else if shown && Chart}
          <div class="chart-wrap" class:loading={chartLoading} aria-busy={chartLoading}>
            <Chart data={shown.data} lang={app.lang} {i18n} granularity={shown.granularity}
                   percent={shown.percent} partial={shown.partial}
                   bind:hidden={hiddenCategories} {nullLabel} line={shown.line} drawMode={shown.drawMode}
                   bind:this={chartRef} />
            <span class="sweep" aria-hidden="true"></span>
          </div>
        {:else if !app.plotData || shown}
          <!-- first load: a faint chart shape until the data and the charting code have both arrived -->
          <div class="chart-slot ghost" aria-busy="true">
            <span class="sweep" aria-hidden="true"></span>
            {#each [38, 46, 52, 49, 58, 64, 61, 70, 76, 72, 84, 90] as h, i (i)}
              <span class="ghost-bar" style:height="{h}%"></span>
            {/each}
            <span class="visually-hidden" aria-live="polite">{app.lang === 'fr' ? 'Chargement des données…' : 'Loading data…'}</span>
          </div>
        {:else}
          <p class="message chart-slot">{i18n.t('no_data', app.lang)}</p>
        {/if}
        {#if shown && chartLoading}
          <span class="visually-hidden" aria-live="polite">{app.lang === 'fr' ? 'Chargement des données…' : 'Loading data…'}</span>
        {/if}
        <p class="note">
          {#if partialNote}<strong class="partial-note"><span class="partial-mark" aria-hidden="true">*</span>{partialNote}</strong>{/if}
          {#if yearEnd}<span class="year-end-note">{i18n.t('year_end_note', app.lang)}</span>{/if}
          {#if paired}<span class="year-end-note">{i18n.t('gender_note', app.lang)}</span>{/if}
          {#if suppressed}{i18n.t('suppression_note', app.lang)}{/if}
          {#if spliced}{i18n.t('splice_note', app.lang)}{/if}
        </p>
        <Citation viewIds={app.sourceIds.view} seriesIds={app.sourceIds.series} sources={app.meta.sources}
                  lang={app.lang} {i18n} />
      </section>
    {/if}
  </main>
{/if}

<style>
  .page { max-width: 1440px; margin: 0 auto; padding: 12px 20px 32px; display: flex; flex-direction: column; gap: 12px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px 16px; }
  .chart-card { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .chart-card h1 { margin: 0; font-size: 18px; line-height: 1.3; }
  .chart-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
  .icon-button {
    flex: none; width: 32px; height: 32px; border: 1px solid var(--border-strong); border-radius: 7px;
    background: var(--surface); color: var(--ink-2); display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
  }
  .chart-actions { display: flex; gap: 6px; flex: none; align-items: center; }
  /* the dots/bars toggle (as the Controls' segmented buttons) */
  .segmented { display: inline-flex; border: 1px solid var(--border-strong); border-radius: 7px; overflow: hidden; margin-right: 4px; }
  .segmented button {
    border: 0; background: var(--surface); color: var(--ink-2); padding: 0 10px; height: 30px; font: inherit; font-size: 13px; cursor: pointer;
  }
  .segmented button + button { border-left: 1px solid var(--border-strong); }
  .segmented button[aria-pressed='true'] { background: var(--primary); color: #fff; }
  .icon-button:hover { background: var(--primary-tint); color: var(--primary); }
  .chart-card.fullscreen { border-radius: 0; overflow: auto; }
  .message { margin: 0; padding: 48px 0; text-align: center; color: var(--ink-3); }
  .year-end-note { display: block; margin-bottom: 2px; }
  .partial-note { display: block; font-weight: 600; color: var(--ink); margin-bottom: 2px; }
  .partial-mark { font-size: 15px; font-weight: 700; margin-right: 4px; }
  .note { margin: 0; font-weight: 400; font-size: 12px; line-height: 1.35; color: var(--ink-2); }
  /* Fills the window below the header; text flows into a second column once there's room for two readable ones. */
  .about { min-height: calc(100vh - 88px); line-height: 1.4; }
  .about h1 { margin: 0 0 12px; font-size: 24px; }
  /* A contents rail beside the text; it stays in view while the page scrolls. */
  .about-layout { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: 32px; align-items: start; }
  .about-rail { position: sticky; top: 16px; font-size: 14px; }
  .rail-title { margin: 0 0 6px; font-size: 12px; font-weight: 600; color: var(--ink-3); text-transform: uppercase; letter-spacing: 0.04em; }
  .about-rail ul { list-style: none; margin: 0; padding: 0; border-left: 2px solid var(--border); }
  .about-rail button {
    display: block; width: 100%; text-align: left; border: 0; background: transparent; cursor: pointer;
    padding: 5px 10px; margin-left: -2px; border-left: 2px solid transparent; color: var(--ink-2); font: inherit; line-height: 1.3;
  }
  .about-rail button:hover { color: var(--primary); background: var(--primary-tint); }
  .about-rail button[aria-current='true'] { color: var(--primary); border-left-color: var(--primary); font-weight: 600; }
  /* Each section: a full-width title with a rule above, then its own text, in columns when it's long. */
  .about-section { border-top: 1px solid var(--border); margin-top: 20px; padding-top: 14px; scroll-margin-top: 16px; }
  .about-section h2 { font-family: var(--font-display); font-weight: 400; font-size: 20px; line-height: 1.25; margin: 0 0 8px; }
  .about-text.multi { columns: 2 30em; column-gap: 40px; column-rule: 1px solid var(--border); }
  .about-text :global(:first-child) { margin-top: 0; }
  .about-text :global(li), .about-text :global(p) { break-inside: avoid; }
  .about-text :global(p) { margin: 0 0 0.6em; }
  .about-text :global(ul) { margin: 0 0 0.6em; padding-left: 1.2em; }
  .about-text :global(li) { margin-bottom: 0.25em; }
  .pulled { margin: 24px 0 0; padding-top: 14px; border-top: 1px solid var(--border); font-size: 14px; color: var(--ink-2); }
  @media (max-width: 900px) {
    /* the rail becomes a wrapped list of links above the text */
    .about-layout { grid-template-columns: minmax(0, 1fr); gap: 12px; }
    .about-rail { position: static; }
    .about-rail ul { display: flex; flex-wrap: wrap; gap: 4px; border-left: 0; }
    .about-rail button { border: 1px solid var(--border); border-radius: 6px; margin: 0; padding: 4px 8px; }
    .about-rail button[aria-current='true'] { border-color: var(--primary); }
  }
  @media (max-width: 640px) { .page { padding: 16px 12px 32px; } .card { padding: 16px; } }
  /* a message in the chart's place takes the chart's height (Chart.svelte .chart), so nothing below jumps when the chart arrives */
  .chart-slot { height: clamp(250px, calc(100vh - 400px), 560px); margin: 0; padding: 0; display: flex; align-items: center; justify-content: center; }
  /* Loading: the old chart dims (after a beat, so quick swaps don't flicker) and a bar sweeps across its top. */
  .chart-wrap, .ghost { position: relative; }
  .chart-wrap :global(.chart) { transition: opacity 200ms ease 150ms; }
  .chart-wrap.loading :global(.chart) { opacity: 0.4; pointer-events: none; }
  .sweep { position: absolute; top: 0; left: 0; right: 0; height: 3px; overflow: hidden; opacity: 0; transition: opacity 150ms ease 150ms; pointer-events: none; }
  .loading .sweep, .ghost .sweep { opacity: 1; }
  .sweep::after { content: ''; position: absolute; top: 0; bottom: 0; width: 35%; border-radius: 2px; background: var(--primary); animation: sweep 1.1s ease-in-out infinite; }
  @keyframes sweep { from { left: -35%; } to { left: 100%; } }
  .ghost { align-items: flex-end; gap: 2.5%; padding: 28px 16px 24px 56px; box-sizing: border-box; border-bottom: 1px solid #E6EAEE; }
  .ghost-bar { flex: 1; max-width: 48px; border-radius: 3px 3px 0 0; background: #EEF1F5; }
  @media (prefers-reduced-motion: reduce) {
    .chart-wrap :global(.chart) { transition: none; }
    .sweep::after { animation: none; left: 0; width: 100%; opacity: 0.5; }
  }
</style>
