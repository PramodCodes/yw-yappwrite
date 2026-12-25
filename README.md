# Meet Voice Notes (Chrome extension, v0.3)

Live AI notes while you're in a Google Meet call, watching a YouTube lecture, or listening to any tab with audio. Notes appear in Chrome's side panel, or in their own window, as people talk. You can type into them at any time, and you bring your own AI model (cloud or local).

The project (working name **Yapp Writer**) is heading towards a note-taking sidecar for online lectures that saves to Obsidian. Lecture mode and Obsidian export are **not built yet**; notes leave the extension by copy or `.md` download.

## Install (developer mode)

You need Chrome 116 or newer. There is no build step.

1. Get the code: `git clone https://github.com/PramodCodes/yw-yappwrite.git`, or on GitHub choose **Code › Download ZIP** and unzip it.
2. Open `chrome://extensions`, turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the `yw-yappwrite` folder (the one that contains `manifest.json`).
4. Pin the extension, then click its icon or press **Alt+Shift+N**: the side panel opens. Click ⚙ to open Settings.

To update, pull the new code, press ↻ on the extension in `chrome://extensions`, and reload any open Meet or YouTube tabs.

## Set up (Settings)

Settings has three sections:

1. **How notes are written:** standing instructions, names and terms to spell right (fixes words the captions mishear), Append or Rewrite at Stop, what Refine and rewrite use (**Notes + transcript**, the default, or **Notes only**, where your notes are the source of truth and the transcript isn't sent), and update speed. These apply to every session.
2. **AI model for transcript → notes:** Cloud or Local, then the provider and model that turn the transcript into notes. It's used with both capture modes. Nothing is preselected: until you choose a model, the panel says "No notes model chosen".
3. **How the words are captured:** **Live captions** (Meet or YouTube captions, free transcript) or **AI transcription** (tab audio), which has its own speech-to-text service, because not every notes model can transcribe audio. That service follows the Cloud or Local choice in section 2; Local means a Whisper-style server on your computer.

| Provider | What you need |
|---|---|
| Anthropic (Claude) | API key from console.anthropic.com. Haiku models are much cheaper for live notes; Opus writes the best notes. |
| OpenAI | API key. Type any chat model name. |
| Google Gemini | API key from aistudio.google.com. |
| OpenRouter | API key from openrouter.ai/keys. One key for Claude, GPT, Gemini, Llama, Qwen, DeepSeek and more; the list shows prices and free models. |
| Speech-to-text (AI transcription only) | Deepgram key (console.deepgram.com), AssemblyAI key (assemblyai.com/dashboard), Groq key (console.groq.com), OpenAI key, LiteLLM proxy, or the URL of a local Whisper server. |
| LiteLLM proxy | Your [LiteLLM proxy](https://docs.litellm.ai/docs/simple_proxy) URL (default `http://localhost:4000`) and a virtual or master key. The model list shows the model names from your proxy config. It can also handle speech-to-text through its `/audio/transcriptions` route. |
| OpenAI-compatible | Base URL + key: Groq, Together, LM Studio (`http://localhost:1234/v1`), vLLM, llama.cpp. |
| Local: Ollama | Ollama running locally. Start it with `OLLAMA_ORIGINS=chrome-extension://* ollama serve` so it accepts the extension (on Windows set `OLLAMA_ORIGINS` as an environment variable and restart Ollama). |

The **Model** dropdown loads the models your provider actually offers (for Ollama, the models you have installed) once a key or URL is entered. Press ↻ to reload it, use the search box for long lists, or pick **Other** to type a name. Press **Test model** to check the key and model. A **notes quality** guide under the picker rates the model by family and size.

## Use it in a meeting or lecture

1. Join the Meet call or open the YouTube video, then click the extension icon.
2. Optional: fill **Meeting context** (agenda, names, what to focus on). It's sent with every update.
3. Press **Start**. With the default **Live captions** source, the extension turns on Meet captions (or the CC on a YouTube video) and reads them.
4. A couple of seconds after someone finishes a sentence, the AI starts writing and the new notes appear point by point at the bottom while the reply is still coming in (at most one update every 6 seconds; pick **Live**, **Balanced**, **Economical** or **Custom** under **Update speed** in Settings, which also suggests models that suit the speed). The bar under Start always shows what's running: listening state, source, provider and model, and update style; click it to change them. The 🎙 line shows what's being heard right now. Type in the notes freely: live notes are always appended, so the AI never rewrites what's already there. If you set **How notes update** to *Append, then rewrite into clean notes when you press Stop*, pressing **Stop** tidies the whole page once into clean notes (↶ brings the live notes back).
5. To change the notes, type an instruction under the notes (e.g. "group by topic", "translate to Hindi", "add a decisions section") or use a quick button. **↶** undoes the last AI change.
6. **Pop out (⇱, top right):** moves the notes into their own window so you can maximize or full-screen the video. The window keeps following the tab you were on, keeps listening if you were already listening, stays open when you switch tabs or close the side panel, and opens again at the same size and place. Shift+click opens it as a tab instead (drag that tab out to make it a window). While the window is open, the side panel just points to it; close the window to bring the notes back to the side panel.
7. **Preview** renders the Markdown; ⧉ copies; ⤓ downloads a `.md` file. Notes are saved per Meet call or YouTube video and come back when you return to it. Any other site has one set of notes for the whole site, so press ⟲ before starting a new lecture there (download the old notes first).

## Speed tips

- Local models: smaller is faster. On a 4 GB GPU, `qwen3:4b`, `gemma3:4b` or `llama3.2:3b` keep up well. The extension turns off qwen3's "thinking" and keeps the model loaded between updates.
- Cloud: Claude Haiku, GPT mini models, Gemini Flash, or Groq via OpenRouter answer fastest.
- "Last update … took Ns" under the bar shows how long the model took.

## Two ways to capture the words

> **Recommended for audio transcription: Deepgram, AssemblyAI and Groq Whisper** (marked ★ in Settings). Deepgram and AssemblyAI stream live; Groq is the cheapest and still fast. OpenAI, LiteLLM and local Whisper also work, but they are slower or cost more.

- **Live captions (default, free):** on **Google Meet**, uses Meet's own live captions, so you get speaker names for everyone including you. On a **YouTube** video or live stream, reads the video's captions (CC), including auto-generated ones; it turns CC on if it's off and skips ads. No speech-to-text costs (notes still use your transcript-to-notes AI, so they're free only with a local model like Ollama). Captions must exist for the video or your Meet language; otherwise use AI transcription.
- **AI transcription (tab audio + mic):** if you opened the panel from the extension icon (or **Alt+Shift+N**) on that tab, it starts quietly. Otherwise Chrome shows its "Share a tab" picker: pick the tab and keep **Also share tab audio** on. It captures the tab's audio plus your microphone and sends it to the speech-to-text service you pick in Settings:
  - **Deepgram Nova-3** or **AssemblyAI** (STT-3.7 Realtime, Universal-3.6 Pro, Universal-Streaming): live streaming, so words appear as they are spoken and notes follow within a second or two. Optional speaker labels (Speaker 1, Speaker 2…).
  - **Groq Whisper**, **OpenAI**, a **LiteLLM proxy**, or a **local Whisper server**: 15-second clips (the length can be changed), so text arrives in chunks, without speaker names.

  It works on any site: Zoom or Teams in the browser, course platforms, YouTube, etc. Use headphones when the mic is on, otherwise others' voices are picked up twice. If your mic is blocked, the panel shows an **Allow microphone** button.

## When something goes wrong

- **Model errors:** a live update that times out, hits a rate limit or loses the connection is tried up to 3 times. If a reply doesn't match the [notes JSON format](docs/notes-schema.md), the model is asked once more with the errors. If all tries fail, the transcript is kept and the next update tries again.
- **Debug log** (bottom of the panel) lists what happened, step by step. **Copy log** copies it to paste into a bug report. It never contains API keys, but it does contain transcript text and notes, so read it before you share it.
- **Log full JSON** also records each request and reply. **Test** and **Run test** spoil a reply on purpose, so you can watch the retry work.

## Measuring models (baseline benchmark)

The debug log writes a **metrics** line for every call to the notes model, with the task, model, attempts, whether the JSON was valid first time or after the retry, latency, prompt and completion tokens, and cost. The cost is what OpenRouter charged, or an estimate from list prices for other providers.

To compare models on the fixed sample transcripts:

1. Pick a model in Settings. The baseline compares `deepseek/deepseek-v4.1-flash` and `qwen/qwen4-35b-a3b` on OpenRouter.
2. In the side panel, open **Debug log**, tick **Benchmark** to show the benchmark tools, and press **Clear**.
3. In the **Benchmark** row, choose a sample and a task, then press **Run**. Do each task 5 times per sample.
4. Switch to the other model and repeat.
5. Press **Copy metrics**. It copies a results table (Success %, Valid JSON first try %, Valid after retry %, Avg latency, Avg cost per run, per task and model) ready to paste.

**Baseline (2026-12-18, lecture sample).** Both `deepseek/deepseek-v4.1-flash` and `qwen/qwen4-35b-a3b` passed 100% of runs, with valid JSON on the first try every time. Qwen cost about $0.00027 per run against $0.00114 for DeepSeek. DeepSeek averaged 2.1 s against 2.7 s for Qwen. The full table is under Baseline results in [docs/benchmark.md](docs/benchmark.md).

The same runs can be done without the browser with `OPENROUTER_API_KEY=sk-or-... node bench/run.mjs`. The task set, the checklist used for Success %, how each metric is measured, and the results sheet are in [docs/benchmark.md](docs/benchmark.md).

## Privacy

API keys, notes and transcripts are kept in this browser only (`chrome.storage.local`). Transcript text goes only to the model provider you pick; with Ollama/LM Studio none of it leaves your computer, as long as you use Live captions or a local Whisper server. (To estimate costs, the extension may download OpenRouter's public price list; it sends no transcript or key.) With AI transcription, audio goes to the speech-to-text service you choose. The debug log is kept in memory only and is gone when the panel closes.

## Known limits

- Google changes Meet's page often; if captions stop being picked up, the caption reader (`content/meet-captions.js`, or `content/youtube-captions.js` for YouTube) needs its selectors updated.
- Closing the side panel stops listening (the panel does the work). Pop the notes out (⇱) to keep listening without the panel.
- Chrome doesn't let extensions keep a window always on top, so the pop-out window goes behind a full-screen video; put it on a second screen or beside a maximized window.
- AI transcription starts without asking only after you click the extension icon or press Alt+Shift+N on that tab (a Chrome rule). Otherwise Chrome's "Share a tab" picker opens.
- Free captions work only on Google Meet and YouTube. Other sites need AI transcription.
- Not built yet: lecture mode, Obsidian export, timestamps back to the video, and a list of past sessions.

## For developers

Plain JavaScript, Manifest V3, no dependencies and no automated tests. `node bench/run.mjs --mock` runs the notes prompts, format check and scoring with a fake model.

| Path | What it is |
|---|---|
| `sidepanel/` | The notes panel, also used as the pop-out window |
| `options/` | Settings page |
| `content/` | Caption readers for Meet and YouTube |
| `lib/` | Model providers, prompts, notes schema, speech-to-text, settings, debug log |
| `bench/` | Benchmark script, sample transcripts and scoring |
| [docs/notes-schema.md](docs/notes-schema.md) | JSON sent to and expected from the notes model |
| [docs/settings-current.md](docs/settings-current.md) | Every setting, its storage key and default |
| [docs/benchmark.md](docs/benchmark.md) | How models are measured, and the baseline |
