# Canadian Immigration Statistics

Pulls IRCC's monthly "Open Data" cumulative update tables (permanent and temporary migrant admissions) and IRB refugee-decision tables from open.canada.ca, loads them into DuckDB, and publishes them through MigraScope, a static web app (`web/`) with a longitudinal bar chart per series.

## Datasets tracked

IRCC "Monthly Update" datasets (`R/ingest_utils.R`, `ircc_datasets`):

| Slug | CKAN dataset |
|----|----|
| `temporary_workers` | [Temporary Residents: TFWP and IMP Work Permit Holders](https://open.canada.ca/data/en/dataset/360024f2-17e9-4558-bfc1-3616485d65b9) |
| `asylum_claimants` | [Asylum Claimants](https://open.canada.ca/data/en/dataset/b6cbcf4d-f763-4924-a2fb-8cc4a06e3de4) |
| `study_permit_holders` | [Temporary Residents: Study Permit Holders](https://open.canada.ca/data/en/dataset/90115b00-f9b8-49e8-afa3-b4cff8facaee) |
| `tr_to_pr_transition` | [Transition from Temporary Resident to Permanent Resident Status](https://open.canada.ca/data/en/dataset/1b026aab-edb3-4d5d-8231-270a09ed4e82) |
| `permanent_residents` | [Permanent Residents](https://open.canada.ca/data/en/dataset/f7e5498e-0ad8-4417-85c9-9b8aff9b9eda) |

Immigration and Refugee Board (IRB) datasets (`R/ingest_utils.R`, `irb_datasets`) - a different organization and a different resource-publishing convention (see below):

| Slug | CKAN dataset |
|----|----|
| `rpd_decisions` | [Refugee Protection Division (RPD) Decisions](https://open.canada.ca/data/en/dataset/6e47f705-71ed-41f0-8fd5-d1a8508a3b63) |
| `rpd_1997_2021` | [Open Dataset Request 833195 - RPD decisions from 1997-2021 by outcome and province of claimant](https://open.canada.ca/data/en/dataset/bf181c11-8c67-4b98-a002-c0f016b2e43c) |

## How it works

0.  **`data-raw/00_discover_datasets.R`** *(optional, read-only)* — queries CKAN's `package_search` API for every "... – Monthly IRCC Updates" dataset under the IRCC/CIC organization (the same catalogue behind [the HTML search page](https://search.open.canada.ca/opendata/?owner_org=cic&search_text=IRCC+Monthly+Updates), queried directly rather than scraped) and writes `data-raw/discovered_datasets.csv`. It flags any active dataset not yet listed in `ircc_datasets` (`R/ingest_utils.R`) - as of writing that's Afghan Refugees (Permanent Resident Admissions), Express Entry Permanent Residents, Express Entry-Invited Candidates, and Operational Processing. These are IRCC "Monthly Update" datasets but outside this project's scope (general permanent/temporary admission counts); add a dataset's id to `ircc_datasets` if you decide it belongs here. This step never changes what gets downloaded on its own.

1.  **`data-raw/01_build_manifest.R`** — queries the CKAN `package_show` API for each dataset above and writes `data-raw/manifest.csv`: one row per distinct data table.

    - For IRCC datasets: where the same table is published in both Excel and CSV, the Excel version is kept (the CSV twins have some values rounded or suppressed to protect privacy; the Excel exports don't). French-language resources and non-data HTML resources (documentation landing pages) are dropped. Where a table is genuinely only published as CSV (or `.xls`), that's what's kept.
    - For `rpd_decisions`: IRB republishes the *same* cumulative table under a newly dated resource each quarter (e.g. "... 2025 Q4", "... 2026 Q1") instead of updating one stable URL, so the manifest picks out only the latest quarter's English resource (`build_rpd_decisions_manifest()` in `R/ingest_utils.R`) rather than deduping by name. Its Data Dictionary resource is kept too but flagged as documentation (see step 3) - as of writing its URL on canada.ca is dead (404); it's non-essential since the table's columns are already plain English.
    - For `rpd_1997_2021`: a one-off historical extract, handled the same way as an IRCC ad-hoc table (single static resource, EN + XLSX preferred).

2.  **`data-raw/02_download_data.R`** — reads the manifest and downloads every file into `data-raw/downloads/<dataset>/`, named `<resource_id>__<table-name-slug>.<ext>`. Before touching the network, each resource's CKAN `metadata_modified` timestamp (`last_modified_ckan` in the manifest) is compared against the value recorded the last time it was successfully downloaded; if unchanged and the local file still exists, the download is skipped entirely (`skipped_unchanged`). Otherwise the file is fetched and hash-compared against the existing copy as a second safety net. A summary is written to `data-raw/download_log.csv` (status: `new` / `updated` / `unchanged` / `skipped_unchanged` / `error`).

3.  **`data-raw/03_process_tables.R`** — turns every downloaded raw file into tidy long + wide CSVs under `data/processed/<dataset>/`. Three source shapes are handled (see `R/process_utils.R`):

    - **IRCC flat CSVs** are already one row per (year, quarter, month, ...dimensions) with a `TOTAL` value column and parallel `FR_` columns - these just get the French columns dropped and the period parsed.
    - **IRCC pivot Excel workbooks** (most `.xlsx`/`.xls` files, sometimes several sheets each) have a title row, 1-3 header rows encoding a Year / Quarter / Month hierarchy across columns, and 1-4 leading row-header columns encoding a nested row category (e.g. Province \> Immigration Category \> Group \> Component) where a subtotal row is written as a *trailing* footer for the detail rows above it (e.g. "Ontario Total" closes out the block, it doesn't introduce it). Each sheet is parsed into its own table.
    - **IRB tables** (`rpd_decisions`, `rpd_1997_2021`) are much simpler: a single header row of plain English column names, one row per category x Year already, annual granularity only (no quarter/month). The Data Dictionary resource is skipped here (status `docs` in the log) since it isn't a data table.

    All three shapes produce a common tidy schema: one row per (row-category combination x period), with `level_1..level_k` for IRCC pivot tables (the reconstructed nested row category, "Total" suffixes stripped) or plain named dimension columns for flat/IRB tables, `is_row_subtotal` and `is_period_subtotal` flags (so you can filter out subtotal rows/columns to avoid double-counting), `value` (numeric, `NA` when suppressed), and a `suppressed` flag for the "--" code both IRCC and IRB use (values between 0 and 5, withheld to prevent identification). The wide CSV is the same table pivoted so each period is its own column. A summary is written to `data-raw/process_log.csv`.

4.  **`data-raw/04_validate_tables.R`** — runs internal-consistency checks (see `R/validate_utils.R`) against every tidy long table: column-wise (do a row's own months sum to its quarter total, quarters to its year total?) and row-wise (do a nested pivot table's detail rows sum to their subtotal, and subtotals to the grand total?). Both account for IRCC/IRB's rounding-to-5 and "--" suppression with a tolerance band rather than requiring exact equality. Results go to `data-raw/validation_{period,row}_results.{csv,rds}`. This step also detects and reclassifies "stock"-type tables (e.g. "with a valid permit" snapshots, where months aren't additive) so they don't show up as false-positive anomalies - see `reports/data_quality_report.qmd` for the full methodology and findings.

5.  **`reports/data_quality_report.qmd`** — a Quarto report summarizing the validation results: overall pass/anomaly/not-checkable rates, the tables with the most flagged anomalies, the largest distinct anomalies, and a writeup of two patterns found by tracing anomalies back to their source spreadsheets (non-additive "stock" tables, and a couple of sheets that append a second, differently-grouped breakdown below the main table). Render with:

    ``` sh
    quarto render reports/data_quality_report.qmd --to pdf
    ```

6.  **`data-raw/05_build_duckdb.R`** — normalizes every processed long table (see `R/duckdb_utils.R`) into one shared schema and loads it into `app/data/immigration.duckdb`, the app's data source (written straight into the app's own `data/` directory - see "Layout" below for why):

    - A `facts` table with `level_1..level_5` (padded with `NA` past a table's actual depth), `row_level`, `is_row_subtotal`, and the same period/value columns as the processed CSVs - both source shapes (IRCC pivot tables and flat/IRB tables) end up in this one shape, so the app doesn't need per-table special-casing.
    - A `catalog` table, one row per source table, recording what its `level_1..level_5` actually mean (real dimension names for flat tables; a best-effort guess parsed from the table title for pivot tables, e.g. "... by Province/Territory and Immigration Category" → `("Province/Territory", "Immigration Category")`), which temporal granularities it has data for, its year range, and whether it's a "stock" table (same detection as `reclassify_stock_tables()`).
    - `rpd_decisions` (2013-2026, by country of persecution) and `rpd_1997_2021` (1997-2021, by province of residence) are both normalized individually as usual (so their own geography breakdowns stay browsable) *and* relabeled from their own `rpd_decisions`/ `rpd_1997_2021` datasets into one shared "Refugees" theme, alongside a third, synthetic table that combines them into a single continuous 1997-2026 series (`R/duckdb_utils.R::build_refugees_table()`). The two source tables' row dimensions differ in kind (country vs. province), so that third table keeps only what both share: Outcome (Positive/Negative → Accepted/Rejected, matching `rpd_1997_2021`'s vocabulary) by year. For the overlapping years (2013-2021) the two sources' outcome totals don't match exactly - `rpd_decisions`' much finer country-level breakdown suppresses more small cells, understating its totals by a few percent up to \~30% for some year/outcome pairs (see `data-raw/refugees_merge_overlap_check.csv` after running this step) - so the combined table uses `rpd_1997_2021` (fewer suppressed cells) through 2021 and `rpd_decisions` from 2022 on, never both for the same year. All three tables show up as separate "Data table" choices under the Refugees theme.
    - Also copies `data-raw/manifest.csv` to `app/data/source_manifest.csv`
      - the app's source-citation feature (below) reads that copy rather than reaching into `data-raw/` at runtime, keeping `app/` self-contained.

7.  **`data-raw/06_build_label_lookups.R`** — (re)generates `app/data/label_overrides.xlsx`, one hand-editable Excel Table covering both overrides: one row per `table_id` (a `Series (custom)` cell, overriding `derive_series_label()`'s guess for that one table) plus one additional row per non-geographic breakdown level that table has (a `Breakdown item (custom)` cell, keyed by `(table_id, Breakdown item (auto))` so the *same* raw label can be corrected differently in different tables - not one global rename). Also includes a read-only `Source table title` column (the same full citation title `07` computes) so an editor can tell which real source table an opaque `table_id` corresponds to. Unlike the old two-file version, this script doesn't just write an editable reference file - it **bakes** the resolved (custom-if-present-else-auto) values straight into `app/data/immigration.duckdb`'s `catalog` table (a `series_label` column, and the corrected `level_N_label` cell(s)), so corrections are applied at database-creation time. Hand edits survive a re-run (matched by `table_id` / `(table_id, Breakdown item (auto))` respectively). Must run after `05_build_duckdb.R`, not standalone - see the script's header comment.

8.  **`data-raw/07_build_series_reference.R`** — (re)generates `reports/series_reference.xlsx`, a read-only reference table of every Series the app can show: one row per (Series × Geographic Aggregation level × Temporal Aggregation level), with that Series' Theme, available Breakdown items, and the full source table title exactly as it appears in the app's own citation (not `catalog$table_title`, which can carry an internal multi-sheet suffix the citation doesn't show). Reads straight from `catalog` (already reflecting `06`'s baked-in overrides), same as the app - it's a snapshot of what a user actually sees, not consumed by the app itself, just a standalone report for humans.

9.  **`data-raw/08_build_series_facts.R`** — builds `series_facts`, the table the app actually queries: one row per genuinely distinct (theme, series, breakdown facet/depth, geography, period) fact, already deduplicated across every raw source table that contributes to it. This is the fix for a problem query-time table selection couldn't solve - many tables within one series independently publish the same underlying total (e.g. a province's grand total, once broken down by Sex, once by Occupation, once by CD/CSD), each with its own suppression pattern, so the number shown used to depend on which sibling table happened to get picked. Here, every geography level a series supports is built by pulling each qualifying member table's own published subtotal rows at that depth and, cell by cell, keeping the largest value across every contributing table (suppression only ever removes value from a sum, never inflates it, so the least-suppressed sibling has the most complete number) - the winning `table_id` is kept in `source_table_id` for traceability. Raw `facts`/`catalog` are untouched underneath; this reads them and writes a new, additional table. Must run after `06_build_label_lookups.R`.

10. **`data-raw/09b_add_statcan_npr.R`** — adds the Non-Permanent Resident Population theme from Statistics Canada table [17-10-0121-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=1710012101), which isn't on the Open Government Portal and so bypasses steps 1–9. It downloads the table's English and French CSVs (skipped when StatCan's release time is unchanged), checks that types add up to their groups and provinces to Canada, appends its rows to `series_facts` and its French labels to `category_translations`, and writes `app/data/statcan_sources.csv` for the citation. Its quarterly estimates (dated the first day of a quarter) are stored as stocks at the end of the previous quarter, so a year's figure is its December 31 count. `08` and `09_build_translations.R` rewrite those tables, so re-run this after either; `10_export_web.R` stops if the theme is missing.

11. **`data-raw/09c_add_pre2015.R`** — extends two series back before 2015 from IRCC's frozen ad hoc extracts: Permanent Residents › All admissions to 2000 ([Specialized Research Datasets](https://open.canada.ca/data/en/dataset/970ff3c4-50fd-4eeb-b402-f82f9ee22990): Total, Immigration Category, Age Group, Gender, Country of Citizenship; Total by CMA from 2006 from [Permanent Residents – Ad Hoc](https://open.canada.ca/data/en/dataset/ad975a26-df23-456a-8ada-756191a23695)) and Study Permit Holders › All permits (Year became effective) to 2004 ([Study Permit Holders – Ad Hoc](https://open.canada.ca/data/en/dataset/b813dcb6-cc08-4e06-97d4-85b7e4daa822): Total, Gender, Country of Citizenship). It writes only the years before 2015, as `period_type = 'year'` rows. Labels are mapped onto the post-2015 ones (an unmapped label stops the script), and each file's 2015 figures must match the monthly tables' (totals within 2%, 3% for study permits; categories/places of 5,000+ admissions or 2,000+ students within 10%) before anything is written. It also adds one French label and writes `app/data/pre2015_sources.csv`, which `10` marks `historical` in `sources.json` so the web app's captions note the join. Re-run after `08`/`09`, like `09b`; `10_export_web.R` stops if the rows are missing. The method is described for users under "Data before 2015" in `app/ABOUT.md`.

12. **`data-raw/09d_add_ee_rounds.R`** — adds IRCC's Express Entry rounds of invitations to the `express_entry` theme from the data file behind canada.ca's [Rounds of invitations](https://www.canada.ca/en/immigration-refugees-citizenship/services/immigrate-canada/express-entry/rounds-invitations.html) page (`ee_rounds_123_en.json`/`_fr.json`, downloaded on every run): invitations issued and the CRS cutoff by round type, and the pool's CRS score distribution (from 2022, a stock). Raw round names are grouped into stable types by `ROUND_TYPES` (an unknown name stops the script). The web app plots these three draw by draw at each draw's date (`ee_draws`/`ee_draw_facts`, exported by `10` as `draws.json`; `series_summary.draws`), not by month, quarter or year; the monthly `series_facts` rows remain for the landing card and drill-down lists. The cutoff is a level, not a count (`measure = "level"`): drawn as lines and points, never stacked. Writes `app/data/canada_ca_sources.csv` for the citation. The theme's other series come from two IRCC datasets in `ircc_datasets` (`express_entry_ita`, `express_entry_pr`), relabelled to `express_entry` in `05`. Re-run after `08`/`09`.

13. **`data-raw/09e_add_irb_claims.R`** — adds the Immigration and Refugee Board's [refugee claims statistics](https://www.irb-cisr.gc.ca/en/statistics/protection/Pages/index.aspx) to the `asylum_claimants` theme: one HTML table a year ("Claims by Country of Alleged Persecution", 2013 to the current year to date, English and French pages, downloaded on every run). It writes three annual series by country of alleged persecution - claims referred, claims finalized by decision (accepted, rejected, abandoned, withdrawn and other) and claims pending at year end (a stock) - which the IRB's open data (`rpd_decisions`, the Refugees theme) doesn't break down. It checks that the decisions add up to each row's finalized count and that countries don't exceed the published total; maps the IRB's changing country spellings onto the current one (`PLACE_NAMES`); pairs English and French country names by their figures, with `FR_EXTRA` for those too small to pair; and writes `app/data/irb_sources.csv`, cited with `portal = "irb"` (a web page, with the suppression note). Re-run after `08`/`09`; `10_export_web.R` stops if the rows are missing.

Run from the project root:

``` r
source("data-raw/00_discover_datasets.R")  # optional: check for new IRCC datasets
source("data-raw/01_build_manifest.R")
source("data-raw/02_download_data.R")
source("data-raw/03_process_tables.R")
source("data-raw/04_validate_tables.R")
source("data-raw/05_build_duckdb.R")
source("data-raw/06_build_label_lookups.R")
source("data-raw/07_build_series_reference.R")
source("data-raw/08_build_series_facts.R")
source("data-raw/09b_add_statcan_npr.R")   # Statistics Canada non-permanent residents theme (re-run after 08/09)
source("data-raw/09c_add_pre2015.R")       # permanent residents 2000-2014 (re-run after 08/09)
source("data-raw/09d_add_ee_rounds.R")     # Express Entry rounds of invitations (re-run after 08/09)
source("data-raw/09e_add_irb_claims.R")    # IRB claims referred, finalized and pending (re-run after 08/09)
source("data-raw/10_export_web.R")         # Parquet + JSON for the static web app (web/), see docs/wasm-port-plan.md
source("data-raw/11_export_golden.R")      # golden files for the web app's parity tests (cd web && npm test)
```

``` sh
quarto render reports/data_quality_report.qmd --to pdf
```

## Running the app

MigraScope is a static Svelte + TypeScript app in `web/` that reads Parquet and JSON files exported by `data-raw/10_export_web.R` into `web/public/data/` and does all querying in the browser (`web/src/query/`). It has no server: GitHub Pages serves the built files.

``` sh
cd web
npm ci          # once
npm run dev     # dev server on http://localhost:5173
npm test        # parity tests against the R helpers' golden files (data-raw/11_export_golden.R)
npm run build   # type-check and build to web/dist
```

`.claude/launch.json` defines `web-dev` (port 5173) and `web-preview` (the built app, port 4173) configs for an IDE's preview tooling.

The earlier Shiny app (`app/app.R`) has been retired and deleted. Its query helpers survive in `app/R/app_utils.R`: the pipeline still sources them, and `11_export_golden.R` uses them to pin the web app's TypeScript port to the R original. `app/R/i18n.R` holds the English/French interface strings that `10_export_web.R` writes to `strings.json`, and `app/ABOUT*.md` are the About page sources.

## Refreshing

IRCC republishes its files roughly monthly; IRB republishes `rpd_decisions` roughly quarterly (`rpd_1997_2021` is a static one-off, it won't change). To pick up the latest data (and any newly-added tables), just re-run the scripts above in order — `01_build_manifest.R` re-derives the table list from the live CKAN API in case a new breakdown was added, `02_download_data.R` skips resources whose CKAN timestamp hasn't changed (and hash-compares anything it does fetch), `03_process_tables.R` reprocesses everything (cheap - a few minutes for all tables), `04_validate_tables.R` re-runs the consistency checks (the slowest step - several minutes, dominated by a handful of tables with 500k+ rows), `05_build_duckdb.R` rebuilds the app's database (a couple of minutes), `06_build_label_lookups.R` refreshes `label_overrides.xlsx` - adding rows for any newly-added table/breakdown without touching hand-edited "(custom)" values for existing ones - *and* bakes the resolved values back into `immigration.duckdb`'s `catalog` table, `07_build_series_reference.R` regenerates the `reports/series_reference.xlsx` snapshot from that same `catalog`, and `08_build_series_facts.R` rebuilds `series_facts` - the deduplicated table the web export reads - from `catalog`/`facts`. Then run `09b`–`09e`, `10_export_web.R` and `11_export_golden.R` (see "Deploying") so the web app's exported files pick up the rebuilt database. `series_reference.xlsx` is a standalone report, not read by the web app.

## Layout

The repo has two halves: a **data-prep pipeline** (`R/`, `data-raw/`) that turns IRCC/IRB open data into a DuckDB database and exports it for the web, and the **web app** (`web/`), which reads only the exported files in `web/public/data/`.

```         
app/R/app_utils.R                       # query/aggregation helpers (series_facts -> plot data), sourced by data-raw/06, 08, 10 and 11
app/R/i18n.R                            # English/French interface strings and series/facet translations (exported to strings.json by data-raw/10)
app/ABOUT.md, app/ABOUT_fr.md           # user-facing About page sources (rendered to about_*.html by data-raw/10)
app/data/immigration.duckdb             # pipeline database, gitignored (regenerate via 05_build_duckdb.R -> 06_build_label_lookups.R -> 08_build_series_facts.R) - the export reads `series_facts`, the deduplicated table 08 builds; `facts`/`catalog` are the raw layer underneath it
app/data/label_overrides.xlsx           # editable Series/Breakdown item name overrides (see data-raw/06_build_label_lookups.R) - tracked in git, hand edits preserved on regen, baked into immigration.duckdb's catalog table
app/data/source_manifest.csv            # copy of data-raw/manifest.csv, for source citations - tracked in git, regenerated by data-raw/05
web/                                    # MigraScope web app (Svelte + TypeScript); web/public/data is the exported data
.github/workflows/pages.yml             # tests, builds and publishes web/ to GitHub Pages on every push to main
.claude/launch.json                     # preview/dev-server configs for web/
R/ingest_utils.R                        # manifest-building + dataset-discovery helpers
R/process_utils.R                       # raw-file -> tidy long/wide parsing helpers
R/validate_utils.R                      # internal-consistency check helpers
R/duckdb_utils.R                        # tidy-table -> unified schema normalization for DuckDB
data-raw/discovered_datasets.csv        # result of the most recent discovery run
data-raw/manifest.csv                   # one row per data table (dataset, name, format, url)
data-raw/download_log.csv               # result of the most recent download run
data-raw/process_log.csv                # result of the most recent processing run
data-raw/validation_period_results.*    # column-wise (within-row) check results - gitignored, the .csv forms are 100MB+ (regenerate via 04_validate_tables.R)
data-raw/validation_row_results.*       # row-wise (within-period) check results - gitignored, same reason
data-raw/refugees_merge_overlap_check.csv # rpd_decisions vs rpd_1997_2021 outcome totals for their overlap years (05_build_duckdb.R)
data-raw/downloads/                     # raw Excel/CSV files, gitignored (regenerate via the scripts above)
data/processed/<dataset>/               # tidy long + wide CSVs, gitignored (regenerate via 03_process_tables.R) - a data-prep intermediate
reports/data_quality_report.qmd         # validation report source
reports/data_quality_report.pdf         # rendered report (regenerate via quarto render)
reports/series_reference.xlsx           # every Series' Theme/Breakdown items/Geographic+Temporal Aggregation/citation title (regenerate via data-raw/07_build_series_reference.R) - not read by the app
```

## Deploying

Pushing to `main` deploys: `.github/workflows/pages.yml` runs the parity tests, type-checks and builds `web/`, and publishes it to GitHub Pages. The data files in `web/public/data` and the golden files in `web/tests/golden` are committed, because they're built locally from a database that isn't in git. So after a refresh, run `10_export_web.R` and `11_export_golden.R`, then commit and push.

## Known limitations / next steps

- **Asylum "Top 25 ranking" province totals cover only the top 25 countries.** Those series' province-level "Total" is built from the top-25-country tables, so it runs about 70–80% of the true provincial claims (the national total is complete). Use the "All claims" series for complete provincial totals.
- **Table titles don't always give the nesting order.** `guess_level_labels()` reads level names from titles; when the title order differs from the real nesting (e.g. the post-secondary DLI tables, Province > Institution Type > DLI name), correct them in `label_overrides.xlsx` ("Breakdown item (custom)"). `06_build_label_lookups.R` keys those overrides by the original title-derived labels (saved as `level_N_label_auto`), so re-running it is safe.
- **IRCC can replace files without updating CKAN's timestamp.** In September 2026 about 60 files were replaced in place with no change to `metadata_modified`, so `02_download_data.R` now also compares each file's HTTP `Last-Modified` header before skipping it.
- **French harvest lags the English data.** `09_harvest_fr_translations.R` only pairs labels when the English and French workbooks agree row by row, values included. Right after an IRCC update the French twins are often still a month behind, and nearly every table is skipped. When that happens, keep the previous `data-raw/fr_harvest_pivot_irb_pairs.csv` (category labels rarely change) rather than rebuilding translations from the much smaller new harvest, and re-run the harvest once the French files catch up.
- The app's category-level labels (e.g. "Province/Territory", "Immigration Category") are a best-effort parse of each table's title (`guess_level_labels()` in `R/duckdb_utils.R`) for pivot tables, since the underlying processed CSVs only have generic `level_1..level_k` columns. Most read cleanly; a few fall back to generic "Category Level N" where the title doesn't spell out every nesting level.
- The app's "stock table" detection (`R/duckdb_utils.R`, mirroring `R/validate_utils.R::reclassify_stock_tables()`) is a statistical heuristic (month-sum consistently \~3x the quarter total), not a hardcoded list - a genuinely new stock-type table IRCC adds later should be caught automatically, but it's worth spot-checking after a refresh (`catalog$is_stock` in the DuckDB, or just watch for an implausibly large jump when switching a table from Monthly to Annual).
- See `reports/data_quality_report.pdf` for validated findings on where the data does and doesn't check out internally, including an "appended second breakdown" pattern in a few source sheets that the row-hierarchy parser doesn't yet detect (documented there rather than duplicated here).
- The parser was validated against representative tables from every dataset (flat CSVs; 1-4 level nested pivots; annual-snapshot and percentage tables; multi-sheet workbooks) but not exhaustively against all 87 processed outputs - spot-check a table against its source file before relying on it for anything published.
- `level_1..level_k` column names are generic (not renamed per table to e.g. `province`/`immigration_category`) since the nesting differs table to table; check the sheet title (kept as an attribute when processing interactively via `process_pivot_excel()`) or the source file to know what each level represents.
- **Duplicate-table audit (resolved):** a post-hoc check compared every pair of same-dataset tables by normalized title similarity, then verified candidates against their actual yearly totals (not just title similarity - see the asylum_claimants entry below for why that distinction matters). Two were confirmed as the same table published under two names that `normalize_table_key()` (`R/ingest_utils.R`) didn't yet collapse - both fixed there:
  - *Permanent Residents by Province/Territory and Immigration Category*: an XLSX resource ("Permanent Residents", plural, capitalized) and a CSV resource ("Permanent resident", singular, lowercase) - same table, differing only by pluralization/case. Yearly totals tracked 5-13% apart (the CSV twin, like other CSV/XLSX pairs in this pipeline, rounds/suppresses more), confirming they're the same underlying data. Fixed by normalizing "resident(s)" before the format-preference dedup, so the XLSX copy is kept and the CSV twin is dropped.
  - *Study Permit Holders by Province/Territory and Study Level*: two resources differing only by an en-dash/hyphen and a serial comma ("...study level and year..." vs "...study level, and year..."). Yearly totals matched within 0-0.8% - closer to a straight republish than the pair above. Fixed by stripping commas before computing the dedup key.

  A third case turned out not to be a manifest-level duplicate at all: the four "French-Speaking Permanent Residents by Province/Territory and \<X\>" workbooks (Age Group / CMA / Gender / Immigration Category - four genuinely distinct resources, each with its own unique breakdown) each *also* embed an identical sheet literally named "PR - PT" (a province-only total, with year-by-year values confirmed identical across all four). Since the manifest only sees whole resources, this couldn't be deduplicated in `01_build_manifest.R` - it's fixed one stage later, in `03_process_tables.R`'s `DUPLICATE_SHEETS` list, which keeps that sheet from exactly one of the four workbooks (the Age Group one) and skips it in the other three (logged as `skipped_duplicate_sheet` in `process_log.csv`).
- The two `asylum_claimants` tables titled "...Claim Month" (`34c502f9`, an XLSX pivot resource) and "...Claim Year" (`ec417b64`, a flat CSV resource) look like a granularity pair but aren't: both actually contain month-level data internally (that's why the app offers Monthly/Quarterly/ Annual for both), yet for the same year/province/gender combination the "Claim Month" table's totals run almost exactly 3x higher than "Claim Year"'s - a pattern that also holds for the equivalent Age-breakdown pair (`46bee0ae` vs `bdac348b`), so it's structural, not a one-off error. Most likely the two are counting different units (e.g. individual claimants vs. claims/cases, where one claim can cover several dependents), but this isn't confirmed against an official IRCC data dictionary - treat both tables' absolute totals with caution until it is.
- The RPD Data Dictionary resource's URL (`canada.ca/.../RPD-Open-Data-Dictionary-July2018-eng.xlsx`) is dead on IRB's own site (404) - `02_download_data.R` will always log it as `error`. Non-essential: the `rpd_decisions` table's columns are already plain English (Country of Persecution, Year, Outcome, Total).
