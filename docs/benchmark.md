# Baseline benchmark: how we measure the notes model

This is how we get numbers for "which model writes good notes, reliably, quickly and cheaply". A fixed set of tasks runs on two models. Each run records whether it succeeded, whether the JSON was valid, how long it took and what it cost. The results go into one short table.

The script is `bench/run.mjs`. It uses the extension's real code: the prompts from `lib/prompts.js`, the request and reply schemas from `lib/notes-schema.js`, and the validate-and-retry-once logic from `lib/structured.js`. The benchmark therefore tests exactly what the extension sends.

## Run it (one command)

You need Node.js 22 or newer and an OpenRouter key. From the repo folder:

```sh
OPENROUTER_API_KEY=sk-or-... node bench/run.mjs
```

On Windows PowerShell:

```powershell
$env:OPENROUTER_API_KEY="sk-or-..."; node bench/run.mjs
```

Instead of typing the key each time, you can put `OPENROUTER_API_KEY=sk-or-...` in `bench/.env`. Git ignores that file. Keys are never written to the results.

The default run is 2 models × 3 tasks × 2 samples × 5 runs = 60 runs. With the default pair it costs well under $1 (roughly $0.15 at December 2026 prices) and takes a few minutes. The run prints the results table at the end. Paste that table into the project thread.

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

**Models.** The two models are set in `bench/models.json`. OpenRouter is the default provider and reads `OPENROUTER_API_KEY`. Other providers work too:

| Provider | Key variable |
|---|---|
| `anthropic` | `ANTHROPIC_API_KEY` |
| `openai` | `OPENAI_API_KEY` |
| `gemini` | `GEMINI_API_KEY` |
| `compat` (Groq, LM Studio, vLLM…) | `COMPAT_API_KEY`, with `COMPAT_URL` |
| `litellm` | `LITELLM_API_KEY`, with `LITELLM_URL` |
| `ollama` | none (uses `OLLAMA_URL`) |

For providers other than OpenRouter, add `priceInPerM` and `priceOutPerM` ($ per million tokens) to the model entry so the cost can be worked out.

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
| **Avg latency (s)** | Wall time from sending the request to having a validated reply, including the validation retry if there was one. Network retries are not counted: on a timeout, 429 or 5xx the run is retried up to 2 more times, like the extension does, and only the last try is timed. |
| **Avg cost per run ($)** | Cost of all calls in the run (first try plus retry). OpenRouter reports the charged cost for each call, and that figure is used. For other providers the cost is input tokens × input price + output tokens × output price. A `*` means some runs had no cost data. |

**Success checklist.** Each sample lists its key facts, each with the tasks it must survive. For example, "Shorter" must keep decisions, numbers and action items, but can drop the worked example. A run succeeds only if all three of these hold:

1. **It kept the key facts.** Every fact for that task appears in the notes. Matching ignores case and Markdown, and allows listed alternatives such as "Jan 15" or "January 15".
2. **It invented nothing (known mistakes).** None of the sample's forbidden phrases appear: the misheard spelling, plus likely wrong dates or numbers.
3. **It invented no numbers.** Every number in the notes also appears in the inputs. "4,200" and "4.2k" both count as 4200. Whole numbers of 10 or less are skipped so list numbering doesn't count.

This is an automatic check, so it can be wrong at the edges. For example, converting 800 ms to "0.8 s" counts as an invented number. Every failed run is listed with its reason under the table in `results.md`, and the full reply is in `raw.jsonl`, so you can see what happened in each case.

A reply that fails validation twice, or a network error that persists after retries, counts as not valid and not a success.

## Where results are saved

Each run creates `bench/results/<date-time>/`. Git ignores this folder.

| File | Contents |
|---|---|
| `results.md` | The table, the models used, how cost was worked out, and every failed run with its reason. |
| `raw.jsonl` | One line per run: the request JSON, the raw reply of every attempt and its validation errors, the final notes, the checklist outcome, latency, tokens and cost. |
| `summary.json` | The settings of the run: models, tasks, samples and number of runs. |

When we agree on a baseline, we copy its table into the section below. Later changes, such as a new prompt or a new model, are compared against it.

## Baseline results

Not run yet.
