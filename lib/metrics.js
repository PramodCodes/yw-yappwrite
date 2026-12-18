// Metrics for every notes-model call: one "metrics" line in the debug log per call, with tokens,
// latency, whether the JSON was valid, and cost. "Copy metrics" in the side panel turns those lines
// into tables to paste (docs/benchmark.md). API keys are never part of a metrics line.

import * as dlog from './log.js';
import { currentModel } from './settings.js';
import { TASK_TITLES } from '../bench/score.js';

const PRICE_URL = 'https://openrouter.ai/api/v1/models'; // public list, no key needed
const PRICE_TTL_MS = 24 * 3600 * 1000;
let pricePromise = null;

/** OpenRouter's public price list, cached for a day: Map id → { in, out } in $ per token. */
async function priceList() {
  if (!pricePromise) {
    pricePromise = (async () => {
      const cached = (await chrome.storage.local.get('priceCache')).priceCache;
      if (cached && Date.now() - cached.at < PRICE_TTL_MS) return new Map(cached.list);
      const res = await fetch(PRICE_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = ((await res.json()).data || []).map((m) => [m.id, { in: Number(m.pricing?.prompt), out: Number(m.pricing?.completion) }]);
      await chrome.storage.local.set({ priceCache: { at: Date.now(), list } });
      return new Map(list);
    })().catch((e) => {
      pricePromise = null;
      dlog.warn('metrics', `couldn't read list prices for cost estimates (${e.message})`);
      return new Map();
    });
  }
  return pricePromise;
}

/** List price for a model, matched by OpenRouter id, or by its name without the vendor prefix (dots and dashes alike). */
async function listPrice(provider, model) {
  if (!model || provider === 'ollama') return null;
  const list = await priceList();
  if (list.has(model)) return list.get(model);
  const key = (id) => id.split('/').pop().toLowerCase().replace(/[.:]/g, '-');
  const want = key(model);
  for (const [id, p] of list) if (key(id) === want && Number.isFinite(p.in)) return p;
  return null;
}

/**
 * Wraps one completeJSON call and logs its metrics line, also when it fails.
 * task: 'append' | 'shorter' | 'rewrite' | 'refine'. extra: fields added to the line (sample, check…).
 */
export async function withMetrics({ task, settings, extra = {}, evaluate }, call) {
  const calls = [];
  let current = {};
  const attempts = [];
  const hooks = {
    onUsage: (u) => Object.assign(current, u), // providers send running totals: keep the latest
    onAttempt: ({ attempt, errors }) => {
      calls.push(current);
      current = {};
      attempts.push({ attempt, valid: !errors });
    },
  };
  const t0 = performance.now();
  let error = null;
  let verdict = {};
  try {
    const value = await call(hooks);
    if (evaluate) verdict = evaluate(value);
    return value;
  } catch (e) {
    error = e;
    throw e;
  } finally {
    if (Object.keys(current).length) calls.push(current);
    const latency_ms = Math.round(performance.now() - t0);
    const prompt_tokens = calls.reduce((a, c) => a + (c.input || 0), 0) || null;
    const completion_tokens = calls.reduce((a, c) => a + (c.output || 0), 0) || null;
    const line = {
      task,
      model: currentModel(settings),
      provider: settings.provider,
      ...extra,
      attempts: attempts.length,
      valid_json_first_try: attempts[0]?.valid ?? false,
      valid_after_retry: !!attempts.find((a) => a.valid),
      latency_ms,
      prompt_tokens,
      completion_tokens,
      cost_usd: null,
      cost_source: 'unknown',
    };
    Object.assign(line, verdict);
    if (error) {
      if (extra.sample) line.success = false;
      line.error = error.name === 'AbortError' ? 'timed out' : String(error.message).slice(0, 200);
    }
    // The line is logged without waiting for a price lookup, so the caller isn't slowed down.
    logLine(line, calls).catch(() => {});
  }
}

async function logLine(line, calls) {
  if (calls.length && calls.every((c) => typeof c.cost === 'number')) {
    line.cost_usd = round(calls.reduce((a, c) => a + c.cost, 0));
    line.cost_source = 'provider';
  } else if (line.prompt_tokens != null || line.completion_tokens != null) {
    const p = await listPrice(line.provider, line.model);
    if (p) {
      line.cost_usd = round((line.prompt_tokens || 0) * p.in + (line.completion_tokens || 0) * p.out);
      line.cost_source = 'estimate (OpenRouter list price)';
    }
  }
  if (line.provider === 'ollama') {
    line.cost_usd = 0;
    line.cost_source = 'local';
  }
  dlog.info('metrics', `metrics ${JSON.stringify(line)}`);
}

const round = (n) => Math.round(n * 1e7) / 1e7;

// ---------- tables for "Copy metrics" ----------

const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : '');
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const title = (task) => TASK_TITLES[task] || (task === 'refine' ? 'Refine (other)' : task);

export function metricsLines() {
  const out = [];
  for (const e of dlog.logEntries()) {
    if (e.stage !== 'metrics' || !e.message.startsWith('metrics {')) continue;
    try {
      out.push({ at: e.at, ...JSON.parse(e.message.slice(8)) });
    } catch {}
  }
  return out;
}

/** Markdown: the results table (sample runs only, in the agreed layout), then every call. */
export function metricsMarkdown(lines = metricsLines()) {
  const out = [];
  const bench = lines.filter((l) => l.sample && !l.test);
  if (bench.length) {
    out.push('Results (sample runs from the debug panel)', '');
    out.push('| Task | Model | Runs | Success % | Valid JSON first try % | Valid after retry % | Avg latency (s) | Avg cost per run ($) |');
    out.push('|---|---|---:|---:|---:|---:|---:|---:|');
    const models = [...new Set(bench.map((l) => l.model))];
    const row = (name, model, rows) => {
      const costs = rows.map((r) => r.cost_usd).filter((c) => c != null);
      const est = rows.some((r) => String(r.cost_source).startsWith('estimate'));
      out.push(`| ${name} | ${model} | ${rows.length} | ${pct(rows.filter((r) => r.success).length, rows.length)} | ${pct(rows.filter((r) => r.valid_json_first_try).length, rows.length)} | ${pct(rows.filter((r) => r.valid_after_retry).length, rows.length)} | ${(avg(rows.map((r) => r.latency_ms)) / 1000).toFixed(1)} | ${costs.length ? `${avg(costs).toFixed(5)}${est ? ' (est.)' : ''}${costs.length < rows.length ? '*' : ''}` : 'n/a'} |`);
    };
    for (const task of ['append', 'shorter', 'rewrite']) for (const m of models) {
      const rows = bench.filter((l) => l.task === task && l.model === m);
      if (rows.length) row(title(task), m, rows);
    }
    for (const m of models) row('**Overall**', m, bench.filter((l) => l.model === m));
    const failed = bench.filter((l) => !l.success);
    if (failed.length) out.push('', 'Failed runs:', '', ...failed.map((l) => `- ${l.model} · ${title(l.task)} · ${l.sample}: ${l.error || l.why || 'failed'}`));
    out.push('');
  }
  out.push('Every model call (live updates too)', '');
  out.push('| Time | Task | Sample | Model | Attempts | Valid first try | Valid after retry | Latency (s) | Prompt tokens | Completion tokens | Cost ($) | Success |');
  out.push('|---|---|---|---|---:|---|---|---:|---:|---:|---:|---|');
  for (const l of lines) {
    const time = new Date(l.at).toLocaleTimeString([], { hour12: false });
    const cost = l.cost_usd == null ? 'n/a' : `${l.cost_usd}${String(l.cost_source).startsWith('estimate') ? ' (est.)' : ''}`;
    const ok = l.test ? 'test call' : l.sample ? (l.success ? 'yes' : 'no') : (l.error ? `error: ${l.error}` : '');
    out.push(`| ${time} | ${title(l.task)} | ${l.sample || 'live'} | ${l.model} | ${l.attempts} | ${l.valid_json_first_try ? 'yes' : 'no'} | ${l.valid_after_retry ? 'yes' : 'no'} | ${(l.latency_ms / 1000).toFixed(1)} | ${l.prompt_tokens ?? 'n/a'} | ${l.completion_tokens ?? 'n/a'} | ${cost} | ${ok} |`);
  }
  if (!lines.length) out.push('| (no model calls yet) |||||||||||| ');
  return out.join('\n');
}
