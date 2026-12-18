#!/usr/bin/env node
// Baseline benchmark for the notes model. Runs fixed tasks on two (or more) models through the
// extension's own prompt, schema and validation code (lib/prompts.js, lib/structured.js,
// lib/notes-schema.js) and writes a Markdown table plus raw JSON logs. See docs/benchmark.md.
//
//   OPENROUTER_API_KEY=sk-or-... node bench/run.mjs
//
// Keys come from environment variables or bench/.env (ignored by git). Nothing secret is written
// to the results.

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendPrompt, refinePrompt, FINAL_REWRITE } from '../lib/prompts.js';
import { completeJSON, SchemaError } from '../lib/structured.js';
import { itemsToMarkdown } from '../lib/notes-schema.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

// ---------- options ----------

const HELP = `Usage: node bench/run.mjs [options]

  --models <list>    Models to compare, comma separated, as provider:model
                     (default: the ones in bench/models.json)
  --config <file>    A models file instead of bench/models.json
  --runs <n>         Runs per task, per sample, per model (default 5)
  --tasks <list>     append,shorter,rewrite (default: all three)
  --samples <list>   Sample ids from bench/samples (default: all)
  --out <dir>        Where to write results (default bench/results/<date-time>)
  --prices           Only print current OpenRouter prices for the models, then stop
  --dry-run          Print the plan and the number of model calls, then stop
  --mock             Self-test with a fake model (no network, no cost)
  --verbose          Show the extension's own debug log lines

Providers: openrouter (default), anthropic, openai, gemini, compat, litellm, ollama.
Keys: OPENROUTER_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, COMPAT_API_KEY,
LITELLM_API_KEY (env vars or bench/.env). Base URLs: COMPAT_URL, LITELLM_URL, OLLAMA_URL.`;

function parseArgs(argv) {
  const opts = { runs: 5, tasks: ['append', 'shorter', 'rewrite'] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--models') opts.models = val();
    else if (a === '--config') opts.config = val();
    else if (a === '--runs') opts.runs = Math.max(1, parseInt(val(), 10) || 1);
    else if (a === '--tasks') opts.tasks = val().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--samples') opts.samples = val().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out') opts.out = val();
    else if (a === '--prices') opts.prices = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--mock') opts.mock = true;
    else if (a === '--verbose') opts.verbose = true;
    else throw new Error(`Unknown option ${a}. Try --help.`);
  }
  return opts;
}

function loadDotEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

// ---------- models ----------

const KEY_ENV = {
  openrouter: 'OPENROUTER_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  compat: 'COMPAT_API_KEY',
  litellm: 'LITELLM_API_KEY',
  ollama: null,
};

function loadModels(opts) {
  let list;
  if (opts.models) {
    list = opts.models.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
      const i = s.indexOf(':');
      const [provider, model] = i > 0 && KEY_ENV[s.slice(0, i)] !== undefined ? [s.slice(0, i), s.slice(i + 1)] : ['openrouter', s];
      return { provider, model };
    });
  } else {
    const file = resolve(opts.config || join(HERE, 'models.json'));
    list = JSON.parse(readFileSync(file, 'utf8')).models;
  }
  return list.map((m) => {
    if (KEY_ENV[m.provider] === undefined) throw new Error(`Unknown provider "${m.provider}" for ${m.model}`);
    return { label: m.label || m.model, ...m };
  });
}

/** The settings object the extension's lib/llm.js expects, built from one models entry. */
function settingsFor(m) {
  const key = KEY_ENV[m.provider] ? process.env[KEY_ENV[m.provider]] || '' : '';
  return {
    provider: m.provider,
    [`${m.provider}Key`]: key,
    [`${m.provider}Model`]: m.model,
    compatUrl: m.url || process.env.COMPAT_URL || 'http://localhost:1234/v1',
    litellmUrl: m.url || process.env.LITELLM_URL || 'http://localhost:4000',
    ollamaUrl: m.url || process.env.OLLAMA_URL || 'http://localhost:11434',
  };
}

/** Current OpenRouter prices in $ per million tokens, from its public model list (no key needed). */
async function openRouterPrices() {
  const res = await fetch('https://openrouter.ai/api/v1/models');
  if (!res.ok) throw new Error(`OpenRouter model list: HTTP ${res.status}`);
  const data = await res.json();
  const out = new Map();
  for (const m of data.data || []) {
    const p = m.pricing || {};
    out.set(m.id, { in: Number(p.prompt) * 1e6, out: Number(p.completion) * 1e6, name: m.name });
  }
  return out;
}

// ---------- tasks ----------

// The quick button's exact text, read from the side panel so the benchmark can't drift from it.
function quickPrompt(label) {
  const html = readFileSync(join(ROOT, 'sidepanel/sidepanel.html'), 'utf8');
  const m = html.match(new RegExp(`data-prompt="([^"]+)"[^>]*>${label}<`));
  if (!m) throw new Error(`Couldn't find the "${label}" quick button in sidepanel/sidepanel.html`);
  return m[1].replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

const TASKS = {
  append: {
    title: 'Append notes (chunk)',
    effort: 'low', // same as live updates in sidepanel.js
    build: (s) => appendPrompt({ notes: '', context: s.context, standing: '', vocabulary: s.vocabulary, newTranscript: s.transcript.join('\n') }),
    notes: (value) => itemsToMarkdown(value.items),
    input: (s) => s.transcript.join('\n'),
  },
  shorter: {
    title: 'Refine: shorter',
    effort: 'medium', // same as refine() in sidepanel.js
    build: (s) => refinePrompt({ notes: s.notes_before, context: s.context, standing: '', vocabulary: s.vocabulary, transcript: s.transcript.join('\n'), instruction: quickPrompt('Shorter') }),
    notes: (value) => value.notes,
    input: (s) => s.transcript.join('\n') + '\n' + s.notes_before,
  },
  rewrite: {
    title: 'Rewrite at Stop',
    effort: 'medium',
    build: (s) => refinePrompt({ notes: s.notes_before, context: s.context, standing: '', vocabulary: s.vocabulary, transcript: s.transcript.join('\n'), instruction: FINAL_REWRITE }),
    notes: (value) => value.notes,
    input: (s) => s.transcript.join('\n') + '\n' + s.notes_before,
  },
};

function loadSamples(ids) {
  const dir = join(HERE, 'samples');
  const all = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
  if (!ids) return all;
  const picked = all.filter((s) => ids.includes(s.id));
  if (picked.length !== ids.length) throw new Error(`Unknown sample id. Available: ${all.map((s) => s.id).join(', ')}`);
  return picked;
}

// ---------- scoring ----------

const norm = (s) => s.toLowerCase().replace(/[*_`]/g, '').replace(/[ \t]+/g, ' ');

function matches(text, alt) {
  if (alt.startsWith('re:')) return new RegExp(alt.slice(3), 'i').test(text);
  return text.includes(alt.toLowerCase());
}

/** Numbers in the notes, as values: "4,200" → 4200, "4.2k" → 4200. Small integers (≤ 10) are skipped: list numbering. */
function numbersIn(text) {
  const out = [];
  for (const m of text.matchAll(/(\d[\d,]*(?:\.\d+)?)(\s?k\b)?/gi)) {
    let n = Number(m[1].replace(/,/g, ''));
    if (m[2]) n *= 1000;
    if (Number.isFinite(n) && !(Number.isInteger(n) && n <= 10)) out.push({ text: m[0].trim(), value: n });
  }
  return out;
}

/**
 * Success = every key fact for this task is in the notes, and nothing was invented: no forbidden
 * phrase (known likely mistakes) and no number that isn't in the inputs.
 */
function score(sample, task, notes) {
  const text = norm(notes);
  const missing = sample.facts.filter((f) => f.tasks.includes(task)).filter((f) => !f.any.some((a) => matches(text, a))).map((f) => f.name);
  const forbidden = (sample.forbidden || []).filter((p) => text.includes(p.toLowerCase()));
  const known = new Set(numbersIn(TASKS[task].input(sample)).map((n) => n.value));
  const inventedNumbers = [...new Set(numbersIn(notes).filter((n) => !known.has(n.value)).map((n) => n.text))];
  return { pass: !missing.length && !forbidden.length && !inventedNumbers.length, missing, forbidden, inventedNumbers };
}

// ---------- running ----------

const NETWORK_RETRY_WAITS = [2000, 5000]; // like the extension: 3 tries on timeouts, 429 and 5xx
const TIMEOUT_MS = 90000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const retryable = (e) => !(e instanceof SchemaError) && (e.name === 'AbortError' || e.status === 429 || e.status >= 500 || /Could not reach|network|timed out/i.test(e.message));

async function runOne({ model, settings, task, sample, price }) {
  const prompt = TASKS[task].build(sample);
  const record = { model: model.label, provider: model.provider, model_id: model.model, task, sample: sample.id, attempts: [], network_errors: [] };
  for (let net = 0; ; net++) {
    record.attempts = [];
    const calls = [];
    let current = {};
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
    const t0 = performance.now();
    try {
      const value = await completeJSON({
        ...prompt,
        settings,
        effort: TASKS[task].effort,
        signal: ac.signal,
        stage: 'bench',
        onUsage: (u) => Object.assign(current, u), // providers report running totals, so keep the latest
        onAttempt: ({ attempt, request, raw, errors }) => {
          calls.push(current);
          current = {};
          record.attempts.push({ attempt, request, raw, errors });
        },
      });
      record.latency_s = (performance.now() - t0) / 1000;
      record.valid_first_try = record.attempts[0] && !record.attempts[0].errors;
      record.valid_final = true;
      record.notes = TASKS[task].notes(value);
      record.check = score(sample, task, record.notes);
      record.success = record.check.pass;
    } catch (e) {
      const elapsed = (performance.now() - t0) / 1000;
      if (retryable(e) && net < NETWORK_RETRY_WAITS.length) {
        record.network_errors.push(e.message);
        clearTimeout(timer);
        await sleep(NETWORK_RETRY_WAITS[net]);
        continue;
      }
      record.latency_s = elapsed;
      record.valid_first_try = !!(record.attempts[0] && !record.attempts[0].errors);
      record.valid_final = false;
      record.success = false;
      record.error = e instanceof SchemaError ? `reply failed validation twice: ${e.message}` : e.message;
    } finally {
      clearTimeout(timer);
    }
    if (Object.keys(current).length) calls.push(current);
    record.calls = calls.length || record.attempts.length;
    record.tokens = { input: calls.reduce((a, c) => a + (c.input || 0), 0), output: calls.reduce((a, c) => a + (c.output || 0), 0) };
    const reported = calls.every((c) => typeof c.cost === 'number') && calls.length ? calls.reduce((a, c) => a + c.cost, 0) : null;
    record.cost_usd = reported ?? (price && Number.isFinite(price.in) ? (record.tokens.input * price.in + record.tokens.output * price.out) / 1e6 : null);
    record.cost_source = reported != null ? 'provider-reported' : record.cost_usd != null ? 'tokens x price' : 'unknown';
    return record;
  }
}

// ---------- results ----------

const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : 'n/a');
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function summarize(rows) {
  const costs = rows.map((r) => r.cost_usd).filter((c) => c != null);
  const lat = avg(rows.filter((r) => r.latency_s != null).map((r) => r.latency_s));
  return {
    runs: rows.length,
    success: pct(rows.filter((r) => r.success).length, rows.length),
    first: pct(rows.filter((r) => r.valid_first_try).length, rows.length),
    final: pct(rows.filter((r) => r.valid_final).length, rows.length),
    latency: lat == null ? 'n/a' : lat.toFixed(1),
    cost: costs.length === rows.length && costs.length ? `$${avg(costs).toFixed(5)}` : costs.length ? `$${avg(costs).toFixed(5)}*` : 'n/a',
  };
}

function table(records, models, tasks) {
  const lines = [
    '| Task | Model | Runs | Success % | Valid JSON first try % | Valid after retry % | Avg latency (s) | Avg cost per run ($) |',
    '|---|---|---:|---:|---:|---:|---:|---:|',
  ];
  const row = (name, model, rows) => {
    const s = summarize(rows);
    lines.push(`| ${name} | ${model} | ${s.runs} | ${s.success} | ${s.first} | ${s.final} | ${s.latency} | ${s.cost} |`);
  };
  for (const t of tasks) for (const m of models) row(TASKS[t].title, m.label, records.filter((r) => r.task === t && r.model === m.label));
  for (const m of models) row('**Overall**', m.label, records.filter((r) => r.model === m.label));
  return lines.join('\n');
}

function failures(records) {
  const bad = records.filter((r) => !r.success);
  if (!bad.length) return 'Every run passed.';
  const why = (r) =>
    r.error ||
    [r.check.missing.length && `missing: ${r.check.missing.join(', ')}`, r.check.forbidden.length && `wrong phrase: ${r.check.forbidden.join(', ')}`, r.check.inventedNumbers.length && `number not in the input: ${r.check.inventedNumbers.join(', ')}`]
      .filter(Boolean)
      .join('; ');
  return bad.map((r) => `- ${r.model} · ${TASKS[r.task].title} · ${r.sample} (run ${r.run}): ${why(r)}`).join('\n');
}

// ---------- main ----------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) return console.log(HELP);
  loadDotEnv(join(HERE, '.env'));
  for (const t of opts.tasks) if (!TASKS[t]) throw new Error(`Unknown task "${t}". Tasks: ${Object.keys(TASKS).join(', ')}`);
  const models = loadModels(opts);
  const samples = loadSamples(opts.samples);

  if (!opts.verbose) {
    // The extension's debug log prints "[notes] …" lines; keep the benchmark output readable.
    for (const k of ['log', 'warn', 'error']) {
      const orig = console[k].bind(console);
      console[k] = (first, ...rest) => (typeof first === 'string' && first.startsWith('[notes]') ? undefined : orig(first, ...rest));
    }
  }
  if (opts.mock) {
    (await import('./mock.mjs')).installMock(samples);
    for (const env of Object.values(KEY_ENV)) if (env) process.env[env] = 'mock-key';
  }

  let prices = new Map();
  if (models.some((m) => m.provider === 'openrouter')) {
    try {
      prices = await openRouterPrices();
    } catch (e) {
      console.warn(`Couldn't read OpenRouter prices (${e.message}); cost uses what OpenRouter reports per call.`);
    }
  }
  const priceFor = (m) => (m.provider === 'openrouter' && prices.get(m.model)) || (m.priceInPerM != null ? { in: m.priceInPerM, out: m.priceOutPerM } : null);

  console.log('Models:');
  for (const m of models) {
    const p = priceFor(m);
    const known = m.provider !== 'openrouter' || !prices.size || prices.has(m.model);
    console.log(`  ${m.label}  (${m.provider}:${m.model})  ${p ? `$${p.in.toFixed(3)} in / $${p.out.toFixed(3)} out per 1M tokens` : 'price unknown'}${known ? '' : '  ⚠ not in OpenRouter\'s model list'}`);
  }
  if (opts.prices) return;

  const total = models.length * opts.tasks.length * samples.length * opts.runs;
  console.log(`Tasks: ${opts.tasks.join(', ')} · samples: ${samples.map((s) => s.id).join(', ')} · ${opts.runs} runs each → ${total} runs (plus one extra call for each reply that fails validation).`);
  if (opts.dryRun) return;

  for (const m of models) {
    const env = KEY_ENV[m.provider];
    if (env && !process.env[env] && !opts.mock) throw new Error(`Set ${env} (environment variable or bench/.env) to use ${m.provider}.`);
  }
  for (const m of models) if (m.provider === 'openrouter' && prices.size && !prices.has(m.model)) throw new Error(`OpenRouter has no model "${m.model}". Run with --prices or check openrouter.ai/models.`);

  const stamp = new Date().toISOString().replace(/[:]/g, '-').replace(/\..+/, '');
  const out = resolve(opts.out || join(HERE, 'results', stamp));
  mkdirSync(out, { recursive: true });
  const rawFile = join(out, 'raw.jsonl');
  writeFileSync(rawFile, '');

  const records = [];
  let n = 0;
  for (const m of models) {
    const settings = settingsFor(m);
    for (const task of opts.tasks) {
      for (const sample of samples) {
        for (let run = 1; run <= opts.runs; run++) {
          n++;
          const r = await runOne({ model: m, settings, task, sample, price: priceFor(m) });
          r.run = run;
          records.push(r);
          writeFileSync(rawFile, JSON.stringify(r) + '\n', { flag: 'a' });
          const mark = r.success ? 'pass' : r.valid_final ? 'fail' : 'error';
          console.log(`[${n}/${total}] ${m.label} · ${task} · ${sample.id} #${run}: ${mark} · ${r.latency_s?.toFixed(1)} s${r.cost_usd != null ? ` · $${r.cost_usd.toFixed(5)}` : ''}${r.valid_first_try ? '' : ' · retried'}`);
        }
      }
    }
  }

  const md = [
    `# Baseline benchmark results`,
    ``,
    `Run ${new Date().toISOString()} · ${opts.runs} runs per task per sample · samples: ${samples.map((s) => s.id).join(', ')}${opts.mock ? ' · **MOCK MODEL (self-test, not real results)**' : ''}`,
    ``,
    table(records, models, opts.tasks),
    ``,
    `Cost: ${records.every((r) => r.cost_source === 'provider-reported') ? 'as reported by the provider per call' : 'provider-reported where available, otherwise tokens × listed price'}${records.some((r) => r.cost_usd == null) ? ' (* = some runs had no cost data)' : ''}.`,
    `Models: ${models.map((m) => `${m.label} = ${m.provider}:${m.model}`).join('; ')}.`,
    ``,
    `## Failed runs`,
    ``,
    failures(records),
    ``,
  ].join('\n');
  writeFileSync(join(out, 'results.md'), md);
  writeFileSync(join(out, 'summary.json'), JSON.stringify({ at: new Date().toISOString(), runs: opts.runs, models, tasks: opts.tasks, samples: samples.map((s) => s.id), mock: !!opts.mock }, null, 2));
  console.log('\n' + table(records, models, opts.tasks));
  console.log(`\nSaved: ${join(out, 'results.md')} (table + failed runs) and ${rawFile} (every request and raw reply).`);
  console.log('Paste the table above back into the project thread.');
}

main().catch((e) => {
  console.error(`\nBenchmark stopped: ${e.message}`);
  process.exit(1);
});
