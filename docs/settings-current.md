# Settings reference

What the settings page (`options/options.html`, `options/options.js`) contains as of v0.3, after the redesign in PR 4 and the *Refine and rewrite use* setting from PR 5.

All settings are stored as one object under the key `settings` in `chrome.storage.local`. Defaults and the provider lists live in `lib/settings.js`. `loadSettings()` merges saved values over `DEFAULTS`.

## How the pieces fit

```
source (section 3, or the side panel dropdown)
 ├─ "captions" → content/meet-captions.js or content/youtube-captions.js ─┐
 └─ "audio"    → lib/stream-stt.js (live) or lib/audio.js (clips) → STT ──┤
                                                                         ▼
                                                              transcript in side panel
                                                                         ▼
                      notes model (section 2), timed by the speed preset (section 1) → notes
```

The notes model runs for both sources. The speech-to-text settings are used only when the source is "audio".

## Section 1: How notes are written

| Field | Storage key | Default | What it does |
|---|---|---|---|
| Standing instructions | `standingInstructions` | empty | Sent with every live update, refine and rewrite |
| Names and terms to spell right | `vocabulary` | empty | One per line (commas also work). Sent as `names_and_terms`, so mis-heard words get your spelling |
| How notes update | `updateStyle` | `append` | Live notes always append. `rewrite` also tidies the whole page once when you press Stop |
| Refine and rewrite use | `refineSource` | `transcript` | `transcript` = notes + transcript. `notes` = notes only, the transcript is not sent. Applies to the Refine box, the quick buttons and the rewrite at Stop |
| Update speed | `speed` | `balanced` | Sets the two timing values below and suggests models from your provider's list |
| Update every (seconds) | `updateSeconds` | `6` (min 2) | Editable only with the Custom speed |
| …once this many new characters were said | `minNewChars` | `40` (min 1) | Editable only with the Custom speed |

| Speed preset | `updateSeconds` | `minNewChars` |
|---|---:|---:|
| Live | 4 | 25 |
| Balanced | 6 | 40 |
| Economical | 20 | 150 |
| Custom | your value | your value |

An update runs only when **both** are true: `updateSeconds` have passed since the last update, **and** at least `minNewChars` new transcript characters are ready.

## Section 2: AI model for transcript → notes

Pick **Cloud** or **Local** first, then a provider and a model. Nothing is preselected. Until a model is chosen, words are still captured but no notes are written.

- **Cloud:** Anthropic, OpenAI, Gemini, OpenRouter, LiteLLM proxy (optional, only if you run one), OpenAI-compatible.
- **Local:** Ollama, or an OpenAI-compatible server such as LM Studio, vLLM or llama.cpp.

The Cloud / Local choice is not stored. The page works it out from the provider, and an OpenAI-compatible server counts as local when its URL is on this computer.

| Field | Storage key | Default |
|---|---|---|
| Provider | `provider` | empty |
| Anthropic, OpenAI, Gemini, OpenRouter API keys | `anthropicKey`, `openaiKey`, `geminiKey`, `openrouterKey` | empty |
| LiteLLM proxy URL and key | `litellmUrl`, `litellmKey` | `http://localhost:4000`, empty |
| OpenAI-compatible base URL and key | `compatUrl`, `compatKey` | `http://localhost:1234/v1`, empty |
| Ollama URL | `ollamaUrl` | `http://localhost:11434` |
| Model (one per provider) | `anthropicModel`, `openaiModel`, `geminiModel`, `openrouterModel`, `litellmModel`, `compatModel`, `ollamaModel` | empty |

- Only the key and URL fields for the chosen provider are shown.
- The model picker loads the list live from the provider (`listModels()` in `lib/llm.js`). ↻ reloads it, a search box appears at 25 or more models, and "Other" lets you type a name.
- The **notes quality** guide under the picker (stars, speed, cost) comes from `lib/model-guide.js`. It rates by model family and size, not by the benchmark.
- **Test model** saves the settings, sends a short request and shows ✓ or ✗.

## Section 3: How the words are captured

| Field | Storage key | Default | Notes |
|---|---|---|---|
| Live captions / AI transcription | `source` | `captions` | `captions` or `audio`. The same setting as the side panel dropdown |

The rest shows only for AI transcription. The list of services follows the Cloud / Local choice in section 2: Cloud offers Deepgram, AssemblyAI, Groq, OpenAI and LiteLLM; Local offers a Whisper-style server. ★ marks the recommended ones (Deepgram, AssemblyAI, Groq).

| Field | Storage key | Default | Notes |
|---|---|---|---|
| Speech-to-text service | `sttProvider` | `groq` | Deepgram and AssemblyAI stream live; the others send clips |
| Groq, Deepgram, AssemblyAI API keys | `groqKey`, `deepgramKey`, `assemblyaiKey` | empty | |
| OpenAI key, LiteLLM URL and key | `openaiKey`, `litellmUrl`, `litellmKey` | as in section 2 | The same values as section 2. The fields are hidden here when the notes model already uses that provider |
| Local server URL and key | `sttCustomUrl`, `sttCustomKey` | `http://localhost:8000/v1`, empty | Any server with an OpenAI-style `/audio/transcriptions` endpoint |
| Label speakers | `sttSpeakers` | `false` | Streaming services only |
| Speech-to-text model | `sttModel` | empty, then the service's default | Deepgram `nova-3`, AssemblyAI `assemblyai-stt-3-7-realtime`, Groq `whisper-large-v3-turbo`, OpenAI `gpt-4o-mini-transcribe`, local `Systran/faster-whisper-small`; LiteLLM has none |
| Language | `sttLanguage` | empty (auto) | |
| Clip length (seconds) | `chunkSeconds` | `15` (kept between 5 and 60) | Hidden for streaming services |
| Include my microphone | `includeMic` | `true` | |

## Stored outside `settings`

These are separate keys in `chrome.storage.local`, not on this page:

| Key | What it holds |
|---|---|
| `session:<key>` | Notes, context and transcript for one Meet call, YouTube video or other site |
| `popoutBounds` | Size and position of the pop-out window |
| `benchMode` | Whether the Benchmark tools show in the debug log |

## Save, permissions and old settings

**Save** writes everything with `saveSettings()`. For an OpenAI-compatible, Ollama, LiteLLM or local speech-to-text URL, Chrome is first asked for permission to reach that address. If you refuse, the settings still save, but calls to that URL fail. ↻ and **Test model** ask for the same permission.

`loadSettings()` also cleans up settings from older versions: it replaces the slow v0.1 timing (20 s / 120 characters), clears a Claude provider that has no key, clears old default models of providers you aren't using, and picks the speed preset that matches saved timing.

## Decisions and open items

Decided by pk on 2026-12-17 and built in PR 4: keep Append / Rewrite, with rewrite only at Stop; speed presets with recommended models; standing instructions kept as they were.

Discussed but not decided: an Auto source (captions on Meet and YouTube, tab audio elsewhere), Lecture / Meeting profiles, Obsidian export settings, and renaming the page from "Meet Voice Notes".

The page as it was before the redesign is in this file's [earlier version](https://github.com/PramodCodes/yw-yappwrite/blob/1a06639/docs/settings-current.md).
