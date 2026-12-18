# Meet Voice Notes (Chrome extension, MVP)

Live AI notes while you're in a Google Meet call. Notes appear in Chrome's side panel as people talk, and you can type into them at any time.

## Install (developer mode)

1. Unzip `meet-voice-notes.zip`.
2. Open `chrome://extensions`, turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unzipped `meet-voice-notes` folder.
4. Pin the extension, click its icon: the side panel opens. Click ⚙ to open Settings.

## Set up (Settings)

Settings has three sections:

1. **How notes are written:** standing instructions, names and terms to spell right, Append or Rewrite at Stop, what Refine and rewrite use (**Notes + transcript**, the default, or **Notes only**, where your notes are the source of truth and the transcript isn't sent), and update speed. These apply to every session.
2. **AI model for transcript → notes:** Cloud or Local, then the provider and model that turn the transcript into notes. It's used with both capture modes. Nothing is preselected: until you choose a model, the panel says "No notes model chosen".
3. **How the words are captured:** **Live captions** (Meet or YouTube captions, free transcript) or **AI transcription** (tab audio), which has its own speech-to-text service, because not every notes model can transcribe audio.


| Provider | What you need |
|---|---|
| Anthropic (Claude) | API key from console.anthropic.com. Haiku models are much cheaper for live notes; Opus writes the best notes. |
| OpenAI | API key. Type any chat model name. |
| Google Gemini | API key from aistudio.google.com. |
| OpenRouter | API key from openrouter.ai/keys. One key for Claude, GPT, Gemini, Llama, Qwen, DeepSeek and more; the list shows prices and free models. |
| Speech-to-text (Tab audio source only) | Deepgram key (console.deepgram.com), AssemblyAI key (assemblyai.com/dashboard), Groq key (console.groq.com), or OpenAI key. |
| LiteLLM proxy | Your [LiteLLM proxy](https://docs.litellm.ai/docs/simple_proxy) URL (default `http://localhost:4000`) and a virtual or master key. The model list shows the model names from your proxy config. It can also handle speech-to-text through its `/audio/transcriptions` route. |
| OpenAI-compatible | Base URL + key: Groq, Together, LM Studio (`http://localhost:1234/v1`), vLLM, llama.cpp. |
| Local: Ollama | Ollama running locally. Start it with `OLLAMA_ORIGINS=chrome-extension://* ollama serve` so it accepts the extension (on Windows set `OLLAMA_ORIGINS` as an environment variable and restart Ollama). |

The **Model** dropdown loads the models your provider actually offers (for Ollama, the models you have installed) once a key or URL is entered. Press ↻ to reload it, use the search box for long lists, or pick **Other** to type a name. Press **Test model** to check the key and model.

## Use it in a meeting

1. Join the Meet call, click the extension icon.
2. Optional: fill **Meeting context** (agenda, names, what to focus on). It's sent with every update.
3. Press **Start**. With the default **Captions** source, the extension turns on Meet captions (or the CC on a YouTube video) and reads them.
4. A couple of seconds after someone finishes a sentence, the AI starts writing and the new notes stream in word by word at the bottom (at most one update every 6 seconds; pick **Live**, **Balanced** or **Economical** under **Update speed** in Settings, which also suggests models that suit the speed). The bar under Start always shows what's running: listening state, source, provider and model, and update style; click it to change them. The 🎙 line shows what's being heard right now. Type in the notes freely: live notes are always appended, so the AI never rewrites what's already there. If you set **How notes update** to *Append, then rewrite*, pressing **Stop** tidies the whole page once into clean notes (↶ brings the live notes back).
5. To change the notes, type an instruction under the notes (e.g. "group by topic", "translate to Hindi", "add a decisions section") or use a quick button. **↶** undoes the last AI change.
6. **Pop out (⇱, top right):** moves the notes into their own window so you can maximize or full-screen the video. The window keeps following the tab you were on, keeps listening if you were already listening, stays open when you switch tabs or close the side panel, and opens again at the same size and place. Shift+click opens it as a tab instead (drag that tab out to make it a window). While the window is open, the side panel just points to it; close the window to bring the notes back to the side panel.
7. **Preview** renders the Markdown; ⧉ copies; ⤓ downloads a `.md` file. Notes are saved per meeting link and come back if you reopen the panel.

## Speed tips

- Local models: smaller is faster. On a 4 GB GPU, `qwen3:4b`, `gemma3:4b` or `llama3.2:3b` keep up well. The extension turns off qwen3's "thinking" and keeps the model loaded between updates.
- Cloud: Claude Haiku, GPT mini models, Gemini Flash, or Groq via OpenRouter answer fastest.
- "Last update … took Ns" under the bar shows how long the model took.

## Two ways to hear the meeting

> **Recommended for audio transcription: Deepgram, AssemblyAI and Groq Whisper** (marked ★ in Settings). Deepgram and AssemblyAI stream live; Groq is the cheapest and still fast. OpenAI, LiteLLM and local Whisper also work, but they are slower or cost more.

- **Captions (default, free):** on **Google Meet**, uses Meet's own live captions, so you get speaker names for everyone including you. On a **YouTube** video or live stream, reads the video's captions (CC), including auto-generated ones; it turns CC on if it's off and skips ads. No speech-to-text costs (notes still use your transcript-to-notes AI, so they're free only with a local model like Ollama). Captions must exist for the video or your Meet language; otherwise use Tab audio.
- **Tab audio + mic (AI transcription):** if you opened the panel from the extension icon (or **Alt+Shift+N**) on that tab, it starts quietly. Otherwise Chrome shows its "Share a tab" picker: pick the tab and keep **Also share tab audio** on. It captures the tab's audio plus your microphone and sends it to the speech-to-text service you pick in Settings:
  - **Deepgram Nova-3** or **AssemblyAI** (STT-3.7 Realtime, Universal-3.6 Pro, Universal-Streaming): live streaming, so words appear as they are spoken and notes follow within a second or two. Optional speaker labels (Speaker 1, Speaker 2…).
  - **Groq Whisper**, **OpenAI**, a **LiteLLM proxy**, or a **local Whisper server**: 15-second clips, so text arrives in chunks. Works on any site: Zoom or Teams in the browser, YouTube, etc. No speaker names. Use headphones, otherwise others' voices are picked up twice. If your mic is blocked, the panel shows an **Allow microphone** button.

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

API keys and notes are kept in this browser only (`chrome.storage.local`). Transcript text goes only to the model provider you pick; with Ollama/LM Studio nothing leaves your computer (the "Tab audio" source still sends audio to the speech-to-text server you choose, which can also be local).

## Known limits

- Google changes Meet's page often; if captions stop being picked up, the caption reader (`content/meet-captions.js`) needs its selectors updated.
- Closing the side panel stops listening (the panel does the work). Pop the notes out (⇱) to keep listening without the panel.
- Chrome doesn't let extensions keep a window always on top, so the pop-out window goes behind a full-screen video; put it on a second screen or beside a maximized window.
- Tab audio capture starts only after you click the extension icon on that tab (a Chrome rule).
