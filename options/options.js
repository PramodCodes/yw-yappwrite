import { DEFAULTS, PROVIDERS, STT_PROVIDERS, loadSettings, saveSettings } from '../lib/settings.js';
import { complete, listModels } from '../lib/llm.js';

const $ = (id) => document.getElementById(id);
const FIELDS = Object.keys(DEFAULTS).filter((k) => !['source'].includes(k));

for (const [value, { label }] of Object.entries(PROVIDERS)) $('provider').add(new Option(label, value));
for (const [value, { label }] of Object.entries(STT_PROVIDERS)) $('sttProvider').add(new Option(label, value));

function showGroups() {
  const p = $('provider').value;
  document.querySelectorAll('[data-provider]').forEach((g) => g.classList.toggle('show', g.dataset.provider === p));
  const s = $('sttProvider').value;
  document.querySelectorAll('[data-stt]').forEach((g) => g.classList.toggle('show', g.dataset.stt === s));
  const streaming = !!STT_PROVIDERS[s].streaming;
  document.querySelectorAll('[data-stt-streaming]').forEach((g) => g.classList.toggle('show', streaming));
  document.querySelectorAll('[data-stt-clips]').forEach((g) => g.classList.toggle('hidden', streaming));
  $('sttModel').placeholder = STT_PROVIDERS[s].defaultModel;
}

function read() {
  const out = {};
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
  for (const p of Object.keys(PROVIDERS)) if (!out[p + 'Model'] && PROVIDERS[p].defaultModel) out[p + 'Model'] = PROVIDERS[p].defaultModel;
  if (!out.sttModel) out.sttModel = STT_PROVIDERS[out.sttProvider]?.defaultModel || '';
  return out;
}

function write(s) {
  for (const k of FIELDS) {
    const node = $(k);
    if (!node) continue;
    if (node.type === 'checkbox') node.checked = !!s[k];
    else node.value = s[k] ?? '';
  }
  $('openaiKey2').value = s.openaiKey || '';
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
    } else if (list.length && !cur) {
      setTarget(list[0].id);
      sel.value = list[0].id;
      custom.classList.add('hidden');
    } else {
      sel.value = '__custom';
      custom.value = cur;
      custom.classList.remove('hidden');
    }
  }

  async function load() {
    const seq = ++loadSeq;
    setHint('Loading models…');
    try {
      const models = await cfg.fetch();
      if (seq !== loadSeq) return;
      list = models;
      const cur = current();
      if (cfg.replaceMissing?.() && list.length && cur && !list.some((m) => m.id === cur)) {
        setTarget(list[0].id);
        setHint(`"${cur}" isn't installed, so ${list[0].id} was selected. ${list.length} models available.`);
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
  }

  sel.addEventListener('change', () => {
    if (sel.value === '__custom') {
      custom.classList.remove('hidden');
      custom.focus();
      setTarget(custom.value.trim());
    } else {
      custom.classList.add('hidden');
      setTarget(sel.value);
    }
  });
  custom.addEventListener('input', () => setTarget(custom.value.trim()));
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
  return { load, loadSoon, resetSearch: () => (search.value = '') };
}

const chatPicker = makePicker('model', {
  target: () => $($('provider').value + 'Model'),
  fetch: () => listModels($('provider').value, read(), 'chat'),
  replaceMissing: () => $('provider').value === 'ollama',
  customUrl: () => ['compat', 'ollama', 'litellm'].includes($('provider').value),
});
const sttPicker = makePicker('stt', {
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
