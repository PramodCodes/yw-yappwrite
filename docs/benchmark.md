# Baseline benchmark: how we measure the notes model

This is how we get numbers for "which model writes good notes, reliably, quickly and cheaply". A fixed set of tasks runs on two models. Each run records whether it succeeded, whether the JSON was valid, how long it took and what it cost. The results go into one short table.

There are two ways to run it: by hand in the extension's debug panel, or with the script `bench/run.mjs`. Both use the extension's real code: the prompts from `lib/prompts.js`, the request and reply schemas from `lib/notes-schema.js`, and the validate-and-retry-once logic from `lib/structured.js`. The benchmark therefore tests exactly what the extension sends.

## Models in the baseline

| Model (OpenRouter ID) | Role | List price per 1M tokens (in / out) |
|---|---|---|
| `deepseek/deepseek-v4.1-flash` | very cheap | about $0.05 / $0.48 |
| `qwen/qwen4-35b-a3b` | cheap, newest Qwen (Dec 2026) | about $0.04 / $0.30 (varies by host, $0.02–0.12 / $0.15–0.72) |

Prices are as listed in mid-December 2026. The cost column uses what OpenRouter actually charged for each call, so price changes don't need updating here.

## Route 1: run the tasks by hand in the extension (start here)

The debug log writes one **metrics** line for every call to the notes model. This includes live updates and refines, not only benchmark runs. The line looks like this:

```
metrics {"task":"append","model":"deepseek/deepseek-v4.1-flash","provider":"openrouter","sample":"meeting-sync","attempts":1,"valid_json_first_try":true,"valid_after_retry":true,"latency_ms":2140,"prompt_tokens":1812,"completion_tokens":233,"cost_usd":0.000203,"cost_source":"provider","success":true}
```

| Field | Meaning |
|---|---|
| `task` | `append` (live update), `shorter` (the Shorter button), `rewrite` (rewrite at Stop) or `refine` (any other refine) |
| `sample` | Which sample transcript the run used. Missing for live use. |
| `attempts` | 1, or 2 when the first reply failed the format check and was retried |
| `valid_json_first_try` / `valid_after_retry` | Whether the reply passed the schema check on the first try, or after the one retry |
| `latency_ms` | Time from sending the request to a checked reply, including the retry |
| `prompt_tokens` / `completion_tokens` | Token counts reported by the provider, summed over both attempts |
| `cost_usd` / `cost_source` | `provider` means the amount OpenRouter charged. `estimate (OpenRouter list price)` means tokens × list price, used for providers that don't report cost. |
| `success` / `why` | Sample runs only: whether the notes passed the checklist below, and if not, why |
| `error` | Present when the call failed |

API keys are never part of these lines.

**Steps (about 15 minutes):**

1. In Settings, section 2, choose **Cloud**, then **OpenRouter**, then `deepseek/deepseek-v4.1-flash`. Leave **Refine and rewrite use** on **Notes + transcript**.
2. Open the side panel. Open **Debug log**, tick **Benchmark** (this shows the benchmark tools, and it stays on until you untick it), then press **Clear**.
3. In the **Benchmark** row, pick a sample (`lecture-eigenvalues` or `meeting-sync`) and a task (**Append notes (chunk)**, **Refine: shorter** or **Rewrite at Stop**). Press **Run**.
   - The result replaces the notes so you can read it. ↶ brings your own notes back.
   - The counter next to the buttons shows how many runs of that task, sample and model you have done.
4. Run each task **5 times on each sample**: 3 tasks × 2 samples × 5 = 30 runs per model.
5. Switch the model to `qwen/qwen4-35b-a3b` in Settings and repeat step 4. Don't press Clear in between.
6. Press **Copy metrics** and paste the result into the project thread.

**Copy metrics** copies two Markdown tables. The first is the results table below, filled in from the sample runs, with any failed runs listed under it. The second lists every model call. The benchmark runs use the samples' own names-and-terms lists and leave your standing instructions out, so results compare fairly.

### Results sheet (what Copy metrics produces)

| Task | Model | Runs | Success % | Valid JSON first try % | Valid after retry % | Avg latency (s) | Avg cost per run ($) |
|---|---|---:|---:|---:|---:|---:|---:|
| Append notes (chunk) | deepseek/deepseek-v4.1-flash | 10 | | | | | |
| Append notes (chunk) | qwen/qwen4-35b-a3b | 10 | | | | | |
| Refine: shorter | deepseek/deepseek-v4.1-flash | 10 | | | | | |
| Refine: shorter | qwen/qwen4-35b-a3b | 10 | | | | | |
| Rewrite at Stop | deepseek/deepseek-v4.1-flash | 10 | | | | | |
| Rewrite at Stop | qwen/qwen4-35b-a3b | 10 | | | | | |
| **Overall** | deepseek/deepseek-v4.1-flash | 30 | | | | | |
| **Overall** | qwen/qwen4-35b-a3b | 30 | | | | | |

## Route 2: the script (same tasks, unattended)

`bench/run.mjs` runs the same tasks with the same code, scoring and table, without the browser. You need Node.js 22 or newer and an OpenRouter key. From the repo folder:

```sh
OPENROUTER_API_KEY=sk-or-... node bench/run.mjs
```

On Windows PowerShell:

```powershell
$env:OPENROUTER_API_KEY="sk-or-..."; node bench/run.mjs
```

You can also put `OPENROUTER_API_KEY=sk-or-...` in `bench/.env`, which git ignores. Keys are never written to the results.

The two models are set in `bench/models.json`. The default run is 2 models × 3 tasks × 2 samples × 5 runs = 60 runs. It costs a few cents and takes a few minutes. The table is printed at the end.

Useful options (`node bench/run.mjs --help` lists them all):

| Option | What it does |
|---|---|
| `--prices` | Print the current OpenRouter price of each model and stop. Free. |
| `--dry-run` | Print the plan and the number of calls, without calling any model. |
| `--runs 10` | More runs per task (default 5). |
| `--models openrouter:qwen/qwen3.7-flash,anthropic:claude-haiku-5-5` | Compare other models without editing files. |
| `--config bench/models.local.json` | Use your own models file. Git ignores `models.local.json`. |
| `--tasks append` / `--samples meeting-sync` | Run only some of the tasks or samples. |
| `--mock` | Self-test with a fake model: no network, no cost, and the numbers mean nothing. |

**Other providers.** OpenRouter is the default and reads `OPENROUTER_API_KEY`. The others use these key variables:

| Provider | Key variable |
|---|---|
| `anthropic` | `ANTHROPIC_API_KEY` |
| `openai` | `OPENAI_API_KEY` |
| `gemini` | `GEMINI_API_KEY` |
| `compat` | `COMPAT_API_KEY`, with `COMPAT_URL` |
| `litellm` | `LITELLM_API_KEY`, with `LITELLM_URL` |
| `ollama` | none (uses `OLLAMA_URL`) |

For providers other than OpenRouter, add `priceInPerM` and `priceOutPerM` ($ per million tokens) to the model entry in the models file.

## The task set

Each task runs on each sample transcript in `bench/samples/`. These are fixed inputs, committed to the repo, so every run sees the same text.

| Task | What it does | Same as in the extension |
|---|---|---|
| **Append notes (chunk)** | Turns one transcript chunk (about 2 minutes of talk) into note items, starting from empty notes | A live update (`appendPrompt`, effort low) |
| **Refine: shorter** | Makes a set of live notes shorter, using the transcript | The **Shorter** quick button. Its text is read from `sidepanel/sidepanel.html` |
| **Rewrite at Stop** | Rewrites messy live notes into a clean final version | The rewrite at Stop (`FINAL_REWRITE` in `lib/prompts.js`) |

The two samples:

| Sample | What it is | What it tests |
|---|---|---|
| `lecture-eigenvalues` | A linear algebra lecture | Definitions, a worked example with numbers, a date change and homework. The caption text has one name split in two ("Gersh gorin"), and the names-and-terms list fixes it. |
| `meeting-sync` | A product team meeting | A latency figure, a budget, two decisions, two action items with owners and due days, and an open question. The captions mishear the product name ("yap rider"). |

Each sample also has `notes_before`. These are the live notes that the refine and rewrite tasks start from, including one line typed by hand that the rewrite must keep.

## Metrics: how each one is measured

| Column | How it's measured |
|---|---|
| **Runs** | The number of runs in that row: samples × runs per sample. |
| **Success %** | The share of runs whose final notes pass the sample's checklist for that task. See below. |
| **Valid JSON first try %** | The share of runs where the model's first reply parsed and matched the reply schema (`notes.new-items/v1` or `notes.full-page/v1`). |
| **Valid after retry %** | The share of runs with a valid reply after at most one retry. The retry is the extension's own: the same request plus `format_error`. |
| **Avg latency (s)** | Wall time from sending the request to having a validated reply, including the validation retry if there was one. In the script, network retries are not counted: on a timeout, 429 or 5xx the run is retried up to 2 more times, like the extension does, and only the last try is timed. |
| **Avg cost per run ($)** | Cost of all calls in the run (first try plus retry). OpenRouter reports the charged cost for each call, and that figure is used. For other providers the cost is input tokens × input price + output tokens × output price. A `*` means some runs had no cost data. |

**Success checklist.** Each sample lists its key facts, each with the tasks it must survive. For example, "Shorter" must keep decisions, numbers and action items, but can drop the worked example. A run succeeds only if all three of these hold:

1. **It kept the key facts.** Every fact for that task appears in the notes. Matching ignores case and Markdown, and allows listed alternatives such as "Jan 15" or "January 15".
2. **It invented nothing (known mistakes).** None of the sample's forbidden phrases appear: the misheard spelling, plus likely wrong dates or numbers.
3. **It invented no numbers.** Every number in the notes also appears in the inputs. "4,200" and "4.2k" both count as 4200. Whole numbers of 10 or less are skipped so list numbering doesn't count.

This is an automatic check, so it can be wrong at the edges. For example, converting 800 ms to "0.8 s" counts as an invented number. Every failed run is listed with its reason under the table, both in Copy metrics and in the script's `results.md`. The full reply is on the notes page (by hand) or in `raw.jsonl` (script), so you can see what happened in each case.

A reply that fails validation twice, or a network error that persists after retries, counts as not valid and not a success.

## Where the script saves results

Each run creates `bench/results/<date-time>/`. Git ignores this folder.

| File | Contents |
|---|---|
| `results.md` | The table, the models used, how cost was worked out, and every failed run with its reason. |
| `raw.jsonl` | One line per run: the request JSON, the raw reply of every attempt and its validation errors, the final notes, the checklist outcome, latency, tokens and cost. |
| `summary.json` | The settings of the run: models, tasks, samples and number of runs. |

When we agree on a baseline, we copy its table into the section below. Later changes, such as a new prompt or a new model, are compared against it.

## Baseline results

**Baseline v1, 2026-12-18.** Run by hand in the extension, on the `lecture-eigenvalues` sample only, with Refine and rewrite using Notes + transcript. Success was marked automatically by the checklist. The `meeting-sync` sample has not been run yet. Both models were called through OpenRouter, and cost is what OpenRouter charged.

| Task | Model | Runs | Success % | Valid JSON first try % | Valid after retry % | Avg latency (s) | Avg cost per run ($) |
|---|---|---:|---:|---:|---:|---:|---:|
| Append notes (chunk) | deepseek/deepseek-v4.1-flash | 6 | 100% | 100% | 100% | 2.1 | 0.00119 |
| Append notes (chunk) | qwen/qwen4-35b-a3b | 5 | 100% | 100% | 100% | 2.0 | 0.00025 |
| Refine: shorter | deepseek/deepseek-v4.1-flash | 5 | 100% | 100% | 100% | 2.5 | 0.00098 |
| Refine: shorter | qwen/qwen4-35b-a3b | 5 | 100% | 100% | 100% | 3.4 | 0.00031 |
| Rewrite at Stop | deepseek/deepseek-v4.1-flash | 5 | 100% | 100% | 100% | 1.6 | 0.00125 |
| Rewrite at Stop | qwen/qwen4-35b-a3b | 5 | 100% | 100% | 100% | 2.7 | 0.00026 |
| **Overall** | deepseek/deepseek-v4.1-flash | 16 | 100% | 100% | 100% | 2.1 | 0.00114 |
| **Overall** | qwen/qwen4-35b-a3b | 15 | 100% | 100% | 100% | 2.7 | 0.00027 |

**What it shows.** Both models passed every run, and every reply was valid JSON on the first try, so the retry was never needed. Qwen cost about a quarter as much per run ($0.00027 against $0.00114). DeepSeek was a little faster overall (2.1 s against 2.7 s), mostly on Refine and Rewrite. With every run passing, this sample doesn't separate the two models on quality. The meeting sample, or more runs, would be needed for that.

**Re-running it.** Follow Route 1 above, choosing only `lecture-eigenvalues` in the Benchmark row, with 5 runs per task per model, then use **Copy metrics**. To run it without the browser:

```sh
OPENROUTER_API_KEY=sk-or-... node bench/run.mjs --samples lecture-eigenvalues
```

Compare a new run with this table. Any change to the prompts, the schema or the model should keep Success % and Valid JSON first try % at least this high.
