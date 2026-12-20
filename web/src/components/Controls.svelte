<script lang="ts">
  // The explorer's inputs, laid out as a sentence ("Show <theme> <series>
  // broken down by <facet> in <place>") with the remaining options below.
  // Every control is a native <select>/<button>, so keyboard and screen-reader
  // support come for free; the state rules live in Explorer, not here.
  import { GEO_LEVELS, GRANULARITIES, type Explorer, type GeoLevel } from '../lib/state.svelte'
  import { THEMES, type I18n } from '../lib/i18n'
  import type { Granularity } from '../query/plotData'
  import { GENDER_SUB_PREFIX } from '../query/constants'

  let { app, i18n }: { app: Explorer; i18n: I18n } = $props()

  const l = $derived(app.lang)
  const geoLabelKey: Record<GeoLevel, string> = {
    national: 'national', PT: 'province_territory', CMA: 'cma', CD: 'cd', CSD: 'csd'
  }
  const granKey: Record<Granularity, string> = { Monthly: 'monthly', Quarterly: 'quarterly', Annual: 'annual', Draw: 'by_draw' }
  // "By draw" only appears for series plotted draw by draw (Express Entry rounds).
  // coarsest first: Annual, Quarterly, Monthly (and By draw, first, for Express Entry rounds)
  const granButtons = $derived<Granularity[]>(
    [...(app.granularityChoices.includes('Draw') ? [...GRANULARITIES, 'Draw' as const] : GRANULARITIES)].reverse())
  const yearOptions = $derived(app.scope
    ? Array.from({ length: app.yearBounds[1] - app.yearBounds[0] + 1 }, (_, i) => app.yearBounds[0] + i)
    : [])
  const themes = $derived(THEMES.filter((t) => app.meta.summary.some((r) => r.theme === t.id)))
  const unavailable = $derived(GEO_LEVELS.filter((g) => !app.geoAvailable.has(g)))
  const TOP_N_CHOICES = Array.from({ length: 14 }, (_, i) => i + 2) // 2-15, as in the R app

  // On phones the options below the sentence fold behind one button, so the
  // chart is on the first screen; the button names the current choices.
  let optionsOpen = $state(false)
  const optionsSummary = $derived([
    i18n.t(app.geoLevel === 'PT' ? 'province_territory_short' : geoLabelKey[app.geoLevel], l),
    i18n.t(granKey[app.granularity], l),
    ...(app.gender === 'by' && app.genderAvailable ? [i18n.t('gender_by', l)] : []),
    ...(app.displayAs === 'percent' && app.percentAllowed ? ['%'] : []),
    `${app.years[0]}–${app.years[1]}`
  ].join(' · '))
</script>

<section class="card" aria-label={l === 'fr' ? 'Paramètres du graphique' : 'Chart settings'}>
  <p class="sentence">
    <span class="word">{l === 'fr' ? 'Afficher' : 'Show'}</span>
    <select class="pill" aria-label={i18n.t('theme_label', l)} value={app.theme}
            onchange={(e) => app.setTheme(e.currentTarget.value)}>
      {#each themes as t (t.id)}<option value={t.id}>{t[l]}</option>{/each}
    </select>
    <select class="pill" aria-label={i18n.t('series_label', l)} value={app.series}
            onchange={(e) => app.setSeries(e.currentTarget.value)}>
      {#each app.seriesOptions as s (s)}<option value={s}>{i18n.translate(s || '(unnamed series)', 'series', l)}</option>{/each}
    </select>

    {#if app.showBreakdown && app.catChoices.length > 1}
      <span class="word">{l === 'fr' ? 'réparti par' : 'broken down by'}</span>
      <select class="pill" aria-label={i18n.t('breakdown_label', l)} value={app.catLevel}
              onchange={(e) => app.setCatLevel(e.currentTarget.value)}>
        {#each app.catChoices as c (c)}
          <option value={c}>{c === 'none' ? i18n.t('none_choice', l)
            : i18n.translate(c.startsWith(GENDER_SUB_PREFIX) ? c.slice(GENDER_SUB_PREFIX.length) : c, 'facet', l)}</option>
        {/each}
      </select>
      {#if app.drill1Needed}
        <span class="word" aria-hidden="true">›</span>
        <select class="pill" aria-label={i18n.t('drill1_label', l)} value={app.drill1}
                onchange={(e) => app.setDrill1(e.currentTarget.value)}>
          <option value="none">{i18n.t('drill_all_choice', l)}</option>
          {#each app.drill1Values as v (v)}<option value={v}>{i18n.category(v, l)}</option>{/each}
        </select>
        {#if app.drill2Needed}
          <span class="word" aria-hidden="true">›</span>
          <select class="pill" aria-label={i18n.t('drill2_label', l)} value={app.drill2}
                  onchange={(e) => app.setDrill2(e.currentTarget.value)}>
            <option value="none">{i18n.t('drill_all_of', l, i18n.category(app.drill1, l))}</option>
            {#each app.drill2Values as v (v)}<option value={v}>{i18n.category(v, l)}</option>{/each}
          </select>
        {/if}
      {/if}
    {/if}

    {#if app.showGeoUnit}
      <span class="word">{l === 'fr' ? 'dans' : 'in'}</span>
      <select class="pill" aria-label={i18n.t('geo_unit_label', l)} value={app.geoUnit}
              onchange={(e) => app.setGeoUnit(e.currentTarget.value)}>
        {#each app.geoUnitChoices.values as v, i (v)}
          <option value={v}>{v === 'All' ? i18n.t('all_choice', l) : app.geoUnitChoices.labels[i]}</option>
        {/each}
      </select>
    {/if}
  </p>

  <button type="button" class="options-toggle" aria-expanded={optionsOpen} aria-controls="chart-options"
          onclick={() => (optionsOpen = !optionsOpen)}>
    <span class="options-word">Options</span>
    <span class="options-summary">{optionsSummary}</span>
  </button>
  <div class="options" id="chart-options" class:closed={!optionsOpen}>
    <div class="group" role="group" aria-labelledby="lbl-geo">
      <span class="label" id="lbl-geo">{i18n.t('geo_agg_label', l)}</span>
      <div class="segmented">
        {#each GEO_LEVELS as g (g)}
          <button type="button" aria-pressed={app.geoLevel === g} disabled={!app.geoAvailable.has(g)}
                  aria-label={g === 'PT' ? i18n.t(geoLabelKey[g], l) : undefined}
                  title={!app.geoAvailable.has(g) ? i18n.t('geo_not_available', l) : g === 'PT' ? i18n.t(geoLabelKey[g], l) : undefined}
                  onclick={() => app.setGeoLevel(g)}>{i18n.t(g === 'PT' ? 'province_territory_short' : geoLabelKey[g], l)}</button>
        {/each}
      </div>
      {#if unavailable.length}
        <span class="hint">{unavailable.map((g) => i18n.t(geoLabelKey[g], l)).join(', ')}: {i18n.t('geo_not_available', l).toLowerCase()}</span>
      {/if}
    </div>

    <div class="group" role="group" aria-labelledby="lbl-gran">
      <span class="label" id="lbl-gran">{i18n.t('granularity_label', l)}</span>
      <div class="segmented">
        <!-- All three shown; those finer than the series is published at are greyed out, like geography. -->
        {#each granButtons as g (g)}
          <button type="button" aria-pressed={app.granularity === g} disabled={!app.granularityChoices.includes(g)}
                  title={!app.granularityChoices.includes(g) ? i18n.t('geo_not_available', l) : undefined}
                  onclick={() => (app.granularity = g)}>
            {i18n.t(granKey[g], l)}
          </button>
        {/each}
      </div>
    </div>

    {#if app.showGender}
      <div class="group" role="group" aria-labelledby="lbl-gender">
        <span class="label" id="lbl-gender">{i18n.t('gender_label', l)}</span>
        <div class="segmented">
          <button type="button" aria-pressed={!app.genderBy} onclick={() => (app.gender = 'total')}>
            {i18n.t('gender_total', l)}</button>
          <button type="button" aria-pressed={app.genderBy} disabled={!app.genderAvailable}
                  title={!app.genderAvailable ? i18n.t('gender_not_available', l) : undefined}
                  onclick={() => (app.gender = 'by')}>{i18n.t('gender_by', l)}</button>
        </div>
        {#if !app.genderAvailable}<span class="hint">{i18n.t('gender_not_available', l)}</span>{/if}
      </div>
    {/if}

    <div class="group" role="group" aria-labelledby="lbl-display">
      <span class="label" id="lbl-display">{i18n.t('display_as_label', l)}</span>
      <div class="segmented">
        <button type="button" aria-pressed={app.displayAs === 'absolute'} onclick={() => (app.displayAs = 'absolute')}
                aria-label={i18n.t('absolute_values', l)} title={i18n.t('absolute_values', l)}>
          {i18n.t('absolute_short', l)}
        </button>
        <button type="button" aria-pressed={app.displayAs === 'percent'} disabled={!app.percentAllowed}
                aria-label={i18n.t('percentage_total', l)} title={i18n.t('percentage_total', l)}
                onclick={() => (app.displayAs = 'percent')}>{i18n.t('percent_short', l)}</button>
      </div>
    </div>

    <div class="group">
      <span class="label" id="lbl-years">{i18n.t('year_range_label', l)}</span>
      <div class="years">
        <select aria-label={l === 'fr' ? 'Première année' : 'First year'} value={app.plotYears[0]}
                onchange={(e) => app.setYears(Number(e.currentTarget.value), app.plotYears[1])}>
          {#each yearOptions as y (y)}<option value={y}>{y}</option>{/each}
        </select>
        <span class="arrow" aria-hidden="true">→</span>
        <select aria-label={l === 'fr' ? 'Dernière année' : 'Last year'} value={app.plotYears[1]}
                onchange={(e) => app.setYears(app.plotYears[0], Number(e.currentTarget.value))}>
          {#each yearOptions as y (y)}<option value={y}>{y}</option>{/each}
        </select>
      </div>
    </div>

    <label class="group">
      <span class="label">{i18n.t('top_n_label', l)}</span>
      <select class="top-n" value={app.topN} onchange={(e) => (app.topN = Number(e.currentTarget.value))}
              disabled={app.scope?.measure === 'level'}
              title={app.scope?.measure === 'level' ? i18n.t('geo_not_available', l) : undefined}>
        {#each TOP_N_CHOICES as n (n)}<option value={n}>{n}</option>{/each}
      </select>
    </label>
  </div>
</section>

<style>
  .card {
    background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
    padding: 12px 16px; display: flex; flex-direction: column; gap: 10px;
  }
  .sentence {
    margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px;
    font-size: 16px; line-height: 1.4;
  }
  .word { color: var(--ink-2); }
  .pill {
    appearance: none; border: 0; border-radius: 7px; max-width: 100%;
    background: var(--primary-tint) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%232348C4' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 8px center / 14px;
    color: var(--primary); font-weight: 600; font-size: 15px;
    padding: 3px 28px 3px 10px; cursor: pointer; text-overflow: ellipsis;
  }
  .pill:hover { background-color: #dde5ff; }
  .options {
    display: flex; flex-wrap: wrap; gap: 8px 18px; align-items: flex-start;
    border-top: 1px solid var(--border); padding-top: 10px; font-size: 13px;
  }
  .group { display: flex; flex-direction: column; gap: 3px; }
  .label { color: var(--ink-3); font-weight: 600; font-size: 12px; max-width: 220px; line-height: 1.3; }
  .hint { color: var(--ink-3); font-weight: 400; font-size: 11px; max-width: 360px; }
  /* a hint under a button group wraps to the buttons' width rather than widening its column */
  .group[role='group'] > .hint { width: 0; min-width: 100%; }
  /* align-self: as wide as its buttons, not stretched to a longer hint below it */
  .segmented { display: flex; flex-wrap: wrap; align-self: flex-start; border: 1px solid var(--border-strong); border-radius: 7px; overflow: hidden; }
  .segmented button {
    border: 0; border-left: 1px solid var(--border-strong); background: var(--surface);
    padding: 4px 9px; cursor: pointer; min-height: 30px;
  }
  .segmented button:first-child { border-left: 0; }
  .segmented button[aria-pressed='true'] { background: var(--primary); color: #fff; font-weight: 600; }
  .segmented button:disabled { color: #8A93A2; background: #F4F2EE; cursor: not-allowed; }
  .years { display: flex; align-items: center; gap: 6px; }
  .top-n { align-self: flex-start; }
  .arrow { color: var(--ink-3); }
  .years select, .group select {
    border: 1px solid var(--border-strong); border-radius: 7px; padding: 3px 6px; background: var(--surface); min-height: 30px;
  }
  .options-toggle { display: none; }
  @media (max-width: 600px) {
    /* the sentence's selects fill their rows, so a short word like "in" doesn't sit alone */
    .sentence .pill { flex: 1 1 auto; min-width: 0; }
    .options-toggle {
      display: flex; align-items: center; gap: 8px; width: 100%; min-height: 40px; padding: 6px 10px;
      border: 1px solid var(--border-strong); border-radius: 7px; background: var(--surface); cursor: pointer;
      text-align: left; font-size: 13px;
    }
    .options-toggle::after {
      content: ''; margin-left: auto; flex: none; width: 8px; height: 8px;
      border-right: 2px solid var(--ink-2); border-bottom: 2px solid var(--ink-2);
      transform: translateY(-2px) rotate(45deg); transition: transform 0.15s;
    }
    .options-toggle[aria-expanded='true']::after { transform: translateY(2px) rotate(-135deg); }
    .options-word { font-weight: 600; color: var(--ink); }
    .options-summary { color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .options.closed { display: none; }
  }
  @media (max-width: 640px) {
    .card { padding: 12px; }
    /* Larger touch targets on phones. */
    .segmented button, .years select, .group select { min-height: 40px; }
  }
</style>
