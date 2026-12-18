export const PROVIDERS = {
  anthropic: { label: 'Anthropic (Claude)', defaultModel: '' },
  openai: { label: 'OpenAI', defaultModel: '' },
  gemini: { label: 'Google Gemini', defaultModel: '' },
  openrouter: { label: 'OpenRouter (hundreds of models, one key)', defaultModel: '' },
  litellm: { label: 'LiteLLM proxy (optional: only if you run your own proxy)', defaultModel: '' },
  compat: { label: 'OpenAI-compatible (Groq, LM Studio, vLLM…)', defaultModel: '' },
  ollama: { label: 'Local: Ollama', defaultModel: '' },
};

// The first three are the recommended ones for transcription: fast, accurate and cheap.
export const STT_PROVIDERS = {
  deepgram: { label: '★ Deepgram (live streaming, Nova-3)', recommended: true, streaming: true, defaultModel: 'nova-3',
    models: ['nova-3', 'nova-3-medical', 'nova-2'] },
  assemblyai: { label: '★ AssemblyAI (live streaming, STT-3.7 / Universal-Streaming)', recommended: true, streaming: true, defaultModel: 'assemblyai-stt-3-7-realtime',
    models: ['assemblyai-stt-3-7-realtime', 'universal-3-6-pro', 'universal-streaming-english', 'universal-streaming-multilingual'] },
  groq: { label: '★ Groq Whisper (fast, cheap, 15 s clips)', recommended: true, url: 'https://api.groq.com/openai/v1', defaultModel: 'whisper-large-v3-turbo' },
  openai: { label: 'OpenAI (15 s clips)', url: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini-transcribe' },
  litellm: { label: 'LiteLLM proxy (15 s clips)', url: '', defaultModel: '' },
  custom: { label: 'Custom / local Whisper server', url: 'http://localhost:8000/v1', defaultModel: 'Systran/faster-whisper-small' },
};

// Update speed presets for live notes. Each one sets how often the notes model is called.
// `recommend` picks suitable models from the provider's live model list (newest first), so it never goes stale.
export const SPEEDS = {
  live: {
    label: 'Live: notes follow within a few seconds (most model calls)',
    updateSeconds: 4, minNewChars: 25,
    hint: 'Many short calls: pick a small, fast model.',
    recommend: { name: /haiku|nano|(?<!ge)mini|flash-lite|flash|instant|turbo/i, maxB: 4.5 },
  },
  balanced: {
    label: 'Balanced: every ~6 seconds (default)',
    updateSeconds: 6, minNewChars: 40,
    hint: 'A fast mid-size model keeps up and writes good notes.',
    recommend: { name: /haiku|sonnet|(?<!ge)mini|flash(?!-lite)/i, minB: 3, maxB: 14.5 },
  },
  economical: {
    label: 'Economical: every ~20 seconds (fewest model calls)',
    updateSeconds: 20, minNewChars: 150,
    hint: 'Fewer, longer calls: a stronger model is affordable and writes better notes.',
    recommend: { name: /opus|sonnet|pro\b|gpt-\d+(\.\d+)?$|large|70b|32b|27b/i, minB: 12 },
  },
  custom: { label: 'Custom: set the numbers yourself', hint: '' },
};

/** Which preset the timing numbers match, or 'custom'. */
export function speedFor(s) {
  for (const [k, v] of Object.entries(SPEEDS)) if (v.updateSeconds === s.updateSeconds && v.minNewChars === s.minNewChars) return k;
  return 'custom';
}

/**
 * Picks up to `max` models from a provider's list that suit a speed preset.
 * Local models (Ollama) are matched by parameter size in their label, others by name.
 */
export function recommendModels(list, speed, provider, max = 4) {
  const r = SPEEDS[speed]?.recommend;
  if (!r || !list?.length) return [];
  const sizeOf = (m) => {
    const hit = /(\d+(?:\.\d+)?)\s*B\b/i.exec(provider === 'ollama' ? m.label : m.id.replace(/.*[:\/-]/, ''));
    return hit ? parseFloat(hit[1]) : null;
  };
  const ok = (m) => {
    const b = sizeOf(m);
    if (provider === 'ollama' || provider === 'compat') {
      if (b == null) return false;
      return b >= (r.minB ?? 0) && b <= (r.maxB ?? Infinity);
    }
    return r.name.test(m.id) && !/(preview|exp|tts|audio|image|realtime|search|embed)/i.test(m.id);
  };
  return list.filter(ok).slice(0, max);
}

export const DEFAULTS = {
  provider: '', // nothing is chosen until you pick a provider and model in Settings
  anthropicKey: '',
  anthropicModel: PROVIDERS.anthropic.defaultModel,
  openaiKey: '',
  openaiModel: PROVIDERS.openai.defaultModel,
  geminiKey: '',
  geminiModel: PROVIDERS.gemini.defaultModel,
  openrouterKey: '',
  openrouterModel: '',
  litellmUrl: 'http://localhost:4000',
  litellmKey: '',
  litellmModel: '',
  compatUrl: 'http://localhost:1234/v1',
  compatKey: '',
  compatModel: '',
  ollamaUrl: 'http://localhost:11434',
  ollamaModel: PROVIDERS.ollama.defaultModel,

  source: 'captions', // 'captions' | 'audio'
  sttProvider: 'groq',
  groqKey: '',
  deepgramKey: '',
  assemblyaiKey: '',
  sttSpeakers: false,
  sttCustomUrl: STT_PROVIDERS.custom.url,
  sttCustomKey: '',
  sttModel: '',
  sttLanguage: '',
  includeMic: true,
  chunkSeconds: 15,

  updateStyle: 'append', // 'append' | 'rewrite' (live notes always append; 'rewrite' tidies the whole page once at Stop)
  speed: 'balanced', // key of SPEEDS
  updateSeconds: 6,
  minNewChars: 40,
  standingInstructions: '',
  vocabulary: '',
  refineSource: 'transcript', // 'transcript' = notes + transcript (default), 'notes' = notes only // names and terms the captions may mishear, one per line
};

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  const s = { ...DEFAULTS, ...(settings || {}) };
  // v0.1 saved slow defaults (every 20 s after 120 characters); move those to the faster ones.
  if (s.updateSeconds === 20 && s.minNewChars === 120) {
    s.updateSeconds = DEFAULTS.updateSeconds;
    s.minNewChars = DEFAULTS.minNewChars;
  }
  // Older versions saved Claude Opus as a default even if you never picked it: without a key it is not a choice.
  if (s.provider === 'anthropic' && !s.anthropicKey) s.provider = '';
  const OLD_DEFAULTS = { anthropic: 'claude-opus-5-5', openai: 'gpt-5-mini', gemini: 'gemini-2.5-flash', ollama: 'llama3.2' };
  for (const [p, m] of Object.entries(OLD_DEFAULTS)) if (s.provider !== p && s[p + 'Model'] === m) s[p + 'Model'] = '';
  // Settings saved before speed presets existed: pick the preset their numbers match.
  if (!settings?.speed) s.speed = speedFor(s);
  return s;
}

export async function saveSettings(patch) {
  const current = await loadSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

export function providerName(p) {
  return ({ anthropic: 'Claude', openai: 'OpenAI', gemini: 'Gemini', openrouter: 'OpenRouter', litellm: 'LiteLLM', compat: 'Custom API', ollama: 'Ollama (local)' })[p] || p;
}

export function currentModel(s) {
  return s[s.provider + 'Model'] || PROVIDERS[s.provider]?.defaultModel || '';
}

/** True once a notes provider is picked, it has its key or address, and a model is chosen. */
export function modelReady(s) {
  if (!s?.provider || !currentModel(s)) return false;
  const need = { anthropic: s.anthropicKey, openai: s.openaiKey, gemini: s.geminiKey, openrouter: s.openrouterKey,
    litellm: s.litellmUrl, compat: s.compatUrl, ollama: s.ollamaUrl }[s.provider];
  return !!(need && String(need).trim());
}

export function modelLabel(s) {
  return modelReady(s) ? `${providerName(s.provider)} · ${currentModel(s)}` : 'No notes model chosen';
}

export function sttConfig(s) {
  const p = STT_PROVIDERS[s.sttProvider] || STT_PROVIDERS.openai;
  const url = s.sttProvider === 'custom' ? s.sttCustomUrl : s.sttProvider === 'litellm' ? s.litellmUrl : p.url;
  const keys = { openai: s.openaiKey, groq: s.groqKey, deepgram: s.deepgramKey, assemblyai: s.assemblyaiKey, litellm: s.litellmKey, custom: s.sttCustomKey };
  return {
    provider: STT_PROVIDERS[s.sttProvider] ? s.sttProvider : 'openai',
    streaming: !!p.streaming,
    url: (url || '').replace(/\/+$/, ''),
    key: keys[s.sttProvider] ?? s.openaiKey,
    model: s.sttModel || p.defaultModel,
    language: s.sttLanguage,
    speakers: !!s.sttSpeakers,
  };
}
