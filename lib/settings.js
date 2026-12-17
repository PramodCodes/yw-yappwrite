export const PROVIDERS = {
  anthropic: { label: 'Anthropic (Claude)', defaultModel: 'claude-opus-5-5' },
  openai: { label: 'OpenAI', defaultModel: 'gpt-5-mini' },
  gemini: { label: 'Google Gemini', defaultModel: 'gemini-2.5-flash' },
  openrouter: { label: 'OpenRouter (hundreds of models, one key)', defaultModel: '' },
  litellm: { label: 'LiteLLM proxy (optional: only if you run your own proxy)', defaultModel: '' },
  compat: { label: 'OpenAI-compatible (Groq, LM Studio, vLLM…)', defaultModel: '' },
  ollama: { label: 'Local: Ollama', defaultModel: 'llama3.2' },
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

export const DEFAULTS = {
  provider: 'anthropic',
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

  updateStyle: 'append', // 'append' | 'rewrite'
  updateSeconds: 6,
  minNewChars: 40,
  standingInstructions: '',
};

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  const s = { ...DEFAULTS, ...(settings || {}) };
  // v0.1 saved slow defaults (every 20 s after 120 characters); move those to the faster ones.
  if (s.updateSeconds === 20 && s.minNewChars === 120) {
    s.updateSeconds = DEFAULTS.updateSeconds;
    s.minNewChars = DEFAULTS.minNewChars;
  }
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

export function modelLabel(s) {
  return `${providerName(s.provider)} · ${currentModel(s) || 'no model set'}`;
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
