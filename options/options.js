import { DEFAULTS, PROVIDERS, STT_PROVIDERS, SPEEDS, recommendModels, providerName, modelReady, loadSettings, saveSettings } from '../lib/settings.js';
import { complete, listModels } from '../lib/llm.js';
import { rateModel, speedWarning } from '../lib/model-guide.js';

const $ = (id) => document.getElementById(id);
const FIELDS = Object.keys(DEFAULTS).filter((k) => !['source', 'provider', 'sttProvider'].includes(k)).concat(['provider', 'sttProvider']);

const radio = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value;
const setRadio = (name, value) => {
  const r = document.querySelector(`input[name="${name}"][value="${value}"]`);
  if (r) r.checked = true;
};

// Cloud vs local. An OpenAI-compatible server counts as local when its URL is on this computer.
const isLocalUrl = (u) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(u || '');
const NOTES_LISTS = {
  cloud: ['anthropic', 'openai', 'gemini', 'openrouter', 'compat', 'litellm'],
  local: ['ollama', 'compat'],
};
const NOTES_LABELS = {
  cloud: { compat: 'Other OpenAI-compatible API (Groq, Together…)' },
  local: { compat: 'LM Studio, vLLM or llama.cpp (OpenAI-compatible)', ollama: 'Ollama' },
};
const STT_LISTS = { cloud: ['deepgram', 'assemblyai', 'groq', 'openai', 'litellm'], local: ['custom'] };
const notesWhereOf = (s) => (s.provider === 'ollama' || (s.provider === 'compat' && isLocalUrl(s.compatUrl)) ? 'local' : 'cloud');

function fillSelect(sel, ids, labels, value, placeholder) {
  sel.replaceChildren(...(placeholder ? [new Option(placeholder, '')] : []), ...ids.map((id) => new Option(labels(id), id)));
  sel.value = ids.includes(value) ? value : placeholder ? '' : ids[0];
  return sel.value !== value;
}
// Nothing is preselected: no provider until you pick Cloud or Local and then a provider.
function fillProviders(current = $('provider').value) {
  const where = radio('notesWhere');
  if (!where) return fillSelect($('provider'), [], () => '', '', 'Choose Cloud or Local first');
  return fillSelect($('provider'), NOTES_LISTS[where], (id) => NOTES_LABELS[where][id] || PROVIDERS[id].label, current, 'Choose a provider…');
}
function fillSttProviders(current = $('sttProvider').value) {
  const where = radio('notesWhere') || 'cloud'; // one Cloud/Local choice for notes and transcription
  return fillSelect($('sttProvider'), STT_LISTS[where], (id) => STT_PROVIDERS[id].label, current);
}
fillProviders('');
fillSttProviders('groq');
for (const [value, { label }] of Object.entries(SPEEDS)) $('speed').add(new Option(label, value));

// AI providers that can also turn audio into text with the same key. Others need a transcription service.
const SAME_STT = { openai: 'openai', litellm: 'litellm' };

function showGroups() {
  const p = $('provider').value;
  document.querySelectorAll('[data-provider]').forEach((g) => g.classList.toggle('show', g.dataset.provider === p));
  const local = radio('notesWhere') === 'local';
  // Transcription uses the AI provider itself when it can; otherwise a small extra picker appears.
  const same = SAME_STT[p];
  if (same && $('sttProvider').value !== same) {
    fillSttProviders(same);
    $('sttProvider').dispatchEvent(new Event('change'));
    return; // the change handler calls showGroups again
  }
  const s = $('sttProvider').value;
  const name = p ? (NOTES_LABELS[radio('notesWhere')]?.[p] || providerName(p)) : '';
  $('sttSame').textContent = !p
    ? 'Choose an AI provider above first.'
    : same
      ? `Uses your ${name} provider and key for transcription too. Nothing else to set up.`
      : local
        ? `${name} can't turn audio into text, so AI transcription needs a local Whisper server:`
        : `${name} can't turn audio into text, so pick a transcription service for AI transcription:`;
  const pickStt = !!p && !same;
  $('sttTranscribeParts').classList.toggle('hidden', !p);
  // Model, quality and test only appear once a provider is chosen.
  const chosen = !!p;
  $('provider').closest('label').classList.toggle('hidden', !radio('notesWhere'));
  $('modelSelect').closest('.picker-row').classList.toggle('hidden', !chosen);
  $('testLlm').closest('.row').classList.toggle('hidden', !chosen);
  if (!chosen) $('modelQuality').classList.add('hidden');
  $('noModel').classList.toggle('hidden', chosen);
  $('sttProviderRow').classList.toggle('hidden', local || !pickStt);
  $('sttRecommend').classList.toggle('hidden', local || !pickStt);
  $('audioSettings').classList.toggle('hidden', radio('source') !== 'audio');
  // OpenAI and LiteLLM credentials are entered once: under Notes AI when the notes use that provider too.
  for (const [id, name] of [['openai', 'OpenAI key'], ['litellm', 'LiteLLM proxy URL and key']]) {
    const g = document.querySelector(`[data-stt="${id}"]`);
    const shared = p === id;
    g.querySelector('.shared-field').classList.toggle('hidden', shared);
    const note = g.querySelector('.shared-note');
    note.textContent = shared ? `Uses the ${name} you entered under AI provider above.` : '';
    note.classList.toggle('hidden', !shared);
  }
  document.querySelectorAll('[data-stt]').forEach((g) => g.classList.toggle('show', g.dataset.stt === s));
  const streaming = !!STT_PROVIDERS[s].streaming;
  document.querySelectorAll('[data-stt-streaming]').forEach((g) => g.classList.toggle('show', streaming));
  document.querySelectorAll('[data-stt-clips]').forEach((g) => g.classList.toggle('hidden', streaming));
  $('sttModel').placeholder = STT_PROVIDERS[s].defaultModel;
}

function read() {
  const out = { source: radio('source') || 'captions' };
  for (const k of FIELDS) {
    const node = $(k);
    if (!node) continue;
    if (node.type === 'checkbox') out[k] = node.checked;
    else if (node.type === 'number') out[k] = Number(node.value) || DEFAULTS[k];
    else out[k] = node.value.trim();
  }
  // The STT section has its own copy of the OpenAI key field for convenience.
  if ($('openaiKey2').value.trim() && $('openaiKey2').value.trim() !== out.openaiKey) out.openaiKey = $('openaiKey2').value.trim();
  if ($('litellmUrl2').value.trim() && $('litellmUrl2').value.trim() !== out.litellmUrl) out.litellmUrl = $('litellmUrl2').value.trim();
  if ($('litellmKey2').value.trim() && $('litellmKey2').value.trim() !== out.litellmKey) out.litellmKey = $('litellmKey2').value.trim();
  const preset = SPEEDS[out.speed];
  if (preset && out.speed !== 'custom') Object.assign(out, { updateSeconds: preset.updateSeconds, minNewChars: preset.minNewChars });
  for (const p of Object.keys(PROVIDERS)) if (!out[p + 'Model'] && PROVIDERS[p].defaultModel) out[p + 'Model'] = PROVIDERS[p].defaultModel;
  if (!out.sttModel) out.sttModel = STT_PROVIDERS[out.sttProvider]?.defaultModel || '';
  return out;
}

function write(s) {
  setRadio('source', s.source);
  document.querySelectorAll('input[name="notesWhere"]').forEach((r) => (r.checked = false));
  if (s.provider) setRadio('notesWhere', notesWhereOf(s));
  fillProviders(s.provider);
  fillSttProviders(s.sttProvider);
  for (const k of FIELDS) {
    const node = $(k);
    if (!node) continue;
    if (node.type === 'checkbox') node.checked = !!s[k];
    else node.value = s[k] ?? '';
  }
  $('openaiKey2').value = s.openaiKey || '';
  showSpeed();
  $('litellmUrl2').value = s.litellmUrl || '';
  $('litellmKey2').value = s.litellmKey || '';
  showGroups();
}

$('openaiKey').addEventListener('input', () => ($('openaiKey2').value = $('openaiKey').value));
$('openaiKey2').addEventListener('input', () => ($('openaiKey').value = $('openaiKey2').value));
// The LiteLLM URL and key appear in both sections; keep the two copies in step.
for (const [a, b] of [['litellmUrl', 'litellmUrl2'], ['litellmKey', 'litellmKey2']]) {
  $(a).addEventListener('input', () => ($(b).value = $(a).value));
  $(b).addEventListener('input', () => ($(a).value = $(b).value));
}
$('provider').addEventListener('change', showGroups);

// ---------- update speed ----------

function showSpeed() {
  const k = $('speed').value;
  const preset = SPEEDS[k];
  $('speedCustom').classList.toggle('hidden', k !== 'custom');
  if (k !== 'custom' && preset) {
    $('updateSeconds').value = preset.updateSeconds;
    $('minNewChars').value = preset.minNewChars;
  }
  renderRecs();
}

// Shows models from the provider's live list that suit the chosen speed; clicking one selects it.
function renderRecs() {
  const box = $('speedRecs');
  const k = $('speed').value;
  const preset = SPEEDS[k];
  box.replaceChildren();
  if (!preset?.recommend) return;
  const provider = $('provider').value;
  const list = chatPicker.list();
  const recs = recommendModels(list, k, provider);
  const head = document.createElement('div');
  if (!provider) head.textContent = `${preset.hint} Choose a notes model under AI model to see recommendations.`;
  else if (!list.length) head.textContent = `${preset.hint} Add your key above to see recommended models.`;
  else if (!recs.length) head.textContent = `${preset.hint} No obvious match in your ${providerName(provider)} models; any model will work.`;
  else head.textContent = `${preset.hint} Recommended from your ${providerName(provider)} models:`;
  box.append(head);
  if (!recs.length) return;
  const chips = document.createElement('div');
  chips.className = 'chips';
  const current = $(provider + 'Model').value;
  for (const m of recs) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = m.id;
    b.title = m.label;
    b.classList.toggle('on', m.id === current);
    b.addEventListener('click', () => {
      chatPicker.choose(m.id);
      renderRecs();
      renderQuality();
    });
    chips.append(b);
  }
  box.append(chips);
}

$('speed').addEventListener('change', showSpeed);

// ---------- how good the notes will be with the chosen model ----------

function renderQuality() {
  const box = $('modelQuality');
  const provider = $('provider').value;
  const id = provider ? $(provider + 'Model').value : '';
  const m = chatPicker.list().find((x) => x.id === id);
  const label = (m?.label || '') + (provider === 'compat' ? ' ' + $('compatUrl').value : '');
  const r = rateModel(provider, id, label);
  box.replaceChildren();
  box.classList.toggle('hidden', !id);
  if (!id) return;
  if (!r) {
    box.textContent = `No rating for ${id} yet. Press Test model, then try it on a short video.`;
    return;
  }
  const full = Math.floor(r.quality);
  const stars = '★'.repeat(full) + (r.quality > full ? '⯪' : '') + '☆'.repeat(5 - Math.ceil(r.quality));
  const cost = { free: 'free', low: 'low cost', medium: 'medium cost', high: 'high cost' }[r.cost];
  const line = document.createElement('div');
  line.innerHTML = '<b>Notes quality</b> <span class="stars"></span> · <span class="facts"></span>';
  line.querySelector('.stars').textContent = stars;
  line.querySelector('.facts').textContent = `${r.speed} · ${cost}`;
  const note = document.createElement('div');
  note.className = 'muted';
  note.textContent = `${r.note} A guide by model family and size, not a benchmark.`;
  box.append(line, note);
  const warn = speedWarning(r, $('speed').value);
  if (warn) {
    const w = document.createElement('div');
    w.className = 'warn';
    w.textContent = warn;
    box.append(w);
  }
}
$('speed').addEventListener('change', renderQuality);

// ---------- mode and cloud/local switches ----------

const fire = (id) => $(id).dispatchEvent(new Event('change'));
document.querySelectorAll('input[name="source"]').forEach((r) => r.addEventListener('change', showGroups));
document.querySelectorAll('input[name="notesWhere"]').forEach((r) =>
  r.addEventListener('change', () => {
    fillProviders();
    fire('provider');
    if (fillSttProviders()) fire('sttProvider');
    showGroups();
  }));
$('sttProvider').addEventListener('change', showGroups);

// Custom endpoints need host permission. permissions.request must run inside the click, before any await.
function requestOriginsFor(s) {
  const urls = [];
  if (s.provider === 'compat') urls.push(s.compatUrl);
  if (s.provider === 'litellm' || s.sttProvider === 'litellm') urls.push(s.litellmUrl);
  if (s.provider === 'ollama') urls.push(s.ollamaUrl);
  if (s.sttProvider === 'custom') urls.push(s.sttCustomUrl);
  const origins = [];
  for (const u of urls) {
    try {
      origins.push(new URL(u).origin + '/*');
    } catch {}
  }
  return origins.length ? chrome.permissions.request({ origins }) : Promise.resolve(true);
}

// ---------- model pickers (lists come live from each provider) ----------

function makePicker(pre, cfg) {
  const sel = $(pre + 'Select');
  const custom = $(pre + 'Custom');
  const hint = $(pre + 'Hint');
  const search = document.createElement('input');
  search.placeholder = 'Search models…';
  search.className = 'hidden';
  sel.parentElement.before(search);
  let list = [];
  let loadSeq = 0;

  const current = () => cfg.target().value;
  const setTarget = (v) => (cfg.target().value = v);
  const setHint = (text, isError = false) => {
    hint.textContent = text;
    hint.classList.toggle('error', isError);
  };

  function render() {
    const cur = current();
    const q = search.value.trim().toLowerCase();
    const shown = list.filter((m) => !q || m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q));
    sel.replaceChildren();
    if (!list.length) {
      sel.add(new Option('Type a model name below', '__custom'));
    } else {
      if (cur && list.some((m) => m.id === cur) && !shown.some((m) => m.id === cur)) {
        const m = list.find((x) => x.id === cur);
        sel.add(new Option(m.label, m.id));
      }
      for (const m of shown) sel.add(new Option(m.label, m.id));
      sel.add(new Option('Other (type a name)…', '__custom'));
    }
    search.classList.toggle('hidden', list.length < 25);
    const inList = list.some((m) => m.id === cur);
    if (inList) {
      sel.value = cur;
      custom.classList.add('hidden');
    } else if (list.length && !cur && cfg.autoPick) {
      setTarget(list[0].id);
      sel.value = list[0].id;
      custom.classList.add('hidden');
    } else if (list.length && !cur) {
      sel.prepend(new Option('Choose a model…', ''));
      sel.value = '';
      custom.classList.add('hidden');
    } else {
      sel.value = '__custom';
      custom.value = cur;
      custom.classList.remove('hidden');
    }
  }

  async function load() {
    const seq = ++loadSeq;
    if (cfg.skip?.()) {
      list = [];
      setHint('');
      render();
      cfg.onChange?.();
      return;
    }
    setHint('Loading models…');
    try {
      const models = await cfg.fetch();
      if (seq !== loadSeq) return;
      list = models;
      const cur = current();
      if (cfg.replaceMissing?.() && list.length && cur && !list.some((m) => m.id === cur)) {
        setTarget('');
        setHint(`"${cur}" isn't installed. Choose one of the ${list.length} installed models.`);
      } else {
        setHint(list.length ? `${list.length} models available.` : 'The provider returned no models. Type a name instead.');
      }
    } catch (e) {
      if (seq !== loadSeq) return;
      list = [];
      const reach = /Could not reach/.test(e.message) && cfg.customUrl?.() ? ' If this is a new address, click ↻ to let the extension reach it.' : '';
      setHint(e.message + reach, true);
    }
    render();
    cfg.onChange?.();
  }

  sel.addEventListener('change', () => {
    cfg.onChange?.();
    if (sel.value === '__custom') {
      custom.classList.remove('hidden');
      custom.focus();
      setTarget(custom.value.trim());
    } else {
      custom.classList.add('hidden');
      setTarget(sel.value);
    }
  });
  custom.addEventListener('input', () => {
    setTarget(custom.value.trim());
    cfg.onChange?.();
  });
  search.addEventListener('input', render);
  $(pre + 'Refresh').addEventListener('click', () => {
    const asked = requestOriginsFor(read()); // must start inside the click
    asked.catch(() => false).then(load);
  });

  let timer;
  const loadSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(load, 700);
  };
  const choose = (id) => {
    setTarget(id);
    search.value = '';
    render();
  };
  return { load, loadSoon, choose, list: () => list, resetSearch: () => (search.value = '') };
}

const chatPicker = makePicker('model', {
  target: () => $($('provider').value + 'Model') || { value: '' },
  fetch: () => listModels($('provider').value, read(), 'chat'),
  replaceMissing: () => $('provider').value === 'ollama',
  skip: () => !$('provider').value,
  customUrl: () => ['compat', 'ollama', 'litellm'].includes($('provider').value),
  onChange: () => setTimeout(() => {
    renderRecs();
    renderQuality();
  }),
});
const sttPicker = makePicker('stt', {
  autoPick: true, // speech-to-text has a sensible default per service
  target: () => $('sttModel'),
  fetch: () => listModels($('sttProvider').value, read(), 'stt'),
  customUrl: () => ['custom', 'litellm'].includes($('sttProvider').value),
});

$('provider').addEventListener('change', () => {
  chatPicker.resetSearch();
  chatPicker.load();
});
$('sttProvider').addEventListener('change', () => {
  $('sttModel').value = '';
  sttPicker.load();
});
for (const id of ['anthropicKey', 'openaiKey', 'geminiKey', 'openrouterKey', 'litellmUrl', 'litellmKey', 'compatUrl', 'compatKey', 'ollamaUrl']) {
  $(id).addEventListener('input', () => chatPicker.loadSoon());
}
for (const id of ['openaiKey', 'openaiKey2', 'groqKey', 'deepgramKey', 'assemblyaiKey', 'litellmUrl', 'litellmKey', 'litellmUrl2', 'litellmKey2', 'sttCustomUrl', 'sttCustomKey']) {
  $(id).addEventListener('input', () => sttPicker.loadSoon());
}

$('save').addEventListener('click', async () => {
  const s = read();
  const granted = await requestOriginsFor(s).catch(() => false);
  await saveSettings(s);
  $('saved').textContent = granted ? 'Saved.' : 'Saved, but Chrome did not grant access to your custom URL, so calls to it will fail.';
  setTimeout(() => ($('saved').textContent = ''), 4000);
});

$('testLlm').addEventListener('click', async () => {
  const s = read();
  const granted = await requestOriginsFor(s).catch(() => false);
  await saveSettings(s);
  $('testLlmResult').textContent = granted ? 'Testing…' : 'No permission for that URL.';
  if (!granted) return;
  try {
    const reply = await complete({
      system: 'You are a connectivity check. Reply with a short greeting.',
      user: 'Say hello in five words or fewer.',
      settings: { ...(await loadSettings()) },
      effort: 'low',
    });
    $('testLlmResult').textContent = '✓ ' + reply.slice(0, 80);
  } catch (e) {
    $('testLlmResult').textContent = '✗ ' + e.message;
  }
});

loadSettings().then((s) => {
  write(s);
  chatPicker.load();
  sttPicker.load();
});
