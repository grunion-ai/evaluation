import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendRun } from '../src/history.mjs';
import { BUILDERS, FORMS, MIN_CELL, agreementMatrix, caseArmGrid, connectorStatus, savesWeekly, ewSeries, headlineTiles, lastEval, loadCharts, nonconformances, processEscapes, projectTokens, typeBoard, renderChart, renderPage, ruleScorecard, tokenWeightedOutcome, turnContextGrid, typeSplit, validateChart, weeklyTokens, weightedLines } from '../src/charts.mjs';

const root = join(import.meta.dirname, '..');
const cli = join(root, 'src', 'cli.mjs');
const day = (d) => `2026-11-${String(d).padStart(2, '0')}T10:00:00Z`;
const rule = (id, d, metric, exceptions, checked = 1, over = {}) => ({ type: 'result', case: id, metric, trial: 1, value: checked ? exceptions / checked : null, status: checked ? 'ok' : 'unknown', checked, exempt: 0, waivers: 0, exceptions, at: day(d), track: 'interactive', harness: 'aaa', harnessAt: day(1), ...over });
const tok = (id, value) => ({ type: 'result', case: id, metric: 'tokens', trial: 1, value, status: value == null ? 'unknown' : 'ok' });

test('the library holds sixteen templates, each valid and on a known form and builder', () => {
  const charts = loadCharts(root);
  assert.deepEqual(charts.map((c) => c.id).sort(), ['case-by-arm-grid', 'connector-status-map', 'exception-dot-grid', 'exception-rate-by-type', 'headline-tiles', 'judge-agreement-matrix', 'last-eval', 'nonconformances', 'process-escapes', 'rule-scorecard', 'rule-types', 'saves-by-week', 'token-spend-by-project', 'token-weighted-outcome', 'turn-by-context-grid', 'weekly-tokens-by-outcome']);
  assert.deepEqual(charts.filter((c) => c.default !== false).map((c) => c.id), ['last-eval', 'nonconformances', 'rule-types', 'process-escapes', 'connector-status-map', 'token-spend-by-project', 'judge-agreement-matrix']);
  for (const c of charts) assert.deepEqual(validateChart(c), [], c.id);
  assert.deepEqual(Object.keys(FORMS).sort(), ['agreement-matrix', 'case-grid', 'dot-grid', 'doughnut', 'findings', 'heat-grid', 'line', 'nc-log', 'night-dots', 'scorecard', 'stacked-bar', 'status-map', 'tiles', 'type-board', 'week-bars']);
  for (const c of charts) assert.ok(BUILDERS[c.builder], c.builder);
});

test('a spec with no question, an unknown form or an unknown builder is refused', () => {
  const errs = validateChart({ id: 'x', title: 'X', form: 'pie', builder: 'nope' });
  assert.equal(errs.length, 3);
  assert.match(errs.join('\n'), /question is required/);
  assert.match(errs.join('\n'), /form must be one of/);
  assert.match(errs.join('\n'), /builder must be one of/);
});

test('the weighted series halves a row per half-life of age and waits for the minimum weight', () => {
  const pts = ewSeries([{ n: 1, d: 1 }, { n: 0, d: 1 }, { n: 0, d: 0 }, { n: 1, d: 1 }], { num: (r) => r.n, den: (r) => r.d, halfLife: 1, min: 1.5 });
  assert.deepEqual(pts.map((p) => [p.index, p.value]), [[2, 0.333], [3, 0.714]]);
});

test('token weighting pulls the reached share toward the large session', () => {
  const rows = [rule('a', 1, 'outcome', 0), rule('b', 2, 'outcome', 1), rule('c', 3, 'outcome', 0), tok('a', 100), tok('b', 800), tok('c', 100)];
  const data = tokenWeightedOutcome(rows, { halfLife: 1000, min: 1 });
  const last = (name) => data.series.find((s) => s.name === name).points.at(-1).value;
  assert.equal(last('Per session'), 0.667);
  assert.equal(last('Weighted by tokens'), 0.2);
  assert.equal(data.sessions, 3);
});

test('a chart whose rows lack tokens says so and draws no zero', () => {
  const data = tokenWeightedOutcome([rule('a', 1, 'outcome', 0)], {});
  assert.match(data.missing, /tokens/);
  assert.match(weeklyTokens([rule('a', 1, 'outcome', 0)], {}).missing, /tokens/);
  assert.match(renderChart({ id: 'x', title: 'T', question: 'Q', form: 'line', builder: 'token-weighted-outcome' }, data), /No data: /);
});

test('exception lines run per metric on one track', () => {
  const rows = [rule('a', 1, 'response', 1, 2), rule('b', 2, 'response', 0, 2), rule('a', 1, 'outcome', 1), rule('z', 2, 'response', 2, 2, { track: 'automated' })];
  const data = weightedLines(rows, { metrics: ['response', 'outcome'], track: 'interactive', halfLife: 1000, min: 1 });
  assert.deepEqual(data.series.map((s) => [s.name, s.points.at(-1).value]), [['response', 0.25], ['outcome', 1]]);
});

test('weekly tokens split by outcome, weeks starting Monday', () => {
  const rows = [rule('a', 2, 'outcome', 0), rule('b', 9, 'outcome', 1), rule('c', 10, 'outcome', 0), tok('a', 10), tok('b', 30), tok('c', 5)];
  assert.deepEqual(weeklyTokens(rows, {}).bars, [{ label: '11-02', parts: [10, 0] }, { label: '11-09', parts: [5, 30] }]);
});

test('the dot grid shows one row per metric with exception and waiver shares', () => {
  const rows = [rule('a', 1, 'response', 1, 4, { waivers: 1 }), rule('b', 2, 'response', 1, 4), rule('a', 1, 'log', 0, 1)];
  assert.deepEqual(typeSplit(rows, { metrics: ['response', 'log'] }).rows, [
    { label: 'response', checked: 8, exceptions: 2, waivers: 1, exempt: 0, share: 0.25 },
    { label: 'log', checked: 1, exceptions: 0, waivers: 0, exempt: 0, share: 0 },
  ]);
});

test('the turn by context grid buckets turns and hides a rate under the minimum cell size', () => {
  assert.equal(MIN_CELL, 10);
  const turn = (i, t, context, exceptions) => rule(`s#${i}`, 1, 'response', exceptions, 1, { dims: { turn: t, context } });
  const rows = [...Array.from({ length: 10 }, (_, i) => turn(i, 1, 120e3, i < 4 ? 1 : 0)), turn(99, 30, 300e3, 1)];
  const grid = turnContextGrid(rows, {});
  assert.deepEqual(grid.rowLabels, ['Turn 1', '2-5', '6-20', '21+']);
  assert.deepEqual(grid.colLabels, ['<150k', '150-250k', '250k+']);
  assert.deepEqual(grid.cells[0][0], { n: 10, rate: 0.4 });
  assert.deepEqual(grid.cells[3][2], { n: 1, rate: null });
  assert.match(turnContextGrid([rule('a', 1, 'response', 1)], {}).missing, /turn/);
});

test('scorecard and tiles read the same weighted rate, tiles as the kept share in the given order', () => {
  const rows = [rule('a', 1, 'outcome', 1), rule('b', 2, 'outcome', 0), rule('a', 1, 'response', 0, 2), rule('a', 1, 'log', 0, 0)];
  const card = ruleScorecard(rows, { metrics: ['response', 'outcome', 'log'], track: 'interactive', halfLife: 1000, min: 1 });
  assert.deepEqual(card.rows.map((r) => [r.label, r.rate]), [['response', 0], ['outcome', 0.5], ['log', null]]);
  assert.equal(card.rows[1].spark.length, 2);
  const tiles = headlineTiles(rows, { metrics: ['outcome', 'response', 'log'], track: 'interactive', halfLife: 1000, min: 1 });
  assert.deepEqual(tiles.tiles, [{ label: 'outcome', value: 0.5 }, { label: 'response', value: 1 }, { label: 'log', value: null }]);
});

test('the case by arm grid counts trials passed per case and arm', () => {
  const r = (c, trial, value) => ({ case: c, metric: 'reads_human', trial, value, status: value == null ? 'unknown' : 'ok' });
  const grid = caseArmGrid({ baseline: [r('a', 1, 1), r('a', 2, 0), r('b', 1, 0)], candidate: [r('a', 1, 1), r('a', 2, 1), r('b', 1, null)] }, { metric: 'reads_human' });
  assert.deepEqual(grid.rows, [{ label: 'a', cells: [{ passed: 1, trials: 2 }, { passed: 2, trials: 2 }] }, { label: 'b', cells: [{ passed: 0, trials: 1 }, { passed: 0, trials: 0 }] }]);
});

test('the agreement matrix counts human label against judge verdict, by field path', () => {
  const pairs = [{ label: 'PASS', judge: { v: 1 } }, { label: 'FAIL', judge: { v: 1 } }, { label: 'FAIL', judge: { v: 0 } }, { label: 'pass', judge: { v: 'fail' } }];
  const m = agreementMatrix(pairs, { verdict: 'judge.v' });
  assert.deepEqual([m.passPass, m.passFail, m.failPass, m.failFail, m.agree, m.n], [1, 1, 1, 1, 2, 4]);
  assert.match(agreementMatrix([], {}).missing, /label/);
});

test('every form renders its data without NaN and escapes titles', () => {
  const spec = (form) => ({ id: form, title: 'A <b> title', question: 'Q?', form, builder: 'x' });
  const html = [
    renderChart(spec('line'), { series: [{ name: 'response', points: [{ index: 1, at: day(1), value: 0.2 }, { index: 2, at: day(2), value: 0.4 }] }], unit: 'exception rate' }),
    renderChart(spec('stacked-bar'), { bars: [{ label: '11-02', parts: [10, 0] }], parts: ['Reached', 'Unreached'] }),
    renderChart(spec('dot-grid'), { rows: [{ label: 'response', checked: 8, exceptions: 2, waivers: 1, exempt: 0, share: 0.25 }] }),
    renderChart(spec('heat-grid'), { rowLabels: ['Turn 1'], colLabels: ['<150k'], cells: [[{ n: 10, rate: 0.4 }]] }),
    renderChart(spec('scorecard'), { rows: [{ label: 'log', rate: null, spark: [] }, { label: 'response', rate: 0.2, spark: [0.1, 0.2] }] }),
    renderChart(spec('tiles'), { tiles: [{ label: 'outcome', value: 0.5 }, { label: 'log', value: null }] }),
    renderChart(spec('case-grid'), { arms: ['baseline', 'candidate'], rows: [{ label: 'a', cells: [{ passed: 1, trials: 2 }, { passed: 2, trials: 2 }] }] }),
    renderChart(spec('agreement-matrix'), { passPass: 1, passFail: 3, failPass: 7, failFail: 1, agree: 2, n: 12 }),
  ].join('\n');
  assert.doesNotMatch(html, /NaN|undefined/);
  assert.doesNotMatch(html, /A <b> title/);
  assert.match(html, /A &lt;b&gt; title/);
  assert.match(html, /unknown/);
  assert.match(html, /2 of 12/);
  const page = renderPage([{ spec: spec('tiles'), data: { tiles: [] } }], { title: 'Run r1' });
  assert.match(page, /^<!doctype html>/);
  assert.match(page, /prefers-color-scheme: dark/);
});

test('the page wears the grunion.ai look and fits a phone', () => {
  const page = renderPage([{ spec: { id: 'x', title: 'T', question: 'Q?', form: 'tiles', builder: 'headline-tiles' }, data: { tiles: [] } }], { title: 'Eval dashboard', built: '2026-12-14T12:00:00Z' });
  for (const token of ['Manrope', '#101214', '#f1f0ea', '#5167ff', 'claude:viewport-fit-sides', 'env(safe-area-inset-left', 'minmax(min(100%,', ':root[data-theme=dark]', ':root:not([data-theme=light])']) assert.ok(page.includes(token), token);
  assert.match(page, /M7466 7694[^"]+ 230 181[^"]+ M6855 7201/);
  assert.match(page, /<svg class="fish"[^>]*aria-hidden="true"/);
  assert.match(page, /Built Dec 14, 7:00 AM ET/);
  assert.match(page, /@media \(max-width:600px\)/);
  assert.doesNotMatch(page, /\/\*/);
});

test('chart text stays readable on a phone: wide charts carry a class the phone styles enlarge, the map scrolls inside its card', () => {
  const lineHtml = renderChart({ id: 'l', title: 'L', question: 'Q?', form: 'line', builder: 'weighted-lines' }, { unit: 'exception rate', series: [{ name: 'a', points: [{ index: 1, at: day(1), value: 0.2 }, { index: 2, at: day(2), value: 0.3 }] }] });
  assert.match(lineHtml, /<svg class="wide"/);
  const bars = { parts: ['Reached', 'Unreached'], bars: Array.from({ length: 12 }, (_, i) => ({ label: `w${i}`, parts: [1, 1] })) };
  const barHtml = renderChart({ id: 'b', title: 'B', question: 'Q?', form: 'stacked-bar', builder: 'weekly-tokens' }, bars);
  assert.ok((barHtml.match(/class="alt"/g) ?? []).length > 0);
  const map = renderChart({ id: 'm', title: 'M', question: 'Q?', form: 'status-map', builder: 'connector-status' }, { at: day(1), counts: { live: 1, down: 0, unknown: 0 }, groups: [{ label: 'Net', nodes: [{ id: 'a', label: 'Tasks', order: 1, state: 'live', detail: 'ok', live: 1, checks: 1 }] }] });
  assert.match(map, /<div class="scroll"><svg class="map"/);
});

test('the charts command lists templates and writes one page from history', () => {
  const dir = mkdtempSync(join(tmpdir(), 'charts-'));
  const results = [];
  for (let i = 0; i < 30; i++) results.push(rule(`s${i}`, 1 + (i % 20), 'response', i % 3 === 0 ? 1 : 0, 2), rule(`s${i}`, 1 + (i % 20), 'outcome', i % 5 === 0 ? 1 : 0), tok(`s${i}`, 1000 * (i + 1)));
  appendRun(dir, { header: { runId: 'r1', suite: 'harness-rules', mode: 'replay', arm: 'nightly', startedAt: day(21), variant: {} }, results });
  const list = spawnSync('node', [cli, 'charts', '--list'], { encoding: 'utf8' });
  assert.equal(list.status, 0, list.stderr);
  assert.equal(JSON.parse(list.stdout).length, 16);
  const all = spawnSync('node', [cli, 'charts', '--history', dir, '--out', join(dir, 'all.html'), '--min', '1'], { encoding: 'utf8' });
  assert.equal(all.status, 0, all.stderr);
  const report = readFileSync(join(dir, 'all.html'), 'utf8');
  assert.match(report, /Last eval/);
  assert.ok(report.indexOf('Last eval') < report.indexOf('Rule types'));
  assert.doesNotMatch(report, /Headline tiles|Case by arm grid|Turn position by context size|Weekly tokens by outcome|Rule scorecard|Exception dot grid/);
  assert.doesNotMatch(report, /NaN|undefined/);
  const out = join(dir, 'page.html');
  const made = spawnSync('node', [cli, 'charts', 'token-weighted-outcome', 'exception-rate-by-type', 'turn-by-context-grid', '--history', dir, '--out', out, '--min', '1'], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const page = readFileSync(out, 'utf8');
  assert.match(page, /Token-weighted outcome/);
  assert.match(page, /<polyline/);
  assert.match(page, /No data: /);
  assert.doesNotMatch(page, /NaN/);
  writeFileSync(join(dir, 'pairs.jsonl'), [{ label: 'PASS', judge: { v: 1 } }, { label: 'FAIL', judge: { v: 1 } }].map((l) => JSON.stringify(l)).join('\n'));
  const judged = spawnSync('node', [cli, 'charts', 'judge-agreement-matrix', '--history', dir, '--out', out, '--pairs', join(dir, 'pairs.jsonl'), '--param', 'verdict=judge.v'], { encoding: 'utf8' });
  assert.equal(judged.status, 0, judged.stderr);
  assert.match(readFileSync(out, 'utf8'), /Agreement 1 of 2/);
});

test('replay carries tokens as a metric and turn dimensions on a rule row', async () => {
  const { replay } = await import('../src/runners/replay.mjs');
  const { loadSuites } = await import('../src/repo.mjs');
  const { validateSuite } = await import('../src/schema.mjs');
  const suites = Object.fromEntries(loadSuites(root).map((s) => [s.suite.name, s.suite]));
  assert.deepEqual(validateSuite(suites['harness-turns']), []);
  const counts = { checked: 1, exempt: 0, waivers: 0, exceptions: 1 };
  const session = replay({ suite: suites['harness-rules'], sessions: [{ id: 's1', at: day(1), track: 'interactive', tokens: 4200, outcome: counts }] });
  assert.deepEqual(session.find((r) => r.metric === 'tokens'), { case: 's1', metric: 'tokens', trial: 1, split: 'heldout', value: 4200, status: 'ok' });
  assert.equal(replay({ suite: suites['harness-rules'], sessions: [{ id: 's2' }] }).find((r) => r.metric === 'tokens').status, 'unknown');
  const turn = replay({ suite: suites['harness-turns'], sessions: [{ id: 's1#3', at: day(1), track: 'interactive', response: counts, dims: { turn: 3, context: 180000 } }] });
  assert.deepEqual(turn[0].dims, { turn: 3, context: 180000 });
  assert.equal(session.find((r) => r.metric === 'outcome').dims, undefined);
});

test('a long bar chart labels at most twelve bars so dates never collide', () => {
  const bars = Array.from({ length: 30 }, (_, i) => ({ label: `w${i}`, parts: [i + 1, 1] }));
  const html = renderChart({ id: 'x', title: 'T', question: 'Q', form: 'stacked-bar', builder: 'x' }, { bars, parts: ['Reached', 'Unreached'] });
  const labels = html.match(/>w\d+</g);
  assert.ok(labels.length <= 12, String(labels.length));
  assert.ok(labels.includes('>w0<') && labels.includes('>w29<'));
  assert.equal(html.match(/<rect /g).length, 60);
});

test('the last eval block dates the newest run and compares each rule type with the eval before it', () => {
  const headers = [{ runId: 'r1', startedAt: day(10) }, { runId: 'r2', startedAt: day(20) }];
  const rows = [rule('a', 5, 'response', 2, 2), rule('b', 15, 'response', 0, 2), rule('a', 5, 'outcome', 0), rule('b', 15, 'outcome', 1), rule('a', 5, 'log', 0, 0)];
  const block = lastEval(rows, headers, { metrics: ['response', 'outcome', 'log'], track: 'interactive', halfLife: 1000, min: 1 });
  assert.deepEqual([block.date, block.runId, block.basis], ['2026-11-20', 'r2', 'eval of 2026-11-10']);
  assert.deepEqual(block.items, [
    { label: 'response', now: 0.5, previous: 1, change: -0.5, direction: 'improved' },
    { label: 'outcome', now: 0.5, previous: 0, change: 0.5, direction: 'worse' },
    { label: 'log', now: null, previous: null, change: null, direction: 'unknown' },
  ]);
  const sameDay = lastEval(rows, [{ runId: 'r1', startedAt: day(20) }, { runId: 'r2', startedAt: '2026-11-20T18:00:00Z' }], { metrics: ['response'], track: 'interactive', halfLife: 1000, min: 1 });
  assert.equal(sameDay.basis, '30 scored sessions earlier');
  assert.equal(sameDay.items[0].direction, 'unknown');
  assert.match(lastEval(rows, [], { metrics: ['response'] }).missing, /no eval run/);
});

test('token spend by project covers the last sessions and splits each project by outcome', () => {
  const o = (id, d, exceptions, checked, project) => rule(id, d, 'outcome', exceptions, checked, { dims: { project } });
  const rows = [o('old', 1, 1, 1, 'weave'), o('a', 2, 0, 1, 'harness'), o('b', 3, 1, 1, 'harness'), o('c', 4, 0, 0, 'weave'), o('d', 5, 0, 1, null), tok('old', 999), tok('a', 600), tok('b', 200), tok('c', 150), tok('d', 50)];
  const data = projectTokens(rows, { last: 4 });
  assert.equal(data.sessions, 4);
  assert.equal(data.total, 1000);
  assert.deepEqual(data.slices, [
    { label: 'harness', tokens: 800, sessions: 2, reached: 600, exception: 200, unknown: 0 },
    { label: 'weave', tokens: 150, sessions: 1, reached: 0, exception: 0, unknown: 150 },
    { label: 'unknown', tokens: 50, sessions: 1, reached: 50, exception: 0, unknown: 0 },
  ]);
  assert.match(projectTokens([rule('a', 1, 'outcome', 0)], {}).missing, /tokens/);
  assert.match(projectTokens([rule('a', 1, 'outcome', 0), tok('a', 5)], {}).missing, /project/);
});

test('the findings and doughnut forms draw their data', () => {
  const spec = (form) => ({ id: form, title: form, question: 'Q?', form, builder: 'x' });
  const findings = renderChart(spec('findings'), { date: '2026-11-20', runId: 'r2', basis: 'eval of 2026-11-10', items: [{ label: 'response', now: 0.5, previous: 1, change: -0.5, direction: 'improved' }, { label: 'log', now: null, previous: null, change: null, direction: 'unknown' }] });
  assert.match(findings, /2026-11-20/);
  assert.match(findings, /eval of 2026-11-10/);
  assert.match(findings, /improved/);
  assert.match(findings, /50 points/);
  const ring = renderChart(spec('doughnut'), { sessions: 4, total: 1000, slices: [{ label: 'harness', tokens: 800, sessions: 2, reached: 600, exception: 200, unknown: 0 }, { label: 'weave', tokens: 200, sessions: 2, reached: 0, exception: 0, unknown: 200 }] });
  assert.match(ring, /<circle/);
  assert.match(ring, /harness/);
  assert.match(ring, /80%/);
  assert.doesNotMatch(findings + ring, /NaN|undefined/);
});

const probe = (id, live, order, over = {}) => ({ type: 'result', case: id, metric: 'live', trial: 1, value: live === null ? null : Number(live), status: live === null ? 'unknown' : 'ok', at: day(20), dims: { label: id, group: 'Missing detail lookup', order, detail: `${id} detail`, ...over } });
const probeRun = (runId, d, results) => ({ header: { runId, startedAt: day(d) }, results });

test('the connector status map reads the newest probe run, in lookup order, with each source counted over the last runs', () => {
  const runs = [
    probeRun('p1', 18, [probe('net-tasks', true, 1), probe('texts', true, 5)]),
    probeRun('p2', 19, [probe('net-tasks', true, 1), probe('texts', false, 5)]),
    probeRun('p3', 20, [probe('texts', false, 5), probe('email-personal', null, 4), probe('net-tasks', true, 1), probe('slack', true, 9, { group: 'Session connectors' })]),
  ];
  const data = connectorStatus(runs, { last: 2 });
  assert.equal(data.at, day(20));
  assert.deepEqual(data.counts, { live: 2, down: 1, unknown: 1 });
  assert.deepEqual(data.groups.map((g) => [g.label, g.nodes.map((n) => n.id)]), [['Missing detail lookup', ['net-tasks', 'email-personal', 'texts']], ['Session connectors', ['slack']]]);
  assert.deepEqual(data.groups[0].nodes[0], { id: 'net-tasks', label: 'net-tasks', order: 1, state: 'live', detail: 'net-tasks detail', live: 2, checks: 2 });
  assert.deepEqual(data.groups[0].nodes.map((n) => [n.state, n.live, n.checks]), [['live', 2, 2], ['unknown', 0, 0], ['down', 0, 2]]);
  assert.match(connectorStatus([], {}).missing, /no connector probe/);
});

test('the status map form names every source with its state in words and draws one link each', () => {
  const data = connectorStatus([probeRun('p1', 20, [probe('net-tasks', true, 1), probe('texts', false, 5, { detail: 'chat.db <unreadable>' }), probe('email-personal', null, 4)])], {});
  const html = renderChart({ id: 'connector-status-map', title: 'Connector status map', question: 'Q?', form: 'status-map', builder: 'connector-status' }, data);
  assert.equal(html.match(/<path /g).length, 3);
  for (const word of ['net-tasks', 'Live', 'Down', 'Unknown', '1 live', '1 down', '1 unknown', 'live in 1 of 1 checks', 'chat.db &lt;unreadable&gt;']) assert.ok(html.includes(word), word);
  assert.doesNotMatch(html, /NaN|undefined/);
});

test('the charts command draws the connector map from harness-connectors history', async () => {
  const { replay } = await import('../src/runners/replay.mjs');
  const { loadSuites } = await import('../src/repo.mjs');
  const { validateSuite } = await import('../src/schema.mjs');
  const suite = loadSuites(root).map((s) => s.suite).find((s) => s.name === 'harness-connectors');
  assert.deepEqual(validateSuite(suite), []);
  const results = replay({ suite, sessions: [{ id: 'net-tasks', at: day(20), live: true, dims: { label: 'Net tasks', group: 'Missing detail lookup', order: 1, detail: 'rows readable' } }, { id: 'texts', at: day(20), live: false, dims: { label: 'Texts', order: 5 } }, { id: 'saves', at: day(20) }] });
  assert.deepEqual(results[0], { case: 'net-tasks', metric: 'live', trial: 1, split: 'heldout', value: 1, status: 'ok', at: day(20), dims: { label: 'Net tasks', group: 'Missing detail lookup', order: 1, detail: 'rows readable' } });
  assert.deepEqual([results[1].value, results[1].status, results[2].value, results[2].status], [0, 'ok', null, 'unknown']);
  const dir = mkdtempSync(join(tmpdir(), 'charts-'));
  appendRun(dir, { header: { runId: 'p1', suite: 'harness-connectors', mode: 'replay', arm: 'nightly', startedAt: day(20), variant: {} }, results });
  const out = join(dir, 'map.html');
  const made = spawnSync('node', [cli, 'charts', 'connector-status-map', '--history', dir, '--out', out], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const page = readFileSync(out, 'utf8');
  assert.match(page, /Net tasks/);
  assert.match(page, /rows readable/);
  assert.match(page, /1 live/);
});

const week = (id, captured, used, sources) => [
  { type: 'result', case: id, metric: 'used', trial: 1, value: used, status: 'ok', at: `${id}T00:00:00Z`, dims: { label: `Week of ${id}`, sources } },
  { type: 'result', case: id, metric: 'captured', trial: 1, value: captured, status: 'ok', at: `${id}T00:00:00Z`, dims: { label: `Week of ${id}`, sources } },
];

test('saves by week reads the newest saves run, oldest week first, with each source and the used count', () => {
  const runs = [
    probeRun('s1', 20, week('2026-11-16', 9, 9, { Squirrel: 9 })),
    probeRun('s2', 21, [...week('2026-11-23', 5, 1, { Manual: 1, Squirrel: 4 }), ...week('2026-11-16', 3, 0, { Manual: 0, Squirrel: 3 })]),
  ];
  const data = savesWeekly(runs);
  assert.equal(data.at, day(21));
  assert.deepEqual(data.sources, ['Manual', 'Squirrel']);
  assert.deepEqual(data.weeks, [{ week: '2026-11-16', label: 'Week of 2026-11-16', captured: 3, used: 0, parts: [0, 3] }, { week: '2026-11-23', label: 'Week of 2026-11-23', captured: 5, used: 1, parts: [1, 4] }]);
  assert.match(savesWeekly([]).missing, /no saves run/);
});

test('the week-bars form labels every week with its saves and its used count', () => {
  const data = savesWeekly([probeRun('s1', 21, [...week('2026-11-16', 3, 0, { Manual: 0, Squirrel: 3 }), ...week('2026-11-23', 12, 2, { Manual: 2, Squirrel: 10 })])]);
  const html = renderChart({ id: 'saves-by-week', title: 'Saves by week', question: 'Q?', form: 'week-bars', builder: 'saves-weekly' }, data);
  for (const word of ['Manual', 'Squirrel', 'Used', '11-16', '11-23', '>12<', '>2<', '15 saves', '2 used']) assert.ok(html.includes(word), word);
  assert.doesNotMatch(html, /NaN|undefined/);
});

test('the charts command draws saves by week from harness-saves history', async () => {
  const { replay } = await import('../src/runners/replay.mjs');
  const { loadSuites } = await import('../src/repo.mjs');
  const { validateSuite } = await import('../src/schema.mjs');
  const suite = loadSuites(root).map((s) => s.suite).find((s) => s.name === 'harness-saves');
  assert.deepEqual(validateSuite(suite), []);
  const results = replay({ suite, sessions: [{ id: '2026-11-23', at: '2026-11-23T00:00:00Z', captured: 71, used: 1, dims: { label: 'Week of Nov 23', sources: { Manual: 0, Squirrel: 71 } } }] });
  assert.deepEqual(results.map((r) => [r.metric, r.value, r.dims.sources.Squirrel]), [['used', 1, 71], ['captured', 71, 71]]);
  const dir = mkdtempSync(join(tmpdir(), 'charts-'));
  appendRun(dir, { header: { runId: 's1', suite: 'harness-saves', mode: 'replay', arm: 'nightly', startedAt: day(24), variant: {} }, results });
  const out = join(dir, 'saves.html');
  const made = spawnSync('node', [cli, 'charts', 'saves-by-week', '--history', dir, '--out', out], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  assert.match(readFileSync(out, 'utf8'), /71 saves/);
});

test('the scorecard reads as a success rate: one minus the exception rate, path included', () => {
  const html = renderChart({ id: 's', title: 'S', question: 'Q?', form: 'scorecard', builder: 'rule-scorecard' }, { rows: [{ label: 'response', rate: 0.2, spark: [0.4, 0.2] }, { label: 'log', rate: null, spark: [] }] });
  assert.match(html, /<td class="num">80%<\/td>/);
  assert.match(html, /<td class="num">unknown<\/td>/);
  assert.match(html, /success rate now, with its path; higher is better/);
  assert.doesNotMatch(html, /exception rate now/);
  const [first, last] = html.match(/points="([^"]+)"/)[1].split(' ').map((p) => Number(p.split(',')[1]));
  assert.ok(last < first, 'a falling exception rate draws a rising success line');
});

const work = (id, d, projects, breaks = [], basis = 'writes') => ({ type: 'result', case: id, metric: 'tokens', trial: 1, value: Object.values(projects).reduce((a, b) => a + b, 0), status: 'ok', at: day(d), dims: { projects, basis, breaks } });

test('token spend follows the repo each session changed, not the folder it started in', () => {
  const rows = [rule('a', 1, 'outcome', 0, 1, { dims: { project: 'harness' } }), rule('b', 2, 'outcome', 1, 1, { dims: { project: 'harness' } }), tok('a', 1000), tok('b', 400)];
  const data = projectTokens(rows, { last: 10 }, [work('a', 1, { weave: 600, harness: 400 }), work('b', 2, { email: 400 }, [], 'tag')]);
  assert.equal(data.total, 1400);
  assert.equal(data.sessions, 2);
  assert.deepEqual(data.slices.map((s) => [s.label, s.tokens, s.reached, s.exception]), [['weave', 600, 600, 0], ['harness', 400, 400, 0], ['email', 400, 0, 400]]);
  assert.deepEqual(data.basis, { writes: 1000, tag: 400, none: 0 });
  const ring = renderChart({ id: 'p', title: 'P', question: 'Q?', form: 'doughnut', builder: 'project-tokens' }, data);
  assert.match(ring, /71% placed by the files a session changed/);
});

test('the rule type board joins dots, success rate and token impact, and lists untyped breaks instead of a rate', () => {
  const rows = [];
  for (let i = 0; i < 12; i++) rows.push(rule(`s${i}`, 1 + i, 'outcome', i % 4 === 0 ? 1 : 0), tok(`s${i}`, 100), rule(`s${i}`, 1 + i, 'untyped', i === 3 ? 1 : 0, 2));
  const breaks = [{ rule: 'inline-comments', name: 'Inline comment ban', at: day(12), what: 'charts.mjs' }, { rule: 'inline-comments', name: 'Inline comment ban', at: day(2), what: 'old.mjs' }];
  const data = typeBoard(rows, [work('s11', 12, { harness: 100 }, breaks.slice(0, 1)), work('s1', 2, { harness: 100 }, breaks.slice(1))], { metrics: ['outcome', 'untyped'], track: 'interactive', halfLife: 4, min: 1, days: 7 });
  const [outcome, untyped] = data.rows;
  assert.equal(outcome.checked, 12);
  assert.equal(outcome.exceptions, 3);
  assert.ok(outcome.success > 0 && outcome.success < 1);
  assert.deepEqual(outcome.tokens, { total: 1200, missed: 300 });
  assert.equal(untyped.success, undefined);
  assert.deepEqual(untyped.breaks.map((b) => b.what), ['charts.mjs']);
  const html = renderChart({ id: 'rule-types', title: 'Rule types', question: 'Q?', form: 'type-board', builder: 'type-board' }, data);
  assert.match(html, /Inline comment ban/);
  assert.match(html, /charts\.mjs/);
  assert.match(html, /25% of tokens/);
  assert.equal((html.match(/class="pct"/g) ?? []).length, 1);
  assert.doesNotMatch(html, /NaN|undefined/);
});

test('the work suite replays tokens with the repo split and the breaks', async () => {
  const { replay } = await import('../src/runners/replay.mjs');
  const { loadSuites } = await import('../src/repo.mjs');
  const { validateSuite } = await import('../src/schema.mjs');
  const suite = loadSuites(root).map((s) => s.suite).find((s) => s.name === 'harness-work');
  assert.deepEqual(validateSuite(suite), []);
  const [row] = replay({ suite, sessions: [{ id: 's1', at: day(1), tokens: 900, dims: { projects: { weave: 900 }, basis: 'writes', breaks: [] } }] });
  assert.deepEqual([row.metric, row.value, row.dims.projects.weave], ['tokens', 900, 900]);
});

const night = (d, held, dims = {}) => ({ type: 'result', case: 'sample-case', metric: 'held', trial: 1, value: held === null ? null : Number(held), status: held === null ? 'unknown' : 'ok', at: day(d), dims: { class: 'process escape', label: 'Sample case', counts: { held: 1, escaped: 0, 'left out': 0 }, escapes: [], ...dims } });
const firstSeen = { ...night(2, false, { recorded: true, escapes: [{ item: 'Row #7', reasons: ['no contact'] }] }), case: 'sample-case-recorded' };

test('process escapes keeps each case as one row of nights, newest last, with the failure that started it', () => {
  const runs = [
    probeRun('e1', 3, [night(3, true), firstSeen]),
    probeRun('e2', 4, [night(4, null)]),
    probeRun('e3', 5, [night(5, false, { note: 'Reads one table.', counts: { held: 0, escaped: 1, 'left out': 2 }, escapes: [{ item: 'Row #9', reasons: ['no activity', 'no next step'] }] })]),
  ];
  const data = processEscapes(runs, { last: 2 });
  assert.equal(data.at, day(5));
  assert.deepEqual(data.cases, [{ label: 'Sample case', nights: ['unknown', 'hit'], held: 0, scored: 1, counts: { held: 0, escaped: 1, 'left out': 2 }, escapes: [{ item: 'Row #9', reasons: ['no activity', 'no next step'] }], unsettled: [], unmeasured: null, note: 'Reads one table.', first: { at: day(2), escapes: [{ item: 'Row #7', reasons: ['no contact'] }] } }]);
  assert.deepEqual(processEscapes(runs, {}).cases[0].nights, ['kept', 'unknown', 'hit']);
  assert.match(processEscapes([], {}).missing, /harness-escapes/);
});

test('a night that could not be measured says so and never keeps the last good dot', () => {
  const runs = [probeRun('e1', 3, [night(3, true)]), probeRun('e2', 4, [night(4, null, { counts: {}, unmeasured: 'table answered <502>' })])];
  const data = processEscapes(runs, {});
  assert.deepEqual([data.cases[0].nights, data.cases[0].held, data.cases[0].scored], [['kept', 'unknown'], 1, 1]);
  const html = renderChart({ id: 'process-escapes', title: 'Process escapes', question: 'Q?', form: 'night-dots', builder: 'process-escapes' }, data);
  assert.ok(html.includes('last run not measured: table answered &lt;502&gt;'));
  assert.match(html, /Nothing to score, not settled or not measured/);
  assert.doesNotMatch(html, /last night|NaN|undefined/);
});

test('the charts command draws process escapes from harness-escapes history, and an unknown night is never drawn as kept', async () => {
  const { replay } = await import('../src/runners/replay.mjs');
  const { loadSuites } = await import('../src/repo.mjs');
  const { validateSuite } = await import('../src/schema.mjs');
  const suite = loadSuites(root).map((s) => s.suite).find((s) => s.name === 'harness-escapes');
  assert.deepEqual(validateSuite(suite), []);
  const { dims } = night(5, true, { note: 'Reads one table.', escapes: [{ item: 'Row #9', reasons: ['no <activity>'] }] });
  const results = replay({ suite, sessions: [{ id: 'sample-case', at: day(5), dims }, { id: 'sample-case-recorded', at: day(2), held: false, dims: firstSeen.dims }] });
  const dir = mkdtempSync(join(tmpdir(), 'charts-'));
  appendRun(dir, { header: { runId: 'e1', suite: 'harness-escapes', mode: 'replay', arm: 'nightly', startedAt: day(5), variant: {} }, results });
  const out = join(dir, 'escapes.html');
  const made = spawnSync('node', [cli, 'charts', 'process-escapes', '--history', dir, '--out', out], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const section = readFileSync(out, 'utf8').match(/<section id="process-escapes">.*?<\/section>/s)[0];
  for (const words of ['Sample case', '0 of 0 scored nights held; last run 1 held, 0 escaped, 0 left out', 'Row #9: no &lt;activity&gt;', 'First seen Nov 2', 'Row #7: no contact', 'Reads one table.']) assert.ok(section.includes(words), words);
  assert.equal(section.match(/<b class="unknown"/g).length, 1);
  assert.doesNotMatch(section, /<b class="kept"|NaN|undefined/);
});

test('a long list of escapes is cut to six with the rest counted', () => {
  const escapes = Array.from({ length: 11 }, (_, i) => ({ item: `Row #${i + 1}`, reasons: ['no picture'] }));
  const html = renderChart({ id: 'process-escapes', title: 'Process escapes', question: 'Q?', form: 'night-dots', builder: 'process-escapes' }, processEscapes([probeRun('e1', 3, [night(3, false, { escapes })])], {}));
  assert.equal(html.match(/<li>/g).length, 7);
  assert.match(html, /Row #6: no picture<\/li><li>5 more<\/li>/);
});

test('a night that is not settled names every open row and is never drawn or counted as held', () => {
  const unsettled = Array.from({ length: 8 }, (_, i) => `Row #${i + 1}`).concat('<Row> #9');
  const data = processEscapes([probeRun('e1', 3, [night(3, true)]), probeRun('e2', 4, [night(4, null, { unsettled })])], {});
  assert.deepEqual([data.cases[0].nights, data.cases[0].held, data.cases[0].scored], [['kept', 'unknown'], 1, 1]);
  const html = renderChart({ id: 'process-escapes', title: 'Process escapes', question: 'Q?', form: 'night-dots', builder: 'process-escapes' }, data);
  assert.ok(html.includes('Not settled, unclear with nothing attached: Row #1, Row #2, Row #3, Row #4, Row #5, Row #6, Row #7, Row #8, &lt;Row&gt; #9'));
  assert.match(html, /Nothing to score, not settled or not measured/);
  const settled = renderChart({ id: 'process-escapes', title: 'Process escapes', question: 'Q?', form: 'night-dots', builder: 'process-escapes' }, processEscapes([probeRun('e1', 3, [night(3, true)])], {}));
  assert.doesNotMatch(settled, /Not settled|undefined/);
});

const step = (text, owner = null, date = null) => ({ text, owner, date });
const ncRow = (n, over = {}) => {
  const { closed = false, ...dims } = over;
  return { type: 'result', case: `NC-00${n}`, metric: 'closed', trial: 1, value: Number(closed), status: 'ok', at: day(1), dims: { number: `NC-00${n}`, name: `Sample entry ${n}`, state: closed ? 'Closed' : 'Raised', unconfirmed: false, severity: 'Medium', area: 'Reports', words: 'why wasnt teh report sent', saidIn: 'chat', expected: 'A report at noon.', happened: 'No report.', correction: step('Sent by hand.', 'Agent', '2026-11-02'), cause: step('The list was never read.'), causeStanding: 'Proven', corrective: step(''), preventive: step(''), proofNeeded: '', eval: '', review: null, proof: '', evidence: '', log: '- Nov 1: raised.', repeatOf: null, repeats: 0, tasks: [], url: 'https://log.test/e/1', ...dims } };
};
const ncRun = (d, rows) => probeRun(`n${d}`, d, rows);

test('the nonconformance view puts open entries first, the most severe and oldest on top, and reads the newest run only', () => {
  const rows = [
    ncRow(1, { closed: true, area: 'Backups' }),
    { ...ncRow(2, { state: 'Checking' }), at: day(3) },
    { ...ncRow(3, { severity: 'Critical', repeatOf: 'NC-001' }), at: day(4) },
    { ...ncRow(4, { state: 'Raised' }), at: day(2) },
  ];
  const data = nonconformances([ncRun(4, [ncRow(9)]), ncRun(5, rows)]);
  assert.deepEqual(data.open.map((e) => [e.number, e.age]), [['NC-003', 1], ['NC-004', 3], ['NC-002', 2]]);
  assert.deepEqual(data.closed.map((e) => e.number), ['NC-001']);
  assert.deepEqual([data.repeats, data.oldest], [1, 3]);
  assert.deepEqual(data.byState, [['Raised', 2], ['Contained', 0], ['Cause found', 0], ['Action running', 0], ['Checking', 1], ['Closed', 1]]);
  assert.deepEqual(data.byArea, [['Reports', 3, 0], ['Backups', 0, 1]]);
  assert.match(nonconformances([]).missing, /harness-nonconformances/);
});

const NC_SPEC = { id: 'nonconformances', title: 'Nonconformances', question: 'Q?', form: 'nc-log', builder: 'nonconformances' };
const drawNc = (rows) => renderChart(NC_SPEC, nonconformances([ncRun(5, rows)]));

test('an entry opens in full, with its words as said and every mark in them escaped', () => {
  const html = drawNc([ncRow(1, { words: 'why <b>not</b>\nsecond line', evidence: '- **Run:** [log 7](https://log.test/7) and https://log.test/8\n\n| Night | Result |\n| --- | --- |\n| Nov 1 | <none> |', tasks: [{ name: 'Tasks#12', url: 'https://log.test/e/12' }], unconfirmed: true })]);
  assert.match(html, /<details[^>]*><summary>/);
  for (const words of ['why &lt;b&gt;not&lt;/b&gt;\nsecond line', '<strong>Run:</strong>', '<a href="https://log.test/7">log 7</a>', '<a href="https://log.test/8">https://log.test/8</a>', '<th>Night</th>', '<td>&lt;none&gt;</td>', 'Sent by hand.', 'Agent, Nov 2', 'Proven', 'Unconfirmed', '<a href="https://log.test/e/12">Tasks#12</a>', 'Nov 1: raised.']) assert.ok(html.includes(words), words);
  assert.doesNotMatch(html, /NaN|undefined|null|<none>/);
});

test('a part nobody filled in says so, and a link that is not https stays text', () => {
  const html = drawNc([ncRow(1, { evidence: '[x](javascript:alert(1))' })]);
  assert.ok(html.includes('Not filled in yet'));
  assert.doesNotMatch(html, /href="javascript/);
});

test('a crafted link never breaks out of its attribute, in any field', () => {
  const evil = '[log](https://x.test/(https://y/onmouseover=document.title=`x`//) https://x.test/**a**"onclick=1';
  const html = drawNc([ncRow(1, { cause: step(evil), evidence: `- ${evil}`, log: evil, expected: '**[b](https://x.test/b)**', area: '"><img src=x>', number: '"><b>', url: 'https://x.test/"onclick="1' })]);
  const tags = html.match(/<[^>]*>/g);
  for (const t of tags) assert.doesNotMatch(t.replace(/"[^"]*"/g, '""'), /\son\w+\s*=|<img/i, t);
  for (const [, href] of html.matchAll(/href="([^"]*)"/g)) assert.doesNotMatch(href, /[<>]/, href);
  assert.ok(html.includes('<strong><a href="https://x.test/b">b</a></strong>'));
  assert.doesNotMatch(html, /<a [^>]*<a /);
});

test('age counts calendar days, and a closed entry with no proof says so', () => {
  const late = { ...ncRow(1), at: '2026-11-04T21:00:00Z' };
  assert.equal(nonconformances([ncRun(5, [late])]).open[0].age, 1, 'raised yesterday afternoon');
  const html = drawNc([ncRow(2, { closed: true })]);
  assert.match(html, /<dt>Proof<\/dt><dd><span class="muted">Not filled in yet/);
  assert.match(html, /<span>Closed<\/span><strong>1</);
});

test('odd rows are counted and never print as NaN or null', () => {
  const data = nonconformances([ncRun(5, [{ ...ncRow(1, { state: null }), at: null }, ncRow(2, { state: 'Paused' })])]);
  assert.deepEqual(data.byState.slice(-2), [['No state', 1], ['Paused', 1]]);
  assert.doesNotMatch(renderChart(NC_SPEC, data), /NaN|null|undefined/);
});

test('a log with nothing open says so', () => {
  const html = drawNc([ncRow(1, { closed: true })]);
  assert.ok(html.includes('Nothing open'));
});

test('the charts command draws the newest harness-nonconformances run', async () => {
  const { replay } = await import('../src/runners/replay.mjs');
  const { loadSuites } = await import('../src/repo.mjs');
  const { validateSuite } = await import('../src/schema.mjs');
  const suite = loadSuites(root).map((s) => s.suite).find((s) => s.name === 'harness-nonconformances');
  assert.deepEqual(validateSuite(suite), []);
  const dir = mkdtempSync(join(tmpdir(), 'charts-'));
  appendRun(dir, { header: { runId: 'n1', suite: suite.name, mode: 'replay', arm: 'nightly', startedAt: day(5), variant: {} }, results: replay({ suite, sessions: [{ id: 'NC-001', at: day(1), closed: false, dims: ncRow(1).dims }] }) });
  const out = join(dir, 'nc.html');
  const made = spawnSync('node', [cli, 'charts', 'nonconformances', '--history', dir, '--out', out], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  assert.match(readFileSync(out, 'utf8'), /<section id="nonconformances">.*NC-001.*Sample entry 1/s);
});
