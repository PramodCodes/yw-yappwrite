# Settings page: current state and planned changes

A snapshot of the settings page (`options/options.html`, `options/options.js`) as of v0.3 (main after PR 1), written before the redesign so the old behaviour stays on record.

All settings are stored as one object under the key `settings` in `chrome.storage.local`. Defaults and the provider lists live in `lib/settings.js`. `loadSettings()` merges saved values over `DEFAULTS`. It also migrates the slow v0.1 timing defaults (20 s / 120 chars) to the current ones.

## How the pieces fit

```
source (side panel dropdown, not on this page)
 ├─ "captions" → content/meet-captions.js reads Google Meet captions ─┐
 └─ "audio"    → lib/audio.js records tab (+ mic), sends clips to STT ─┤
                                                                       ▼
                                                              transcript in side panel
                                                                       ▼
                         notes LLM (section 1) on a timer (section 2) → notes
```

The LLM runs for both sources. Section 3 (speech-to-text) is only used when the source is "audio".

## Section 1: AI model for notes

| Field | Storage key | Default | Read by |
|---|---|---|---|
| Provider | `provider` | `anthropic` | `lib/llm.js` (request building), `sidepanel.js` (info pill) |
| Anthropic API key | `anthropicKey` | empty | `lib/llm.js` |
| OpenAI API key | `openaiKey` | empty | `lib/llm.js`; also used for OpenAI STT via `sttConfig()` |
| Gemini API key | `geminiKey` | empty | `lib/llm.js` |
| OpenRouter API key | `openrouterKey` | empty | `lib/llm.js` |
| LiteLLM proxy URL | `litellmUrl` | `http://localhost:4000` | `lib/llm.js`; also LiteLLM STT via `sttConfig()` |
| LiteLLM proxy key | `litellmKey` | empty | `lib/llm.js`, `sttConfig()` |
| OpenAI-compatible base URL | `compatUrl` | `http://localhost:1234/v1` | `lib/llm.js` |
| OpenAI-compatible key | `compatKey` | empty | `lib/llm.js` |
| Ollama URL | `ollamaUrl` | `http://localhost:11434` | `lib/llm.js` |
| Model (one per provider) | `anthropicModel`, `openaiModel`, `geminiModel`, `openrouterModel`, `litellmModel`, `compatModel`, `ollamaModel` | `claude-opus-5-5`, `gpt-5-mini`, `gemini-2.5-flash`, empty, empty, empty, `llama3.2` | `lib/llm.js` via `currentModel()` |

- Providers: Anthropic, OpenAI, Gemini, OpenRouter, LiteLLM proxy (optional, only if you run one), OpenAI-compatible, Ollama.
- Only the key/URL fields for the chosen provider are shown.
- The model picker loads the list live from the provider (`listModels()` in `lib/llm.js`). ↻ reloads it, a search box appears at 25+ models, and "Other…" lets you type a name. For Ollama, a saved model that isn't installed is replaced with the first installed one.
- **Test model** saves the settings, then sends a short "say hello" request (`complete()`, effort `low`) and shows ✓ or ✗.

## Section 2: Live notes

| Field | Storage key | Default | Read by |
|---|---|---|---|
| How notes update | `updateStyle` | `append` | `sidepanel.js` `runUpdate()`: `append` streams new lines to the bottom (`appendPrompt`); `rewrite` regenerates the whole page (`rewritePrompt`) and skips the update if you typed meanwhile |
| Update every (seconds) | `updateSeconds` | `6` (min 2) | `sidepanel.js` 1-second timer |
| …once this many new characters | `minNewChars` | `40` (min 1) | `sidepanel.js` 1-second timer |
| Standing instructions | `standingInstructions` | empty | `sidepanel.js` → `lib/prompts.js` `contextBlock()`, added to append, rewrite and refine prompts |

An update runs only when **both** are true: `updateSeconds` have passed since the last update, **and** at least `minNewChars` new transcript characters have arrived.

## Section 3: Tab audio + mic source

Used only when the side panel source is "Tab audio + mic". Providers: ★ Deepgram and ★ AssemblyAI (live streaming), ★ Groq Whisper, OpenAI, LiteLLM proxy (these three send 15 s clips), and a custom/local Whisper server. ★ marks the recommended ones.

| Field | Storage key | Default | Read by |
|---|---|---|---|
| Speech-to-text provider | `sttProvider` | `groq` | `lib/settings.js` `sttConfig()` |
| Groq API key | `groqKey` | empty | `sttConfig()`, `lib/llm.js` (STT model list) |
| Deepgram API key | `deepgramKey` | empty | `sttConfig()` (live streaming) |
| AssemblyAI API key | `assemblyaiKey` | empty | `sttConfig()` (live streaming) |
| Label speakers | `sttSpeakers` | `false` | `sttConfig()`; shown only for streaming providers |
| LiteLLM URL and key (copy) | `litellmUrl`, `litellmKey` (fields `litellmUrl2`, `litellmKey2` kept in sync with section 1) | as above | `sttConfig()` |
| OpenAI API key (copy) | `openaiKey` (same key as section 1; field `openaiKey2` is kept in sync) | empty | `sttConfig()` |
| Custom STT base URL | `sttCustomUrl` | `http://localhost:8000/v1` | `sttConfig()`, `lib/llm.js` |
| Custom STT key | `sttCustomKey` | empty | `sttConfig()`, `lib/llm.js` |
| STT model | `sttModel` | empty → provider default (Deepgram `nova-3`, AssemblyAI `assemblyai-stt-3-7-realtime`, Groq `whisper-large-v3-turbo`, OpenAI `gpt-4o-mini-transcribe`, custom `Systran/faster-whisper-small`) | `sttConfig()` |
| Language | `sttLanguage` | empty (auto) | `sttConfig()` |
| Clip length (seconds) | `chunkSeconds` | `15` (clamped 5–60) | `lib/audio.js`; hidden for streaming providers |
| Include my microphone | `includeMic` | `true` | `lib/audio.js`, `sidepanel.js` |

## Not on this page

| Setting | Storage key | Default | Where it's set |
|---|---|---|---|
| Source | `source` | `captions` | Side panel dropdown (`captions` or `audio`) |

## Save and permissions

**Save** writes everything with `saveSettings()`. If the provider is `compat`, `ollama` or `litellm`, or the STT provider is `custom` or `litellm`, Chrome is first asked for host permission on that URL's origin. If you refuse, the settings still save, but calls to that URL fail. The ↻ buttons and Test model ask for the same permission.

## Known overlaps (input for the redesign)

- The OpenAI key, and the LiteLLM URL and key, appear in sections 1 and 3. A Groq key may be needed twice: once as the STT key, and again under "OpenAI-compatible" if you also want Groq for notes.
- `updateSeconds` and `minNewChars` both gate updates. In audio mode, `chunkSeconds` limits how often text arrives anyway, so "every 6 s" is misleading there (less so with streaming STT).
- The source switch is in the side panel, but its settings are here.
- The page still says "Meet Voice Notes".

## Planned changes (decided by pk, 2026-12-17)

Items 1–3 and the layout below are built in the settings redesign PR.

1. **Keep the Append / Rewrite choice, but rewrite only at Stop.** During a session, notes always append. If Rewrite is chosen, one full rewrite runs when you press Stop.
2. **Speed preset with recommended models.** Replace the separate timing numbers with a speed preset. When you pick a preset, the page shows models recommended for that speed.
3. **Keep standing instructions as they are** for now. What to do with them is still open.

Other ideas discussed but not yet decided: an Auto source (captions on Meet, tab audio elsewhere), entering each key once, Lecture/Meeting profiles, and Obsidian export settings.

### Layout after the redesign

1. **How the words are captured:** *Live captions* (Google Meet or YouTube captions, free) or *AI transcription* (tab audio + mic). AI transcription has a Cloud / Local switch; Local is a Whisper-style server on your computer. This is the same `source` setting as the side panel dropdown.
2. **Notes AI:** Cloud / Local switch, then provider and model. Under the model, a **notes quality** guide (stars, speed, cost) from `lib/model-guide.js`, rated by model family and size.
3. **How notes are written:** Append only, or Append then rewrite at Stop; update speed preset with recommended models; standing instructions.

The OpenAI key and the LiteLLM URL/key are now shown once: when the notes AI uses the same provider, the transcription section says it reuses them instead of showing a second field.
