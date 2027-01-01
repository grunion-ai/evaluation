import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { HALF_LIFE, MIN_WEIGHTED } from './rules.mjs';

export const MIN_CELL = 10;
export const TURN_BANDS = [['Turn 1', 1], ['2-5', 5], ['6-20', 20], ['21+', Infinity]];
export const CONTEXT_BANDS = [['<150k', 150e3], ['150-250k', 250e3], ['250k+', Infinity]];

const round3 = (n) => Math.round(n * 1000) / 1000;
const sum = (rows, f) => rows.reduce((n, r) => n + f(r), 0);
const scored = (rows, metric, track) => rows.filter((r) => r.metric === metric && r.checked > 0 && (!track || r.track === track)).sort((a, b) => String(a.at).localeCompare(String(b.at)));
const tokenMap = (rows) => new Map(rows.filter((r) => r.metric === 'tokens' && r.value > 0).map((r) => [r.case, r.value]));
const NO_TOKENS = 'no session carries tokens; export the tokens metric with the rule rows';

export function ewSeries(rows, { num, den, gate = den, halfLife = HALF_LIFE, min = MIN_WEIGHTED }) {
  const decay = 0.5 ** (1 / halfLife);
  let n = 0;
  let d = 0;
  let g = 0;
  let index = 0;
  const points = [];
  for (const r of rows) {
    const weight = den(r);
    if (!weight) continue;
    n = n * decay + num(r);
    d = d * decay + weight;
    g = g * decay + gate(r);
    index += 1;
    if (g >= min) points.push({ index, at: r.at ?? null, value: round3(n / d) });
  }
  return points;
}

export function weightedLines(rows, { metrics, track, halfLife, min }) {
  return { unit: 'exception rate', series: metrics.map((name) => ({ name, points: ewSeries(scored(rows, name, track), { num: (r) => r.exceptions, den: (r) => r.checked, halfLife, min }) })) };
}

export function tokenWeightedOutcome(rows, { track, halfLife, min }) {
  const tokens = tokenMap(rows);
  const mine = scored(rows, 'outcome', track).filter((r) => !r.waivers && tokens.has(r.case));
  if (!mine.length) return { missing: NO_TOKENS };
  const reached = (r) => (r.exceptions ? 0 : 1);
  const tk = (r) => tokens.get(r.case);
  return {
    unit: 'reached share',
    sessions: mine.length,
    series: [
      { name: 'Weighted by tokens', points: ewSeries(mine, { num: (r) => tk(r) * reached(r), den: tk, gate: () => 1, halfLife, min }) },
      { name: 'Per session', points: ewSeries(mine, { num: reached, den: () => 1, halfLife, min }) },
    ],
  };
}

const monday = (at) => {
  const d = new Date(at);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(5, 10);
};

export function weeklyTokens(rows, { track }) {
  const tokens = tokenMap(rows);
  const mine = scored(rows, 'outcome', track).filter((r) => tokens.has(r.case));
  if (!mine.length) return { missing: NO_TOKENS };
  const weeks = new Map();
  for (const r of mine) {
    const parts = weeks.get(monday(r.at)) ?? [0, 0];
    parts[r.exceptions ? 1 : 0] += tokens.get(r.case);
    weeks.set(monday(r.at), parts);
  }
  return { parts: ['Reached', 'Unreached'], unit: 'tokens', bars: [...weeks].sort(([a], [b]) => a.localeCompare(b)).map(([label, parts]) => ({ label, parts })) };
}

export function typeSplit(rows, { metrics, track }) {
  return {
    rows: metrics.map((label) => {
      const mine = rows.filter((r) => r.metric === label && r.checked !== undefined && (!track || r.track === track));
      const checked = sum(mine, (r) => r.checked);
      const exceptions = sum(mine, (r) => r.exceptions);
      return { label, checked, exceptions, waivers: sum(mine, (r) => r.waivers), exempt: sum(mine, (r) => r.exempt), share: checked ? round3(exceptions / checked) : null };
    }),
  };
}

const band = (bands, v) => bands.findIndex(([, top]) => v <= top);

export function turnContextGrid(rows, { metric = 'response' }) {
  const turns = rows.filter((r) => r.metric === metric && r.checked > 0 && r.dims?.turn);
  if (!turns.length) return { missing: 'no turn rows; export the harness-turns suite' };
  const cells = TURN_BANDS.map(() => CONTEXT_BANDS.map(() => ({ n: 0, hits: 0 })));
  for (const r of turns) {
    const cell = cells[band(TURN_BANDS, r.dims.turn)][CONTEXT_BANDS.findIndex(([, top]) => (r.dims.context ?? 0) < top)];
    cell.n += r.checked;
    cell.hits += r.exceptions;
  }
  return { rowLabels: TURN_BANDS.map(([l]) => l), colLabels: CONTEXT_BANDS.map(([l]) => l), cells: cells.map((row) => row.map(({ n, hits }) => ({ n, rate: n >= MIN_CELL ? round3(hits / n) : null }))) };
}

export function ruleScorecard(rows, { metrics, track, halfLife, min }) {
  return {
    rows: weightedLines(rows, { metrics, track, halfLife, min }).series.map(({ name, points }) => ({ label: name, rate: points.at(-1)?.value ?? null, spark: points.map((p) => p.value) })),
  };
}

export function headlineTiles(rows, opts) {
  return { tiles: ruleScorecard(rows, opts).rows.map(({ label, rate }) => ({ label, value: rate === null ? null : round3(1 - rate) })) };
}

export function caseArmGrid(runs, { metric }) {
  const arms = Object.keys(runs);
  if (!arms.length || arms.some((a) => !runs[a])) return { missing: 'pass --suite, --baseline and --candidate' };
  const cases = [...new Set(arms.flatMap((a) => runs[a].filter((r) => r.metric === metric).map((r) => r.case)))];
  const cell = (arm, id) => {
    const mine = runs[arm].filter((r) => r.metric === metric && r.case === id && r.status === 'ok');
    return { passed: sum(mine, (r) => r.value), trials: mine.length };
  };
  return { arms, metric, rows: cases.map((label) => ({ label, cells: arms.map((a) => cell(a, label)) })) };
}

const at = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
const verdictOf = (v) => (v === 1 || v === true || /^pass$/i.test(String(v)) ? 'pass' : v === 0 || v === false || /^fail$/i.test(String(v)) ? 'fail' : null);

export function agreementMatrix(pairs, { label = 'label', verdict = 'verdict' }) {
  const known = pairs.map((p) => [verdictOf(at(p, label)), verdictOf(at(p, verdict))]).filter(([l, v]) => l && v);
  if (!known.length) return { missing: 'no pairs with a human label and a judge verdict; pass --pairs' };
  const count = (l, v) => known.filter(([a, b]) => a === l && b === v).length;
  const m = { passPass: count('pass', 'pass'), passFail: count('pass', 'fail'), failPass: count('fail', 'pass'), failFail: count('fail', 'fail') };
  return { ...m, agree: m.passPass + m.failFail, n: known.length };
}

export function lastEval(rows, headers, { metrics, track, halfLife, min }) {
  const runs = [...headers].sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
  const last = runs.at(-1);
  if (!last) return { missing: 'no eval run in history yet' };
  const day = (h) => String(h.startedAt).slice(0, 10);
  const prior = runs.findLast((h) => day(h) < day(last));
  const rate = (mine) => ewSeries(mine, { num: (r) => r.exceptions, den: (r) => r.checked, halfLife, min });
  const items = metrics.map((label) => {
    const mine = scored(rows, label, track);
    const points = rate(mine);
    const now = points.at(-1)?.value ?? null;
    const previous = prior ? rate(mine.filter((r) => String(r.at) < String(prior.startedAt))).at(-1)?.value ?? null : points.at(-1 - HALF_LIFE)?.value ?? null;
    const change = now === null || previous === null ? null : round3(now - previous);
    return { label, now, previous, change, direction: change === null ? 'unknown' : change < 0 ? 'improved' : change > 0 ? 'worse' : 'flat' };
  });
  return { date: day(last), runId: last.runId, basis: prior ? `eval of ${day(prior)}` : `${HALF_LIFE} scored sessions earlier`, items };
}

export const PROJECT_SLICES = 6;

const outcomeOf = (r) => (!r?.checked ? 'unknown' : r.exceptions ? 'exception' : 'reached');
const blank = (label) => ({ label, tokens: 0, sessions: 0, reached: 0, exception: 0, unknown: 0 });

function rankSlices(by) {
  const ranked = [...by.values()].sort((a, b) => b.tokens - a.tokens);
  const rest = ranked.slice(PROJECT_SLICES);
  const other = rest.reduce((a, s) => ({ label: 'other', tokens: a.tokens + s.tokens, sessions: a.sessions + s.sessions, reached: a.reached + s.reached, exception: a.exception + s.exception, unknown: a.unknown + s.unknown }), blank('other'));
  return [...ranked.slice(0, PROJECT_SLICES), ...(rest.length ? [other] : [])];
}

function workTokens(rows, work, { last }) {
  const outcome = new Map(rows.filter((r) => r.metric === 'outcome').map((r) => [r.case, r]));
  const mine = work.filter((r) => r.value > 0 && Object.keys(r.dims?.projects ?? {}).length).sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-last);
  const by = new Map();
  const basis = { writes: 0, tag: 0, none: 0 };
  for (const r of mine) {
    const state = outcomeOf(outcome.get(r.case));
    basis[r.dims.basis in basis ? r.dims.basis : 'none'] += r.value;
    for (const [label, spent] of Object.entries(r.dims.projects)) {
      const s = by.get(label) ?? blank(label);
      s.tokens += spent;
      s.sessions += 1;
      s[state] += spent;
      by.set(label, s);
    }
  }
  return { sessions: mine.length, total: sum(mine, (r) => r.value), slices: rankSlices(by), basis };
}

export function projectTokens(rows, { last = HALF_LIFE * 3, track }, work = []) {
  if (work.some((r) => r.dims?.projects)) return workTokens(rows, work, { last });
  const tokens = tokenMap(rows);
  const mine = rows.filter((r) => r.metric === 'outcome' && r.checked !== undefined && tokens.has(r.case) && (!track || r.track === track)).sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-last);
  if (!mine.length) return { missing: NO_TOKENS };
  if (!mine.some((r) => r.dims?.project)) return { missing: 'no session carries a project; export dims.project with the rule rows' };
  const by = new Map();
  for (const r of mine) {
    const label = r.dims?.project ?? 'unknown';
    const s = by.get(label) ?? blank(label);
    const spent = tokens.get(r.case);
    s.tokens += spent;
    s.sessions += 1;
    s[outcomeOf(r)] += spent;
    by.set(label, s);
  }
  return { sessions: mine.length, total: sum(mine, (r) => tokens.get(r.case)), slices: rankSlices(by) };
}

export const DOTS = 50;

export function typeBoard(rows, work, { metrics, track, halfLife = HALF_LIFE, min, last = HALF_LIFE * 3, days = 7 }) {
  const tokens = tokenMap(rows);
  const newest = work.reduce((m, r) => (String(r.at) > m ? String(r.at) : m), '');
  const from = newest ? new Date(Date.parse(newest) - days * 864e5).toISOString() : '';
  return {
    days,
    last,
    rows: metrics.map((label) => {
      const mine = scored(rows, label, track);
      const recent = mine.slice(-last);
      const base = { label, sessions: recent.length, checked: sum(recent, (r) => r.checked), exceptions: sum(recent, (r) => r.exceptions), waivers: sum(recent, (r) => r.waivers) };
      if (label === 'untyped') {
        const breaks = work.filter((r) => String(r.at) >= from).flatMap((r) => r.dims?.breaks ?? []).sort((a, b) => String(b.at).localeCompare(String(a.at)));
        return { ...base, breaks };
      }
      const points = ewSeries(mine, { num: (r) => r.exceptions, den: (r) => r.checked, halfLife, min });
      const now = points.at(-1)?.value;
      const before = points.at(-1 - halfLife)?.value;
      const spent = label === 'outcome' ? recent.filter((r) => tokens.has(r.case)) : [];
      return {
        ...base,
        success: now === undefined ? null : round3(1 - now),
        change: now === undefined || before === undefined ? null : round3(before - now),
        spark: points.map((p) => round3(1 - p.value)),
        ...(spent.length ? { tokens: { total: sum(spent, (r) => tokens.get(r.case)), missed: sum(spent.filter((r) => r.exceptions), (r) => tokens.get(r.case)) } } : {}),
      };
    }),
  };
}

const probeState = (r) => (r.status !== 'ok' ? 'unknown' : r.value ? 'live' : 'down');

export function connectorStatus(runs, { last = 30 }) {
  const probes = runs.map((r) => r.results.filter((x) => x.metric === 'live')).filter((r) => r.length);
  if (!probes.length) return { missing: 'no connector probe run in history' };
  const recent = probes.slice(-Number(last)).flat().filter((r) => r.status === 'ok');
  const groups = new Map();
  const counts = { live: 0, down: 0, unknown: 0 };
  for (const r of [...probes.at(-1)].sort((a, b) => (a.dims?.order ?? 99) - (b.dims?.order ?? 99) || a.case.localeCompare(b.case))) {
    const checks = recent.filter((x) => x.case === r.case);
    const state = probeState(r);
    counts[state] += 1;
    const group = r.dims?.group ?? 'Other';
    groups.set(group, [...(groups.get(group) ?? []), { id: r.case, label: r.dims?.label ?? r.case, order: r.dims?.order ?? 99, state, detail: r.dims?.detail ?? '', live: checks.filter((x) => x.value).length, checks: checks.length }]);
  }
  return { at: probes.at(-1)[0].at ?? runs.at(-1).header.startedAt, counts, groups: [...groups].map(([label, nodes]) => ({ label, nodes })) };
}

export function savesWeekly(runs) {
  const last = runs.filter((r) => r.results.some((x) => x.metric === 'captured')).at(-1);
  if (!last) return { missing: 'no saves run in history; export the harness-saves suite' };
  const value = (id, metric) => last.results.find((x) => x.case === id && x.metric === metric)?.value ?? 0;
  const rows = last.results.filter((x) => x.metric === 'captured').sort((a, b) => a.case.localeCompare(b.case));
  const sources = [...new Set(rows.flatMap((r) => Object.keys(r.dims?.sources ?? {})))].sort();
  return {
    at: last.header.startedAt,
    sources,
    weeks: rows.map((r) => ({ week: r.case, label: r.dims?.label ?? r.case, captured: r.value ?? 0, used: value(r.case, 'used'), parts: sources.map((s) => r.dims?.sources?.[s] ?? 0) })),
  };
}

const nightState = (r) => (r.status !== 'ok' ? 'unknown' : r.value ? 'kept' : 'hit');

export function processEscapes(runs, { last = 30 }) {
  const rows = runs.flatMap((r) => r.results.filter((x) => x.metric === 'held'));
  const nights = rows.filter((r) => !r.dims?.recorded);
  if (!nights.length) return { missing: 'no escape run in history; export the harness-escapes suite' };
  return {
    at: nights.at(-1).at,
    cases: [...Map.groupBy(nights, (r) => r.case)].map(([id, all]) => {
      const recent = all.slice(-Number(last));
      const { label = id, counts = {}, escapes = [], unsettled = [], unmeasured = null, note = null } = recent.at(-1).dims ?? {};
      const scoredNights = recent.filter((r) => r.status === 'ok');
      const first = rows.find((r) => r.dims?.recorded && r.case === `${id}-recorded`);
      return { label, nights: recent.map(nightState), held: scoredNights.filter((r) => r.value).length, scored: scoredNights.length, counts, escapes, unsettled, unmeasured, note, first: first ? { at: first.at, escapes: first.dims.escapes ?? [] } : null };
    }),
  };
}

const NC_STATES = ['Raised', 'Contained', 'Cause found', 'Action running', 'Checking', 'Closed'];
const NC_SEVERITIES = ['Critical', 'High', 'Medium', 'Low'];
const DAY_MS = 864e5;
const dayNumber = (at) => Date.parse(new Date(at).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })) / DAY_MS;

export function nonconformances(runs) {
  const last = runs.filter((r) => r.results.some((x) => x.metric === 'closed')).at(-1);
  if (!last) return { missing: 'no nonconformance run in history; export the harness-nonconformances suite' };
  const entries = last.results.filter((x) => x.metric === 'closed').map((r) => ({ ...r.dims, state: r.dims?.state ?? 'No state', raisedAt: r.at, age: r.at ? Math.max(0, dayNumber(last.header.startedAt) - dayNumber(r.at)) : 0 }));
  const isClosed = (e) => e.state === 'Closed';
  const rank = (e) => NC_SEVERITIES.indexOf(e.severity) + 1 || NC_SEVERITIES.length + 1;
  const open = entries.filter((e) => !isClosed(e)).sort((a, b) => rank(a) - rank(b) || String(a.raisedAt).localeCompare(String(b.raisedAt)));
  const closed = entries.filter(isClosed).sort((a, b) => String(b.raisedAt).localeCompare(String(a.raisedAt)));
  return {
    at: last.header.startedAt,
    open,
    closed,
    repeats: entries.filter((e) => e.repeatOf).length,
    oldest: open.length ? Math.max(...open.map((e) => e.age)) : 0,
    byState: [...new Set([...NC_STATES, ...entries.map((e) => e.state)])].map((s) => [s, entries.filter((e) => e.state === s).length]),
    byArea: [...Map.groupBy(entries, (e) => e.area ?? 'No area')].map(([area, es]) => [area, es.filter((e) => !isClosed(e)).length, es.filter(isClosed).length]).sort((a, b) => b[1] - a[1] || b[2] - a[2] || a[0].localeCompare(b[0])),
  };
}

export const BUILDERS = {
  nonconformances: (ctx) => nonconformances(ctx.nonconformanceRuns ?? []),
  'process-escapes': (ctx, p) => processEscapes(ctx.escapeRuns ?? [], p),
  'saves-weekly': (ctx) => savesWeekly(ctx.savesRuns ?? []),
  'connector-status': (ctx, p) => connectorStatus(ctx.connectorRuns, p),
  'last-eval': (ctx, p) => lastEval(ctx.rows, ctx.headers, p),
  'project-tokens': (ctx, p) => projectTokens(ctx.rows, p, ctx.workRows ?? []),
  'type-board': (ctx, p) => typeBoard(ctx.rows, ctx.workRows ?? [], p),
  'token-weighted-outcome': (ctx, p) => tokenWeightedOutcome(ctx.rows, p),
  'weighted-lines': (ctx, p) => weightedLines(ctx.rows, p),
  'weekly-tokens': (ctx, p) => weeklyTokens(ctx.rows, p),
  'type-split': (ctx, p) => typeSplit(ctx.rows, p),
  'turn-context-grid': (ctx, p) => turnContextGrid(ctx.turnRows, p),
  'rule-scorecard': (ctx, p) => ruleScorecard(ctx.rows, p),
  'headline-tiles': (ctx, p) => headlineTiles(ctx.rows, p),
  'case-arm-grid': (ctx, p) => caseArmGrid(ctx.runs, p),
  'agreement-matrix': (ctx, p) => agreementMatrix(ctx.pairs, p),
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const pct = (v) => (v === null || v === undefined ? 'unknown' : `${Math.round(v * 1000) / 10}%`);
const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
const DASH = ['', '6 4', '2 3', '8 3 2 3'];
const legend = (names) => `<p class="legend">${names.map((n, i) => `<span><svg width="22" height="8"><line x1="0" y1="4" x2="22" y2="4" stroke="${SERIES[i % 4]}" stroke-width="2" stroke-dasharray="${DASH[i % 4]}"/></svg>${esc(n)}</span>`).join('')}</p>`;
const polyline = (values, { w, h, top = 1 }) => values.map((v, i) => `${(values.length > 1 ? (i * w) / (values.length - 1) : w / 2).toFixed(1)},${(h - (v / top) * h).toFixed(1)}`).join(' ');

function line({ series, unit }) {
  const drawn = series.filter((s) => s.points.length);
  if (!drawn.length) return '<p class="empty">No data: too few scored sessions for a weighted rate</p>';
  const top = Math.min(1, Math.max(0.1, Math.ceil(Math.max(...drawn.flatMap((s) => s.points.map((p) => p.value))) * 10) / 10));
  const W = 600;
  const H = 180;
  const grid = [0, 0.5, 1].map((f) => `<line x1="40" x2="${40 + W}" y1="${10 + H - f * H}" y2="${10 + H - f * H}" class="rule"/><text x="34" y="${14 + H - f * H}" text-anchor="end">${pct(f * top)}</text>`).join('');
  const lines = series.map((s, i) => (s.points.length ? `<g transform="translate(40 10)"><polyline fill="none" stroke="${SERIES[i % 4]}" stroke-width="2" stroke-dasharray="${DASH[i % 4]}" points="${polyline(s.points.map((p) => p.value), { w: W, h: H, top })}"/></g>` : '')).join('');
  const first = drawn[0].points[0].at?.slice(0, 10) ?? '';
  const last = drawn[0].points.at(-1).at?.slice(0, 10) ?? '';
  return `${legend(series.map((s) => `${s.name} ${pct(s.points.at(-1)?.value ?? null)}`))}<svg class="wide" viewBox="0 0 660 215" role="img" aria-label="${esc(unit)} over sessions">${grid}${lines}<text x="40" y="208">${esc(first)}</text><text x="640" y="208" text-anchor="end">${esc(last)}</text></svg>`;
}

const millions = (n) => `${Math.round(n / 1e5) / 10}M`;

function stackedBar({ bars, parts }) {
  const top = Math.max(...bars.map((b) => b.parts[0] + b.parts[1]), 1);
  const step = 600 / bars.length;
  const width = Math.min(28, step - 4);
  const every = Math.ceil(bars.length / 11);
  const labelled = (i) => i === bars.length - 1 || (i % every === 0 && bars.length - 1 - i >= every / 2);
  const shown = bars.map((_, i) => i).filter(labelled);
  const rects = bars.map((b, i) => {
    const x = 40 + i * step + (step - width) / 2;
    const [a, c] = b.parts.map((v) => (v / top) * 170);
    return `<rect x="${x.toFixed(1)}" y="${(190 - a).toFixed(1)}" width="${width.toFixed(1)}" height="${a.toFixed(1)}" fill="var(--s3)"/><rect x="${x.toFixed(1)}" y="${(188 - a - c).toFixed(1)}" width="${width.toFixed(1)}" height="${c.toFixed(1)}" fill="var(--s2)"/>${labelled(i) ? `<text${(shown.length - 1 - shown.indexOf(i)) % 2 === 1 ? ' class="alt"' : ''} x="${(x + width / 2).toFixed(1)}" y="206" text-anchor="middle">${esc(b.label)}</text>` : ''}`;
  }).join('');
  return `<p class="legend"><span><i style="background:var(--s3)"></i>${esc(parts[0])}</span><span><i style="background:var(--s2)"></i>${esc(parts[1])}</span><span>tallest bar ${millions(top)}</span></p><svg class="wide" viewBox="0 0 660 215" role="img" aria-label="tokens per week by outcome"><line x1="40" x2="640" y1="190" y2="190" class="rule"/>${rects}</svg>`;
}

function dotGrid({ rows }) {
  return `<p class="legend"><span><i style="background:var(--s3)"></i>Kept</span><span><i style="background:var(--s2)"></i>Exception</span><span>one dot = 2% of checked units</span></p>${rows.map((r) => {
    const hits = r.share === null ? 0 : Math.round(r.share * 50);
    const dots = r.share === null ? '<span class="muted">unknown</span>' : Array.from({ length: 50 }, (_, i) => `<b class="${i < hits ? 'hit' : 'kept'}"></b>`).join('');
    return `<div class="row"><span>${esc(r.label)}</span><div class="dots">${dots}</div><span>${pct(r.share)} of ${r.checked}, ${r.waivers} waived, ${r.exempt} exempt</span></div>`;
  }).join('')}`;
}

function heatGrid({ rowLabels, colLabels, cells }) {
  const head = `<tr><th></th>${colLabels.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>`;
  const body = cells.map((row, i) => `<tr><th>${esc(rowLabels[i])}</th>${row.map((c) => (c.rate === null ? `<td class="muted">n ${c.n}</td>` : `<td style="background:color-mix(in srgb, var(--s2) ${Math.round(c.rate * 70)}%, transparent)">${pct(c.rate)}<small> n ${c.n}</small></td>`)).join('')}</tr>`).join('');
  return `<table class="grid">${head}${body}</table><p class="legend"><span>darker cell = higher exception rate; a cell under ${MIN_CELL} turns shows its count only</span></p>`;
}

const success = (v) => (v === null || v === undefined ? null : 1 - v);

function scorecard({ rows }) {
  const path = (spark) => {
    const ok = spark.map(success);
    const lo = Math.min(...ok);
    const span = Math.max(Math.max(...ok) - lo, 0.01);
    return polyline(ok.map((v) => v - lo), { w: 140, h: 22, top: span });
  };
  return `<table class="card">${rows.map((r, i) => `<tr><th>${esc(r.label)}</th><td class="num">${pct(success(r.rate))}</td><td>${r.spark.length > 1 ? `<svg width="140" height="24" viewBox="0 0 140 24"><polyline fill="none" stroke="${SERIES[i % 4]}" stroke-width="1.5" points="${path(r.spark)}"/></svg>` : ''}</td></tr>`).join('')}</table><p class="legend"><span>success rate now, with its path; higher is better</span></p>`;
}

function tiles({ tiles: list }) {
  return `<div class="tiles">${list.map((t) => `<div><span>${esc(t.label)} kept</span><strong>${pct(t.value)}</strong></div>`).join('')}</div>`;
}

function caseGrid({ arms, rows, metric }) {
  const cell = (c) => (c.trials ? `<td style="background:color-mix(in srgb, var(--s3) ${Math.round((c.passed / c.trials) * 60) + 8}%, transparent)">${c.passed}/${c.trials}</td>` : '<td class="muted">unknown</td>');
  return `<table class="grid"><tr><th>${esc(metric ?? '')}</th>${arms.map((a) => `<th>${esc(a)}</th>`).join('')}</tr>${rows.map((r) => `<tr><th>${esc(r.label)}</th>${r.cells.map(cell).join('')}</tr>`).join('')}</table><p class="legend"><span>trials passed per case</span></p>`;
}

function agreement(m) {
  return `<table class="grid"><tr><th></th><th>Judge pass</th><th>Judge fail</th></tr><tr><th>Human pass</th><td class="agree">${m.passPass}</td><td class="split">${m.passFail}</td></tr><tr><th>Human fail</th><td class="split">${m.failPass}</td><td class="agree">${m.failFail}</td></tr></table><p class="legend"><span>Agreement ${m.agree} of ${m.n}</span></p>`;
}

const points = (v) => `${Math.abs(Math.round(v * 1000) / 10)} points`;

function findings({ date, runId, basis, items }) {
  const line = (i) => {
    const moved = i.direction === 'unknown' ? 'no earlier rate to compare' : i.direction === 'flat' ? `flat against ${pct(i.previous)}` : `${i.direction} ${points(i.change)} from ${pct(i.previous)}`;
    return `<tr class="${i.direction}"><th>${esc(i.label)}</th><td class="num">${pct(i.now)}</td><td>${moved}</td></tr>`;
  };
  return `<p class="when"><strong>${esc(date)}</strong> run ${esc(runId)}, compared with ${esc(basis)}</p><table class="card">${items.map(line).join('')}</table><p class="legend"><span>exception rate per rule type; a lower rate is an improvement</span></p>`;
}

const RING = 2 * Math.PI;

function doughnut({ slices, total, sessions, basis }) {
  let turn = 0;
  const arc = (r, share, colour, width) => {
    const c = RING * r;
    const drawn = `<circle r="${r}" cx="90" cy="90" fill="none" stroke="${colour}" stroke-width="${width}" stroke-dasharray="${(share * c).toFixed(2)} ${(c - share * c).toFixed(2)}" stroke-dashoffset="${(-turn * c).toFixed(2)}" transform="rotate(-90 90 90)"/>`;
    turn += share;
    return drawn;
  };
  const outer = slices.map((s, i) => arc(70, s.tokens / total, `var(--p${(i % 7) + 1})`, 26)).join('');
  turn = 0;
  const inner = slices.flatMap((s) => [['reached', 'var(--s3)'], ['exception', 'var(--s2)'], ['unknown', 'var(--line)']].map(([k, colour]) => arc(48, s[k] / total, colour, 10))).join('');
  const share = (v, of) => (of ? `${Math.round((v / of) * 100)}%` : '0%');
  const rows = slices.map((s, i) => `<tr><th><i style="background:var(--p${(i % 7) + 1})"></i>${esc(s.label)}</th><td>${millions(s.tokens)}</td><td>${share(s.tokens, total)}</td><td>${share(s.reached, s.tokens)}</td><td>${share(s.exception, s.tokens)}</td><td>${share(s.unknown, s.tokens)}</td></tr>`).join('');
  return `<div class="ring"><svg viewBox="0 0 180 180" width="180" height="180" role="img" aria-label="token spend by project">${outer}${inner}<text x="90" y="88" text-anchor="middle" class="big">${millions(total)}</text><text x="90" y="104" text-anchor="middle">${sessions} sessions</text></svg><table class="spend"><tr><th>Project</th><th>Tokens</th><th>Share</th><th>Reached</th><th>Exception</th><th>Unknown</th></tr>${rows}</table></div><p class="legend"><span><i style="background:var(--s3)"></i>Reached</span><span><i style="background:var(--s2)"></i>Exception</span><span><i style="background:var(--line)"></i>Unknown</span><span>inner ring splits each project's tokens by outcome</span></p>${basis ? `<p class="legend"><span>${share(basis.writes, total)} placed by the files a session changed, ${share(basis.tag, total)} by its session-log tag, ${share(basis.none, total)} unplaced</span></p>` : ''}`;
}

const TYPE_NAMES = {
  response: ['Response', 'chat replies kept to the response rule'],
  outcome: ['Outcome', 'sessions that reached their goal'],
  log: ['Session log', 'sessions logged to Net'],
  untyped: ['Code and git rules', 'inline comment ban, checkout hygiene, GitHub account pin'],
};
const shortDay = (at) => new Date(at).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric' });
const BREAKS_SHOWN = 6;

function dotsOf(r) {
  if (!r.checked) return '<p class="muted">nothing checked</p>';
  const hits = r.exceptions ? Math.max(1, Math.round((r.exceptions / r.checked) * DOTS)) : 0;
  return `<div class="dots" role="img" aria-label="${r.exceptions} exceptions in ${r.checked} checked">${Array.from({ length: DOTS }, (_, i) => `<b class="${i < hits ? 'hit' : 'kept'}"></b>`).join('')}</div>`;
}

function spark(values) {
  if (values.length < 2) return '';
  const lo = Math.min(...values);
  const span = Math.max(Math.max(...values) - lo, 0.01);
  return `<svg width="120" height="28" viewBox="0 0 120 28" aria-hidden="true"><polyline fill="none" stroke="var(--s3)" stroke-width="1.5" points="${polyline(values.map((v) => v - lo), { w: 120, h: 24, top: span })}"/></svg>`;
}

function rateCell(r) {
  const moved = r.change === null ? 'no earlier rate' : r.change === 0 ? 'flat' : `${r.change > 0 ? 'up' : 'down'} ${points(r.change)}`;
  return `<div class="rate"><span class="pct">${pct(r.success)}</span><span class="muted">success, ${moved}</span>${spark(r.spark)}</div>`;
}

function impactCell(r) {
  if (!r.tokens) return '<div class="impact muted">no token cost measured</div>';
  const share = r.tokens.total ? Math.round((r.tokens.missed / r.tokens.total) * 100) : 0;
  return `<div class="impact"><strong>${millions(r.tokens.missed)}</strong><span class="muted">on sessions that missed their goal, ${share}% of tokens</span></div>`;
}

function breaksCell(r, days) {
  if (!r.breaks.length) return `<div class="breaks muted">no breaks in ${days} days</div>`;
  const items = r.breaks.slice(0, BREAKS_SHOWN).map((b) => `<li><span class="when">${esc(shortDay(b.at))}</span><span>${esc(b.name ?? b.rule)}</span><code>${esc(b.what)}</code></li>`).join('');
  const more = r.breaks.length > BREAKS_SHOWN ? `<li class="muted">${r.breaks.length - BREAKS_SHOWN} more</li>` : '';
  return `<div class="breaks"><strong>${r.breaks.length} break${r.breaks.length === 1 ? '' : 's'} in ${days} days</strong><ul>${items}${more}</ul></div>`;
}

function typeBoardForm({ rows, days, last }) {
  return `<div class="board">${rows.map((r) => {
    const [name, about] = TYPE_NAMES[r.label] ?? [r.label, ''];
    const count = `${r.exceptions} of ${r.checked} broke${r.waivers ? `, ${r.waivers} waived` : ''}`;
    const tail = r.label === 'untyped' ? breaksCell(r, days) : rateCell(r) + impactCell(r);
    return `<div class="band${r.label === 'untyped' ? ' listed' : ''}"><div class="name"><h3>${esc(name)}</h3><span class="muted">${esc(about)}</span></div><div class="units">${dotsOf(r)}<span class="muted">${count}</span></div>${tail}</div>`;
  }).join('')}</div><p class="legend"><span><i style="background:var(--s3)"></i>Kept</span><span><i style="background:var(--s2)"></i>Exception</span><span>one dot is 2% of the units checked in the last ${last} scored sessions; success is the weighted rate</span></p>`;
}

const STATE_WORD = { live: 'Live', down: 'Down', unknown: 'Unknown' };
const STATE_DASH = { live: '', down: '5 4', unknown: '1 4' };
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function statusMap({ at, counts, groups }) {
  const ROW = 62;
  let y = 4;
  const drawn = groups.map((g) => {
    const heading = `<text x="136" y="${y + 12}">${esc(g.label)}</text>`;
    y += 20;
    const nodes = g.nodes.map((n) => {
      const top = y;
      y += ROW;
      return { ...n, top, mid: top + (ROW - 8) / 2 };
    });
    y += 6;
    return { heading, nodes };
  });
  const hub = y / 2;
  const node = (n) => `<path class="link ${n.state}" stroke-dasharray="${STATE_DASH[n.state]}" d="M88 ${hub} C 112 ${hub}, 112 ${n.mid}, 136 ${n.mid}"/><rect class="node ${n.state}" stroke-dasharray="${STATE_DASH[n.state]}" x="136" y="${n.top}" width="280" height="${ROW - 8}" rx="6"/><text class="name" x="146" y="${n.top + 17}">${n.order < 99 ? `${n.order}. ` : ''}${esc(n.label)}</text><circle class="dot ${n.state}" cx="${n.state === 'unknown' ? 346 : 366}" cy="${n.top + 13}" r="4"/><text class="name" x="408" y="${n.top + 17}" text-anchor="end">${STATE_WORD[n.state]}</text><text x="146" y="${n.top + 33}">${esc(clip(n.detail, 46))}</text><text x="146" y="${n.top + 47}">live in ${n.live} of ${n.checks} checks</text>`;
  return `<p class="when"><strong>${counts.live} live</strong>, ${counts.down} down, ${counts.unknown} unknown at ${esc(String(at).slice(0, 16).replace('T', ' '))} UTC</p><div class="scroll"><svg class="map" viewBox="0 0 420 ${y}" role="img" aria-label="connector status map"><rect class="node hub" x="4" y="${hub - 18}" width="84" height="36" rx="6"/><text class="name" x="46" y="${hub + 4}" text-anchor="middle">Session</text>${drawn.map((g) => g.heading + g.nodes.map(node).join('')).join('')}</svg></div><p class="legend"><span>numbers give the order a session checks the sources; a dashed link is down, a dotted link was not checked</span></p>`;
}

const PART_FILL = ['var(--p1)', 'var(--p4)', 'var(--p2)', 'var(--p3)'];

function weekBars({ sources, weeks }) {
  const top = Math.max(1, ...weeks.map((w) => w.captured));
  const step = 600 / Math.max(1, weeks.length);
  const width = Math.min(30, (step - 8) / 1.5);
  const thin = width / 2;
  const scale = (v) => (v / top) * 150;
  const bars = weeks.map((w, i) => {
    const x = 40 + i * step + (step - width - thin - 2) / 2;
    let y = 190;
    const stack = w.parts.map((v, j) => {
      const h = scale(v);
      y -= h;
      return h ? `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${width.toFixed(1)}" height="${h.toFixed(1)}" fill="${PART_FILL[j % PART_FILL.length]}"/>` : '';
    }).join('');
    const uh = scale(w.used);
    const ux = x + width + 2;
    return `${stack}<text x="${(x + width / 2).toFixed(1)}" y="${(y - 4).toFixed(1)}" text-anchor="middle">${w.captured}</text><rect x="${ux.toFixed(1)}" y="${(190 - uh).toFixed(1)}" width="${thin.toFixed(1)}" height="${uh.toFixed(1)}" fill="var(--s3)"/><text x="${(ux + thin / 2).toFixed(1)}" y="${(186 - uh).toFixed(1)}" text-anchor="middle" class="used">${w.used}</text><text x="${(x + (width + thin) / 2).toFixed(1)}" y="206" text-anchor="middle">${esc(w.week.slice(5))}</text>`;
  }).join('');
  const saves = sum(weeks, (w) => w.captured);
  const used = sum(weeks, (w) => w.used);
  const keys = sources.map((s, j) => `<span><i style="background:${PART_FILL[j % PART_FILL.length]}"></i>${esc(s)}</span>`).join('');
  return `<p class="when"><strong>${saves} saves</strong>, ${used} used over ${weeks.length} weeks</p><p class="legend">${keys}<span><i style="background:var(--s3)"></i>Used</span><span>weeks start Monday; the thin bar counts saves a session linked that week</span></p><svg class="wide" viewBox="0 0 660 215" role="img" aria-label="saves per week by source, with saves used"><line x1="40" x2="640" y1="190" y2="190" class="rule"/>${bars}</svg>`;
}

const escapeText = (e) => `${esc(e.item)}: ${e.reasons.map(esc).join(', ')}`;

function nightDots({ at, cases }) {
  const rows = cases.map((c) => {
    const tally = c.unmeasured ? `not measured: ${esc(c.unmeasured)}` : Object.entries(c.counts).map(([k, n]) => `${n} ${esc(k)}`).join(', ');
    const more = c.escapes.length - BREAKS_SHOWN;
    const open = c.escapes.slice(0, BREAKS_SHOWN).map((e) => `<li>${escapeText(e)}</li>`).join('') + (more > 0 ? `<li>${more} more</li>` : '');
    const first = c.first ? `<p class="question">First seen ${esc(shortDay(c.first.at))}. ${c.first.escapes.map(escapeText).join('; ')}</p>` : '';
    return `<div class="nights"><strong>${esc(c.label)}</strong><div class="dots">${c.nights.map((n) => `<b class="${n}"></b>`).join('')}</div><span class="muted">${c.held} of ${c.scored} scored nights held; last run ${tally}</span>${open ? `<ul>${open}</ul>` : ''}${c.unsettled.length ? `<span class="open">Not settled, unclear with nothing attached: ${c.unsettled.map(esc).join(', ')}</span>` : ''}${first}${c.note ? `<p class="question">${esc(c.note)}</p>` : ''}</div>`;
  }).join('');
  return `<p class="when">Last run ${esc(String(at).slice(0, 16).replace('T', ' '))} UTC</p>${rows}<p class="legend"><span><i style="background:var(--s3)"></i>Held</span><span><i style="background:var(--s2)"></i>Escaped</span><span><i style="background:var(--s4)"></i>Nothing to score, not settled or not measured</span><span>one dot is one night, newest on the right</span></p>`;
}

const MARKS = /\*\*(.+?)\*\*|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|https:\/\/[^\s<>()"]*[^\s<>()".,;:*]/g;
const anchor = (href, text) => `<a href="${esc(href)}">${esc(text)}</a>`;

function inline(s) {
  let out = '';
  let from = 0;
  for (const m of String(s).matchAll(MARKS)) {
    const [whole, bold, text, href] = m;
    out += esc(String(s).slice(from, m.index)) + (bold ? `<strong>${inline(bold)}</strong>` : href ? anchor(href, text) : anchor(whole, whole));
    from = m.index + whole.length;
  }
  return out + esc(String(s).slice(from));
}

const cells = (line, tag) => `<tr>${line.replace(/^\||\|$/g, '').split('|').map((c) => `<${tag}>${inline(c.trim())}</${tag}>`).join('')}</tr>`;

const lineKind = (l) => (!l.trim() ? 'gap' : l.startsWith('|') ? 'table' : /^- /.test(l) ? 'list' : 'text');
const DRAWN = {
  gap: () => '',
  table: ([head, ...rows]) => `<div class="scroll"><table><thead>${cells(head, 'th')}</thead><tbody>${rows.filter((l) => !/^[|\s:-]+$/.test(l)).map((l) => cells(l, 'td')).join('')}</tbody></table></div>`,
  list: (lines) => `<ul>${lines.map((l) => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>`,
  text: (lines) => `<p>${lines.map(inline).join('<br>')}</p>`,
};

function markdown(text) {
  const blocks = [];
  for (const line of String(text ?? '').trim().split('\n')) {
    const kind = lineKind(line);
    if (blocks.at(-1)?.kind === kind) blocks.at(-1).lines.push(line);
    else blocks.push({ kind, lines: [line] });
  }
  return blocks.map(({ kind, lines }) => DRAWN[kind](lines)).join('');
}

const wholeDay = (d) => shortDay(`${String(d).slice(0, 10)}T12:00:00Z`);
const days = (n) => (n === 0 ? 'today' : n === 1 ? '1 day' : `${n} days`);
const unfilled = '<span class="muted">Not filled in yet</span>';
const part = (label, body, note = '') => `<div class="part"><dt>${label}</dt><dd>${body || unfilled}${note ? `<small>${esc(note)}</small>` : ''}</dd></div>`;
const plain = (v) => (String(v ?? '').trim() ? inline(v) : '');
const who = (s) => [s?.owner, s?.date && wholeDay(s.date)].filter(Boolean).join(', ');

function ncEntry(e) {
  const at = NC_STATES.indexOf(e.state);
  const marks = [e.severity && `<b class="${/Critical|High/.test(e.severity) ? 'hot' : ''}">${esc(e.severity)}</b>`, e.area && esc(e.area), e.repeatOf && `Repeat of ${esc(e.repeatOf)}`, e.repeats > 0 && `${e.repeats} later repeat${e.repeats === 1 ? '' : 's'}`, e.unconfirmed && 'Unconfirmed', e.state === 'Closed' ? e.closedOn && `closed ${wholeDay(e.closedOn)}` : !e.raisedAt ? 'no date' : e.age ? `open ${days(e.age)}` : 'raised today'].filter(Boolean);
  const steps = `<span class="steps" role="img" aria-label="step ${at + 1} of ${NC_STATES.length}">${NC_STATES.map((_, i) => `<i class="${i <= at ? 'on' : ''}"></i>`).join('')}</span>`;
  const links = [e.url && `<a href="${esc(e.url)}">Entry in Net</a>`, ...(e.tasks ?? []).map((t) => `<a href="${esc(t.url)}">${esc(t.name)}</a>`)].filter(Boolean).join(', ');
  return `<details class="nc"><summary><span class="no">${esc(e.number)}</span><span class="what"><strong>${esc(e.name)}</strong><span class="marks">${marks.join('<i></i>')}</span></span><span class="state">${esc(e.state)}${steps}</span></summary><blockquote>${esc(e.words ?? '')}</blockquote><p class="question">${esc(e.saidIn ?? '')}</p><dl>${[
    part('Expected', plain(e.expected)),
    part('What happened', plain(e.happened), [e.firstSeen && `First seen ${wholeDay(e.firstSeen)}`, e.unnoticed > 0 && `Unnoticed for ${days(e.unnoticed)}`, e.found?.replace(/\.$/, '')].filter(Boolean).join('. ')),
    part('Correction', plain(e.correction?.text), who(e.correction)),
    part('Cause', plain(e.cause?.text), [e.causeStanding, who(e.cause)].filter(Boolean).join('. ')),
    part('Corrective action', plain(e.corrective?.text), who(e.corrective)),
    part('Preventive action', plain(e.preventive?.text), who(e.preventive)),
    part('Proof needed', plain(e.proofNeeded), [e.review && `Review ${wholeDay(e.review)}`, e.eval && `Eval ${e.eval}`].filter(Boolean).join('. ')),
    ...(e.proof || e.state === 'Closed' ? [part('Proof', plain(e.proof))] : []),
    part('Evidence', markdown(e.evidence)),
    part('Log', markdown(e.log)),
    ...(links ? [part('Records', links)] : []),
  ].join('')}</dl></details>`;
}

function ncLog({ at, open, closed, repeats, oldest, byState, byArea }) {
  const top = Math.max(1, ...byState.map(([, n]) => n), ...byArea.map(([, o, c]) => o + c));
  const bar = (n, cls) => (n ? `<i class="${cls}" style="width:${(n / top) * 100}%"></i>` : '');
  const states = byState.map(([s, n]) => `<div><span>${esc(s)}</span><span class="bar">${bar(n, s === 'Closed' ? 'kept' : 'hit')}</span><b>${n}</b></div>`).join('');
  const areas = byArea.map(([a, o, c]) => `<div><span>${esc(a)}</span><span class="bar">${bar(o, 'hit')}${bar(c, 'kept')}</span><b>${o + c}</b></div>`).join('');
  const tiles = [['Open', open.length], ['Closed', closed.length], ['Repeats', repeats], ['Oldest open', open.length ? days(oldest) : 'none']].map(([label, v]) => `<div><span>${label}</span><strong>${v}</strong></div>`).join('');
  return `<p class="when">Log read ${esc(String(at).slice(0, 16).replace('T', ' '))} UTC</p>${open.length ? open.map(ncEntry).join('') : '<p class="empty">Nothing open</p>'}<div class="nc-counts"><div class="tiles">${tiles}</div><div class="bars"><h3>By state</h3>${states}</div><div class="bars"><h3>By area</h3>${areas}</div></div><p class="legend"><span><i style="background:var(--s2)"></i>Open</span><span><i style="background:var(--s3)"></i>Closed</span><span>Press an entry to open it in full</span></p>${closed.length ? `<h3>Closed</h3>${closed.map(ncEntry).join('')}` : ''}`;
}

export const FORMS = { 'nc-log': ncLog, findings, doughnut, line, 'stacked-bar': stackedBar, 'dot-grid': dotGrid, 'heat-grid': heatGrid, scorecard, tiles, 'case-grid': caseGrid, 'agreement-matrix': agreement, 'status-map': statusMap, 'type-board': typeBoardForm, 'week-bars': weekBars, 'night-dots': nightDots };

export function validateChart(spec) {
  const errs = [];
  const where = `chart ${spec.id ?? '?'}`;
  for (const f of ['id', 'title', 'question']) if (!spec[f]) errs.push(`${where}: ${f} is required`);
  if (!FORMS[spec.form]) errs.push(`${where}: form must be one of ${Object.keys(FORMS).join(', ')}`);
  if (!BUILDERS[spec.builder]) errs.push(`${where}: builder must be one of ${Object.keys(BUILDERS).join(', ')}`);
  return errs;
}

export const loadCharts = (root) =>
  readdirSync(join(root, 'charts')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(root, 'charts', f), 'utf8'))).sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));

export function renderChart(spec, data) {
  const body = data.missing ? `<p class="empty">No data: ${esc(data.missing)}</p>` : FORMS[spec.form](data);
  return `<section id="${esc(spec.id)}"><h2>${esc(spec.title)}</h2><p class="question">${esc(spec.question)}</p>${body}</section>`;
}

const LIGHT = '--bg:#f1f0ea;--panel:#fbfaf6;--ink:#101214;--ink2:#55595c;--line:#dcdad2;--s1:#101214;--s2:#d9452b;--s3:#5167ff;--s4:#8d9093;--p1:#5167ff;--p2:#d9452b;--p3:#8f9bff;--p4:#101214;--p5:#8d9093;--p6:#2b3bb8;--p7:#f2a58e';
const DARK = '--bg:#101214;--panel:#191c1f;--ink:#f1f0ea;--ink2:#a9acae;--line:#343739;--s1:#f1f0ea;--s2:#ff7a59;--s3:#7f90ff;--s4:#6c7073;--p1:#7f90ff;--p2:#ff7a59;--p3:#c7cfff;--p4:#f1f0ea;--p5:#6c7073;--p6:#3d50e0;--p7:#f2a58e';

const STYLE = `:root{color-scheme:light dark;${LIGHT}}
:root[data-theme=light]{color-scheme:light}
@media (prefers-color-scheme: dark){:root:not([data-theme=light]){${DARK}}}
:root[data-theme=dark]{color-scheme:dark;${DARK}}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 Manrope,"Manrope Fallback",Arial,Helvetica,sans-serif;overflow-x:clip;padding-block:24px 56px;padding-left:max(5vw,16px,env(safe-area-inset-left,0px));padding-right:max(5vw,16px,env(safe-area-inset-right,0px))}
header,main{max-width:1240px;margin:0 auto}
header{display:grid;gap:6px;padding-bottom:20px;margin-bottom:20px;border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:8px;font-weight:800;font-size:18px;letter-spacing:-.02em;color:var(--ink)}
.fish{width:26px;height:26px;color:var(--ink)}
h1{font-size:clamp(32px,4vw + 12px,52px);line-height:1.05;letter-spacing:-.035em;font-weight:800;margin:10px 0 0}
.built{color:var(--ink2);margin:0;font-size:14px}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr));gap:14px}
section{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:18px;overflow-x:auto}
section:first-of-type{grid-column:1/-1}
h2{font-size:19px;line-height:1.2;letter-spacing:-.02em;font-weight:800;margin:0}
.question,.legend,.muted,small{color:var(--ink2);font-size:13px}
text{fill:var(--ink2);font-size:12px;font-family:inherit}
svg.wide text{font-size:15px}
.question{margin:4px 0 14px}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px;margin:8px 0}
.legend span{display:inline-flex;align-items:center;gap:6px}
.legend i{width:10px;height:10px;border-radius:2px}
svg{max-width:100%;overflow:visible}
.scroll{overflow-x:auto}
.rule{stroke:var(--line)}
.empty{color:var(--ink2);padding:32px 0;text-align:center}
.row{display:grid;grid-template-columns:72px 1fr;gap:4px 10px;align-items:center;margin-bottom:10px}
.row span:last-child{grid-column:2;font-size:13px;color:var(--ink2)}
.dots{display:flex;flex-wrap:wrap;gap:2px}
.dots b{width:8px;height:8px;border-radius:50%}
.kept{background:var(--s3)}.hit{background:var(--s2)}.dots .unknown{background:var(--s4)}
.nights{display:grid;gap:6px}.nights+.nights{margin-top:16px}.nights .question{margin:0}.nights .open{font-size:13px}.nights ul{margin:0;padding-left:18px;font-size:13px}
table{border-collapse:separate;border-spacing:3px;width:100%}
th{font-weight:500;text-align:left;font-size:13px;color:var(--ink2)}
.grid td{text-align:center;padding:8px 4px;border-radius:4px;font-variant-numeric:tabular-nums}
.agree{background:color-mix(in srgb,var(--s3) 35%,transparent)}.split{background:color-mix(in srgb,var(--s2) 45%,transparent)}
.num{font-variant-numeric:tabular-nums;font-size:20px;font-weight:800;white-space:nowrap}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(9em,1fr));gap:8px}
.tiles div{background:var(--bg);border-radius:8px;padding:10px 12px}
.tiles span{display:block;font-size:13px;color:var(--ink2)}
.tiles strong{font-size:26px;font-weight:800}
.when{margin:0 0 8px}
.when strong{font-weight:800}
.improved td:last-child{color:var(--s3)}.worse td:last-child{color:var(--s2)}
.ring{display:flex;flex-wrap:wrap;gap:16px;align-items:center}
.big{font-size:18px;fill:var(--ink);font-weight:800}
.spend{flex:1;min-width:260px;font-size:13px;font-variant-numeric:tabular-nums}
.spend td{text-align:right}
.spend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px}
.link{fill:none;stroke-width:1.5}.node{fill:var(--bg);stroke-width:1.5}.hub{stroke:var(--ink2)}
.link.live,.node.live{stroke:var(--s3)}.link.down,.node.down{stroke:var(--s2)}.link.unknown,.node.unknown{stroke:var(--s4)}
.dot.live{fill:var(--s3)}.dot.down{fill:var(--s2)}.dot.unknown{fill:var(--s4)}
text.name{fill:var(--ink);font-size:13px;font-weight:500}
#rule-types{grid-column:1/-1}
.board{display:grid;gap:0;container-type:inline-size}
.band{display:grid;grid-template-columns:minmax(0,190px) minmax(0,1fr) minmax(0,190px) minmax(0,200px);gap:8px 20px;align-items:center;padding:14px 0;border-top:1px solid var(--line)}
.band:first-child{border-top:0}
.band.listed{grid-template-columns:minmax(0,190px) minmax(0,1fr) minmax(0,410px)}
.name h3{font-size:16px;font-weight:800;letter-spacing:-.01em;margin:0}
.name span,.units>span,.rate span.muted,.impact span{display:block;font-size:13px}
.units .dots{display:grid;grid-template-columns:repeat(25,8px);gap:3px;margin-bottom:6px}
.rate .pct{display:block;font-size:30px;font-weight:800;line-height:1.1;font-variant-numeric:tabular-nums}
.impact strong{display:block;font-size:22px;font-weight:800;color:var(--s2)}
.breaks ul{list-style:none;margin:6px 0 0;padding:0;display:grid;gap:4px;font-size:13px}
.breaks li{display:grid;grid-template-columns:48px max-content minmax(0,1fr);gap:10px;align-items:baseline}
.breaks code{font-size:12px;overflow-wrap:anywhere;color:var(--ink2)}
.breaks .when{color:var(--ink2);white-space:nowrap}
@container (max-width:760px){.band,.band.listed{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.band .name{grid-column:1/-1}.band .units{grid-column:1/-1}.band.listed .breaks{grid-column:1/-1}}
#nonconformances{grid-column:1/-1}
#nonconformances h3{font-size:15px;font-weight:800;margin:0 0 6px}
.nc{border-top:1px solid var(--line)}
.nc summary{display:grid;grid-template-columns:64px minmax(0,1fr) auto;gap:4px 14px;align-items:center;padding:12px 0;cursor:pointer;list-style:none}
.nc summary::-webkit-details-marker{display:none}
.nc summary:focus-visible{outline:2px solid var(--s3);outline-offset:2px;border-radius:4px}
.nc .no{font-weight:800;font-variant-numeric:tabular-nums}
.nc .what strong{display:block;font-size:16px;font-weight:800;line-height:1.3}
.nc .marks{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;font-size:13px;color:var(--ink2)}
.nc .marks i{width:3px;height:3px;border-radius:50%;background:var(--s4)}
.nc .marks b{font-weight:500}.nc .marks .hot{color:var(--s2);font-weight:800}
.nc .state{font-size:13px;text-align:right}
.nc .steps{display:flex;gap:3px;justify-content:flex-end;margin-top:4px}
.nc .steps i{width:16px;height:5px;border-radius:2px;background:var(--line)}.nc .steps .on{background:var(--s3)}
.nc blockquote{margin:4px 0 0;padding:12px 14px;background:var(--bg);border-radius:8px;font-size:16px;white-space:pre-line;overflow-wrap:anywhere}
.nc dl{display:grid;gap:12px;margin:0 0 18px}
.nc .part{display:grid;grid-template-columns:150px minmax(0,1fr);gap:4px 14px}
.nc dt{font-weight:800;font-size:13px}.nc dd{margin:0;overflow-wrap:anywhere}.nc dd small{display:block;margin-top:2px}
.nc dd ul{margin:0;padding-left:18px}.nc dd p{margin:0 0 8px}
.nc a{color:var(--s3)}.nc table{border-spacing:0;font-size:13px;min-width:460px;overflow-wrap:normal}.nc th,.nc td{padding:4px 12px 4px 0;border-bottom:1px solid var(--line);vertical-align:top;text-align:left}
.nc-counts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:20px;border-top:1px solid var(--line);padding-top:16px;margin-top:4px}
.nc-counts .tiles{grid-template-columns:1fr 1fr}.nc-counts .tiles strong{font-size:22px}
.bars>div{display:grid;grid-template-columns:118px minmax(0,1fr) 24px;gap:10px;align-items:center;font-size:13px;padding:2px 0}
.bars .bar{display:flex;height:8px}.bars .bar i{height:8px;border-radius:2px}.bars b{text-align:right;font-variant-numeric:tabular-nums}
@media (max-width:600px){.nc summary{grid-template-columns:minmax(0,1fr) auto}.nc .what{grid-column:1/-1;grid-row:2}.nc .part{grid-template-columns:minmax(0,1fr)}}
svg.map{min-width:400px}
@media (max-width:600px){svg.wide text{font-size:24px}svg.wide text.alt{display:none}section{padding:14px}.spend{min-width:0;display:block;overflow-x:auto}.num{font-size:17px}h2{font-size:18px}}`;

const FISH = 'M7466 7694 c-227 -42 -596 -156 -821 -254 c-427 -186 -893 -477 -1282 -802 l-101 -85 l-64 13 c-183 38 -539 51 -698 25 c-201 -32 -304 -85 -304 -154 c0 -29 10 -46 63 -103 c123 -131 197 -282 220 -449 c16 -110 16 -108 -42 -177 c-262 -310 -583 -747 -937 -1278 c-220 -330 -239 -344 -518 -380 c-296 -38 -480 -77 -659 -142 c-127 -46 -173 -112 -120 -173 c16 -19 64 -40 185 -81 c324 -108 475 -180 527 -249 c58 -75 130 -311 176 -575 c23 -138 39 -173 82 -191 c23 -10 35 -9 63 4 c29 14 42 34 93 139 c100 209 177 441 220 663 c12 61 27 134 32 162 l10 53 l72 21 c649 190 1193 453 1887 915 c175 116 340 235 495 356 c33 -47 61 -99 83 -156 c25 -62 35 -76 58 -86 c53 -25 132 36 230 181 c78 114 197 397 234 553 c4 18 8 37 13 55 c487 494 826 1022 1012 1577 c69 208 107 373 109 476 c1 86 0 88 -32 120 c-31 32 -35 33 -120 35 c-48 1 -123 -5 -166 -13z M6855 7201 c51 24 129 24 181 0 c89 -41 140 -152 114 -247 c-31 -109 -157 -185 -257 -154 c-196 62 -220 317 -38 401z';

const builtLine = (built) => (built ? `<p class="built">Built ${esc(new Date(built).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))} ET</p>` : '');

export function renderPage(items, { title, built = null }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="claude:viewport-fit-sides" content="cover"><title>${esc(title)}</title><link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;800&display=swap" rel="stylesheet"><style>${STYLE}</style></head><body><header><div class="brand"><svg class="fish" viewBox="0 0 1024 1024" aria-hidden="true"><g transform="translate(0,1024) scale(0.1,-0.1)" fill="currentColor"><path d="${FISH}"/></g></svg>grunion</div><h1>${esc(title)}</h1>${builtLine(built)}</header><main>${items.map(({ spec, data }) => renderChart(spec, data)).join('')}</main></body></html>\n`;
}
