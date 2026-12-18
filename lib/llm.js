// One function, many providers. Plain fetch so the extension needs no build step.
// Replies are streamed, so notes can appear word by word while the model writes.

export class LLMError extends Error {}

const OPENROUTER_URL = 'https://openrouter.ai/api/v1';
const trimSlash = (u) => (u || '').replace(/\/+$/, '');

// Claude models that accept output_config.effort, and those that accept server-side fallbacks.
const EFFORT_MODELS = /claude-(opus-5|sonnet-5|haiku-5|fable-5|mythos-5|opus-4-[5678])/;
const FALLBACK_MODELS = /claude-(opus-5|sonnet-5-5|fable-5-[12]|mythos-5-[12])/;

async function httpError(res, url) {
  const text = await res.text().catch(() => '');
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  const msg = data?.error?.message || data?.error || text.slice(0, 300);
  const err = new LLMError(`${res.status} from ${new URL(url).host}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  err.status = res.status;
  return err;
}

/**
 * POSTs a request and reads a streamed reply. `format` is 'sse' (data: lines) or 'ndjson' (Ollama).
 * `pick(event)` returns { text?, error?, refusal? } for each parsed event.
 */
async function streamRequest({ url, headers, body, format, pick, onDelta, onUsage, signal }) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new LLMError(`Could not reach ${new URL(url).host}: ${e.message}`);
  }
  if (!res.ok) throw await httpError(res, url);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let out = '';
  const handle = (line) => {
    line = line.trim();
    if (!line) return;
    if (format === 'sse') {
      if (!line.startsWith('data:')) return; // event names, keep-alive comments
      line = line.slice(5).trim();
      if (line === '[DONE]') return;
    }
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    const r = pick(ev) || {};
    if (onUsage) {
      const u = usageOf(ev);
      if (u) onUsage(u);
    }
    if (r.error) throw new LLMError(typeof r.error === 'string' ? r.error : r.error.message || JSON.stringify(r.error));
    if (r.refusal) throw new LLMError(r.refusal);
    if (r.text) {
      out += r.text;
      onDelta?.(r.text, out);
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    lines.forEach(handle);
  }
  handle(buf);
  return out;
}

/**
 * Token counts from one streamed event, in any provider's format: { input?, output?, cost? }.
 * Only read when a caller asks for usage (the benchmark does; the extension doesn't).
 */
function usageOf(ev) {
  const num = (v) => (typeof v === 'number' ? v : undefined);
  const pickDefined = (o) => {
    const out = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
    return Object.keys(out).length ? out : null;
  };
  if (ev.type === 'message_start' && ev.message?.usage) {
    const u = ev.message.usage; // Anthropic: input counted at the start
    return pickDefined({ input: (num(u.input_tokens) || 0) + (num(u.cache_read_input_tokens) || 0) + (num(u.cache_creation_input_tokens) || 0), output: num(u.output_tokens) });
  }
  if (ev.type === 'message_delta' && ev.usage) return pickDefined({ output: num(ev.usage.output_tokens) });
  if (ev.usage && typeof ev.usage === 'object') {
    // OpenAI-style final chunk; OpenRouter also reports the charged cost in dollars.
    return pickDefined({ input: num(ev.usage.prompt_tokens), output: num(ev.usage.completion_tokens), cost: num(ev.usage.cost) });
  }
  if (ev.usageMetadata) return pickDefined({ input: num(ev.usageMetadata.promptTokenCount), output: (num(ev.usageMetadata.candidatesTokenCount) || 0) + (num(ev.usageMetadata.thoughtsTokenCount) || 0) });
  if (ev.done && (ev.prompt_eval_count != null || ev.eval_count != null)) return pickDefined({ input: num(ev.prompt_eval_count), output: num(ev.eval_count) });
  return null;
}

function anthropicReq({ system, user, settings, effort }) {
  if (!settings.anthropicKey) throw new LLMError('Add your Anthropic API key in Settings.');
  const model = settings.anthropicModel;
  const body = { model, max_tokens: 16000, stream: true, system, messages: [{ role: 'user', content: user }] };
  const headers = {
    'x-api-key': settings.anthropicKey,
    'anthropic-version': '2023-06-01',
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  if (EFFORT_MODELS.test(model) && effort) body.output_config = { effort };
  const pick = (ev) => {
    if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') return { text: ev.delta.text };
    if (ev.type === 'message_delta' && ev.delta?.stop_reason === 'refusal') {
      return { refusal: 'Claude declined this request' + (ev.delta.stop_details?.explanation ? `: ${ev.delta.stop_details.explanation}` : '.') };
    }
    if (ev.type === 'error') return { error: ev.error };
    return null;
  };
  const plain = { url: 'https://api.anthropic.com/v1/messages', headers, body, format: 'sse', pick };
  if (!FALLBACK_MODELS.test(model)) return [plain];
  // Server-side fallback lets another model answer if this one declines; retry plain if the API rejects it.
  return [
    { ...plain, headers: { ...headers, 'anthropic-beta': 'server-side-fallback-2026-07-01' }, body: { ...body, fallbacks: 'default' } },
    plain,
  ];
}

function openaiLikeReq({ system, user, url, key, model, extraHeaders = {} }) {
  if (!model) throw new LLMError('Pick a model in Settings.');
  return [{
    url: trimSlash(url) + '/chat/completions',
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...extraHeaders },
    body: { model, stream: true, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] },
    format: 'sse',
    openaiStyle: true,
    pick: (ev) => (ev.error ? { error: ev.error } : { text: ev.choices?.[0]?.delta?.content || '' }),
  }];
}

function geminiReq({ system, user, settings }) {
  if (!settings.geminiKey) throw new LLMError('Add your Gemini API key in Settings.');
  const model = encodeURIComponent(settings.geminiModel);
  return [{
    url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
    headers: { 'x-goog-api-key': settings.geminiKey },
    body: { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }] },
    format: 'sse',
    pick: (ev) => {
      if (ev.promptFeedback?.blockReason) return { error: `Gemini blocked the request: ${ev.promptFeedback.blockReason}` };
      return { text: (ev.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('') };
    },
  }];
}

function ollamaReq({ system, user, settings }) {
  const body = {
    model: settings.ollamaModel,
    stream: true,
    keep_alive: '30m', // keep the model in GPU memory between updates
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  };
  const base = {
    url: trimSlash(settings.ollamaUrl) + '/api/chat',
    headers: {},
    format: 'ndjson',
    pick: (ev) => (ev.error ? { error: ev.error } : { text: ev.message?.content || '' }),
  };
  // think:false turns off "thinking" on models like qwen3, which otherwise adds many seconds per update.
  // Models without a thinking mode may reject the flag, so fall back to a plain request.
  return [{ ...base, body: { ...body, think: false } }, { ...base, body }];
}

function buildRequests(args) {
  const reqs = buildProviderRequests(args);
  // Ask OpenAI-style servers to send token counts at the end of the stream. Skipped for 'compat'
  // (custom servers), because some reject unknown fields; those still count if the server sends usage anyway.
  if (args.wantUsage && args.settings.provider !== 'compat') reqs.filter((r) => r.openaiStyle).forEach((r) => (r.body.stream_options = { include_usage: true }));
  return reqs;
}

function buildProviderRequests({ system, user, settings, effort }) {
  switch (settings.provider) {
    case 'anthropic':
      return anthropicReq({ system, user, settings, effort });
    case 'openai':
      if (!settings.openaiKey) throw new LLMError('Add your OpenAI API key in Settings.');
      return openaiLikeReq({ system, user, url: 'https://api.openai.com/v1', key: settings.openaiKey, model: settings.openaiModel });
    case 'gemini':
      return geminiReq({ system, user, settings });
    case 'openrouter':
      if (!settings.openrouterKey) throw new LLMError('Add your OpenRouter API key in Settings.');
      return openaiLikeReq({
        system, user, url: OPENROUTER_URL, key: settings.openrouterKey, model: settings.openrouterModel,
        extraHeaders: { 'X-Title': 'Meet Voice Notes' },
      });
    case 'litellm':
      if (!settings.litellmUrl) throw new LLMError('Set your LiteLLM proxy URL in Settings.');
      return openaiLikeReq({ system, user, url: settings.litellmUrl, key: settings.litellmKey, model: settings.litellmModel });
    case 'compat':
      if (!settings.compatUrl) throw new LLMError('Set the base URL for your OpenAI-compatible provider in Settings.');
      return openaiLikeReq({ system, user, url: settings.compatUrl, key: settings.compatKey, model: settings.compatModel });
    case 'ollama':
      return ollamaReq({ system, user, settings });
    default:
      throw new LLMError(`Unknown provider: ${settings.provider}`);
  }
}

function friendly(e, settings) {
  if (settings.provider === 'ollama') {
    if (e.status === 403) return new LLMError('Ollama refused the extension. Restart Ollama with OLLAMA_ORIGINS=chrome-extension://* (see README).');
    if (e.status === 404) return new LLMError(`Ollama doesn't have the model "${settings.ollamaModel}". Pick an installed model in Settings.`);
  }
  return e;
}

// Hides <think>…</think> blocks (some local models write their reasoning inline), even mid-stream.
export function visibleText(raw) {
  let s = raw.replace(/<think>[\s\S]*?<\/think>/g, '');
  const open = s.indexOf('<think>');
  if (open !== -1) s = s.slice(0, open);
  return s;
}

function clean(s) {
  s = visibleText(s).trim();
  const m = s.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/);
  return m ? m[1].trim() : s;
}

/**
 * Returns the model's text reply. effort: 'low' for live updates, 'medium' for refinements.
 * onDelta(visibleSoFar) is called as words arrive.
 */
export async function complete({ system, user, settings, effort = 'low', onDelta, onUsage, signal }) {
  const attempts = buildRequests({ system, user, settings, effort, wantUsage: !!onUsage });
  let lastErr;
  for (let i = 0; i < attempts.length; i++) {
    const req = attempts[i];
    try {
      const raw = await streamRequest({
        ...req,
        signal,
        onUsage,
        onDelta: onDelta ? (_d, all) => onDelta(visibleText(all)) : null,
      });
      return clean(raw);
    } catch (e) {
      lastErr = e;
      const canRetry = i < attempts.length - 1 && e.status === 400 && /fallback|think/i.test(e.message);
      if (!canRetry) break;
    }
  }
  throw friendly(lastErr, settings);
}

// ---------- model discovery ----------

async function getJSON(url, headers = {}) {
  let res;
  try {
    res = await fetch(url, { headers });
  } catch (e) {
    throw new LLMError(`Could not reach ${new URL(url).host}: ${e.message}`);
  }
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!res.ok) {
    const msg = data?.error?.message || data?.error || text.slice(0, 200);
    throw new LLMError(`${res.status} from ${new URL(url).host}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  return data;
}

const NON_CHAT = /(embed|whisper|tts|transcribe|dall-e|image|moderation|realtime|audio|search|davinci|babbage|computer-use|sora)/i;
const STT = /(whisper|transcribe)/i;

async function openaiModelIds(baseUrl, key) {
  const data = await getJSON(trimSlash(baseUrl) + '/models', key ? { authorization: `Bearer ${key}` } : {});
  const list = data?.data || data?.models || [];
  return list
    .slice()
    .sort((a, b) => (b.created || 0) - (a.created || 0))
    .map((m) => ({ id: m.id || m.name, label: m.id || m.name }))
    .filter((m) => m.id);
}

/**
 * Lists models the chosen provider offers, as [{ id, label }].
 * kind: 'chat' for the notes model, 'stt' for speech-to-text.
 */
export async function listModels(provider, s, kind = 'chat') {
  if (kind === 'stt') {
    const { STT_PROVIDERS } = await import('./settings.js');
    // Streaming providers have a short, fixed set of live models.
    if (STT_PROVIDERS[provider]?.models) return STT_PROVIDERS[provider].models.map((id) => ({ id, label: id }));
    if (provider === 'openai') {
      if (!s.openaiKey) throw new LLMError('Enter your OpenAI API key to load models.');
      return (await openaiModelIds(STT_PROVIDERS.openai.url, s.openaiKey)).filter((m) => STT.test(m.id));
    }
    if (provider === 'groq') {
      if (!s.groqKey) throw new LLMError('Enter your Groq API key to load models.');
      return (await openaiModelIds(STT_PROVIDERS.groq.url, s.groqKey)).filter((m) => STT.test(m.id));
    }
    const [base, key] = provider === 'litellm' ? [s.litellmUrl, s.litellmKey] : [s.sttCustomUrl, s.sttCustomKey];
    if (!base) throw new LLMError('Enter the base URL to load models.');
    const all = await openaiModelIds(base, key);
    const stt = all.filter((m) => STT.test(m.id));
    return stt.length ? stt : all;
  }

  switch (provider) {
    case 'anthropic': {
      if (!s.anthropicKey) throw new LLMError('Enter your Anthropic API key to load models.');
      const data = await getJSON('https://api.anthropic.com/v1/models?limit=1000', {
        'x-api-key': s.anthropicKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      });
      return (data?.data || []).map((m) => ({ id: m.id, label: m.display_name ? `${m.display_name} (${m.id})` : m.id }));
    }
    case 'openai': {
      if (!s.openaiKey) throw new LLMError('Enter your OpenAI API key to load models.');
      return (await openaiModelIds('https://api.openai.com/v1', s.openaiKey)).filter((m) => !NON_CHAT.test(m.id));
    }
    case 'gemini': {
      if (!s.geminiKey) throw new LLMError('Enter your Gemini API key to load models.');
      const data = await getJSON('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', {
        'x-goog-api-key': s.geminiKey,
      });
      return (data?.models || [])
        .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
        .filter((m) => !NON_CHAT.test(m.name))
        .map((m) => {
          const id = m.name.replace(/^models\//, '');
          return { id, label: m.displayName ? `${m.displayName} (${id})` : id };
        });
    }
    case 'openrouter': {
      // The model list is public; the key is only needed to call a model.
      const data = await getJSON(OPENROUTER_URL + '/models');
      const perM = (v) => (v == null || isNaN(+v) ? null : +v * 1e6);
      return (data?.data || [])
        .filter((m) => (m.architecture?.output_modalities || ['text']).includes('text'))
        .map((m) => {
          const inP = perM(m.pricing?.prompt);
          const outP = perM(m.pricing?.completion);
          const price = inP === 0 && outP === 0 ? ' · free' : inP != null ? ` · $${inP.toFixed(2)}/$${(outP ?? 0).toFixed(2)} per M` : '';
          return { id: m.id, label: `${m.name || m.id}${price}` };
        })
        .sort((a, b) => a.label.localeCompare(b.label));
    }
    case 'litellm': {
      if (!s.litellmUrl) throw new LLMError('Enter your LiteLLM proxy URL to load models.');
      try {
        return (await openaiModelIds(s.litellmUrl, s.litellmKey)).filter((m) => !/(embed|whisper|tts|transcribe)/i.test(m.id));
      } catch (e) {
        if (/^401/.test(e.message)) throw new LLMError('LiteLLM refused the key. Use a virtual key or the master key from your proxy config.');
        throw new LLMError(`${e.message}. Is the LiteLLM proxy running (litellm --config config.yaml)?`);
      }
    }
    case 'compat': {
      if (!s.compatUrl) throw new LLMError('Enter the base URL to load models.');
      return (await openaiModelIds(s.compatUrl, s.compatKey)).filter((m) => !/(embed|whisper|tts)/i.test(m.id));
    }
    case 'ollama': {
      let data;
      try {
        data = await getJSON(trimSlash(s.ollamaUrl) + '/api/tags');
      } catch (e) {
        if (/^403/.test(e.message)) {
          throw new LLMError('Ollama refused the extension. Restart Ollama with OLLAMA_ORIGINS=chrome-extension://* (see README).');
        }
        throw new LLMError(`${e.message}. Is Ollama running?`);
      }
      const models = data?.models || [];
      if (!models.length) throw new LLMError('Ollama has no models installed. Run e.g. "ollama pull qwen3:4b".');
      return models.map((m) => {
        const size = m.details?.parameter_size ? ` · ${m.details.parameter_size}` : '';
        return { id: m.name, label: m.name + size };
      });
    }
    default:
      return [];
  }
}
