# Chart templates

A chart template is one JSON file in `charts/`. The `charts` command reads history, fills every template it is asked for and writes one HTML page. The page needs no network and no script, and follows the reader's light or dark setting.

```
node src/cli.mjs charts --list
node src/cli.mjs charts --out report.html
node src/cli.mjs charts token-weighted-outcome exception-rate-by-type --out report.html
node src/cli.mjs charts case-by-arm-grid --suite writing --baseline <run> --candidate <run> --out ab.html
node src/cli.mjs charts judge-agreement-matrix --pairs <labels.jsonl> --out judge.html
node src/cli.mjs charts judge-agreement-matrix --pairs <labels.jsonl> --param verdict=judge.reads_human --out judge.html
```

## Spec

| Field | Holds |
| --- | --- |
| `id` | File name without `.json`, used on the command line |
| `title` | Noun phrase shown above the chart |
| `question` | The one question the chart answers, shown under the title |
| `form` | How it is drawn: `findings`, `doughnut`, `line`, `stacked-bar`, `dot-grid`, `heat-grid`, `scorecard`, `tiles`, `case-grid`, `agreement-matrix`, `status-map`, `type-board`, `week-bars`, `night-dots`, `nc-log` |
| `builder` | Which function in `src/charts.mjs` turns history rows into the data the form draws |
| `params` | Arguments for the builder: `metrics`, `track`, `metric`, `last`, field paths |
| `order` | Position on the page; lower comes first, and the first chart spans the page width |
| `default` | `false` keeps a template in the library and off the page drawn when no id is given |

`--param key=value` overrides one of a spec's `params` for a single run, and can be given more than once.

`validate` refuses a spec with a missing field, an unknown form or an unknown builder.

## Templates

| Id | Form | Reads |
| --- | --- | --- |
| `last-eval` | findings | The newest `harness-rules` run, each rule type against the eval before it |
| `process-escapes` | night-dots | `harness-escapes` runs: one dot per night for each case, the last run's counts and escapes, and the failure that started the case |
| `nonconformances` | nc-log | The newest `harness-nonconformances` run: every entry of the log, open ones first, then counts by state and area, repeats and age |
| `connector-status-map` | status-map | The newest `harness-connectors` run: one node per source with its state, its detail and its count over the last 30 runs |
| `saves-by-week` | week-bars | The newest `harness-saves` run: one bar per week stacked by save source, with a thin bar for the saves a session used that week |
| `rule-types` | type-board | `harness-rules` rows per rule type, the `tokens` metric, and the `harness-work` breaks of the last `days` days |
| `token-spend-by-project` | doughnut | The last 90 `harness-work` sessions: tokens split by `dims.projects`, with outcome from `harness-rules`; older history falls back to `dims.project` |
| `token-weighted-outcome` | line | `harness-rules` outcome rows and the `tokens` metric |
| `exception-rate-by-type` | line | `harness-rules` rows for each rule type |
| `weekly-tokens-by-outcome` | stacked-bar | `harness-rules` outcome rows and the `tokens` metric |
| `exception-dot-grid` | dot-grid | `harness-rules` totals per rule type |
| `turn-by-context-grid` | heat-grid | `harness-turns` rows with `dims.turn` and `dims.context` |
| `rule-scorecard` | scorecard | `harness-rules` rows, weighted rate and its path |
| `headline-tiles` | tiles | `harness-rules` rows, kept share per rule type |
| `case-by-arm-grid` | case-grid | Two runs of one suite, named on the command line |
| `judge-agreement-matrix` | agreement-matrix | A labels file with a human label and a judge verdict per line |

## The dashboard

`charts` with no id draws the dashboard: every template whose spec does not say `"default": false`, in `order`. Today that is the last eval, nonconformances, rule types, process escapes, the connector status map, token spend by project and the judge agreement matrix. The other nine stay in the library and draw when named.

Rule types draws one band per rule type. Each band carries 50 dots for the units checked in the last 90 scored sessions, the weighted success rate with its path and its change over one half-life, and, for outcome, the tokens spent on sessions that missed their goal. Code and git rules (the untyped rules) show no rate: the band lists each break of the last seven days with its rule and the file or command that broke it.

Token spend by project reads the `harness-work` suite. A session started in the harness home repo often changes another repo, so the folder it started in is a poor label. The harness counts each file edit and each commit, push or pull request a session makes, maps its path to a repo through the harness repo map, and splits the session's tokens across those repos by count. A session that changed no repo takes the area from its session-log tags (a repo name first, then areas such as email or finance, then routines), and anything left is `other`. `dims.basis` records which rule placed it, and the chart reports the token share each rule placed.

The connector status map reads the `harness-connectors` suite. The harness probes each source a session checks for a detail Kyle left out (Net tasks, Saves, the session log, each mail account, texts) and replays one row per source: `live` true, false or absent, with `dims.label`, `dims.group`, `dims.order` and `dims.detail`. The `probe` scorer keeps `at` and `dims` on the result. A source with no `live` value draws as unknown, never as down.

Process escapes reads the `harness-escapes` suite. A process escape is work that passed its own steps and still missed what was asked. Each night the harness replays one row per case: `held` true, false or absent, with `dims.label`, `dims.counts` and `dims.escapes` (an `item` and its `reasons`). `dims.note` says what a case cannot see and prints under it. A night with no `held` value draws grey, never as held; `dims.unmeasured` gives the reason when the source could not be read. `dims.unsettled` names the rows that keep a night from being settled; each one prints on the card. A row with `dims.recorded` is the failure that started the case; it goes in once, under the case id with `-recorded` added.

Nonconformances reads the `harness-nonconformances` suite. A nonconformance is a time the process did not do what was agreed. Each night the harness replays one row per entry of its log: `closed` true or false, `at` the moment it was raised, and the entry itself in `dims`. Every run carries the whole log, so the view reads only the newest run. Open entries come first, the most severe on top and the oldest first within a severity. Pressing one opens it in full, with no script. `evidence` and `log` may hold bullets, tables, bold text and https links; everything else prints as text. The entries are private, so they live in the local history folder and never in this repo.

Saves by week reads the `harness-saves` suite. Each night the harness counts Net `Library/Saves` for the last eight weeks and replays one row per week, Monday start: `captured` is the saves whose `Saved` date falls in the week, with the split by `Source` in `dims.sources`, and `used` is the distinct saves an `Agent/Sessions` row created that week links through `Saves used`. Every run carries the whole window, so the chart reads only the newest run.

The last eval block compares each rule type with the newest run from an earlier day. With no earlier run it compares with the rate 30 scored sessions back and says so.

## Adding a template

1. Reuse a form and a builder when they fit: copy a spec, change `id`, `title`, `question` and `params`.
2. For a new view of the data, add a builder to `BUILDERS` in `src/charts.mjs`. It takes the history context and the spec's `params` and returns plain data, or `{ missing: "<reason>" }`.
3. For a new drawing, add a form to `FORMS`. It takes the builder's data and returns HTML or inline SVG.
4. Write the test first in `test/charts.test.mjs`, then run `npm test` and `node src/cli.mjs validate`.

## Rules the charts keep

- A chart with no data says why and draws nothing. Unknown is never zero.
- A weighted rate uses the half-life from `src/rules.mjs` and stays hidden until enough sessions are scored.
- A grid cell under 10 units shows its count and no rate.
- Waived and exempt units stay out of every exception rate and are counted beside it.
