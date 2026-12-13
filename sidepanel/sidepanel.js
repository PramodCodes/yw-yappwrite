import { loadSettings, modelLabel, sttConfig } from '../lib/settings.js';
import { complete } from '../lib/llm.js';
import { appendPrompt, rewritePrompt, refinePrompt, isNothing } from '../lib/prompts.js';
import { AudioTranscriber } from '../lib/audio.js';
import { renderMarkdown } from '../lib/markdown.js';

const $ = (id) => document.getElementById(id);
const el = {
  dot: $('dot'), source: $('source'), startBtn: $('startBtn'), updateNowBtn: $('updateNowBtn'),
  infobar: $('infobar'), pillState: $('pillState'), pillSource: $('pillSource'), pillModel: $('pillModel'), pillStyle: $('pillStyle'),
  hearing: $('hearing'), lastUpdate: $('lastUpdate'),
  banner: $('banner'), context: $('context'), contextBox: $('contextBox'), notes: $('notes'), preview: $('preview'),
  editTab: $('editTab'), previewTab: $('previewTab'), working: $('working'), undoBtn: $('undoBtn'), copyBtn: $('copyBtn'),
  downloadBtn: $('downloadBtn'), clearBtn: $('clearBtn'), refineForm: $('refineForm'), refineInput: $('refineInput'),
  refineBtn: $('refineBtn'), transcript: $('transcript'), transcriptCount: $('transcriptCount'), status: $('status'),
  settingsBtn: $('settingsBtn'),
};

const STABLE_MS = 1500; // a caption that hasn't changed for this long is treated as settled
const LONG_PARTIAL = 120; // send part of a long, still-running caption once it gets this long

let settings;
let sessionKey = null;
let entries = []; // { id, speaker, text, ts, updatedAt, final, sent }
const byId = new Map();
let undoStack = [];
let capture = null; // { kind: 'captions' | 'audio', tabId, transcriber? }
let busy = false;
let lastUpdateAt = 0;

// ---------- session persistence ----------

function meetingKey(url) {
  try {
    const u = new URL(url);
    if (u.hostname === 'meet.google.com') {
      const code = u.pathname.split('/').filter(Boolean)[0];
      if (code && /^[a-z]{3,4}-[a-z]{3,4}-[a-z]{3,4}$/i.test(code)) return 'meet:' + code;
    }
    return 'site:' + u.hostname;
  } catch {
    return 'default';
  }
}

let saveTimer;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSession, 700);
}
async function saveSession() {
  if (!sessionKey) return;
  await chrome.storage.local.set({
    ['session:' + sessionKey]: {
      notes: el.notes.value,
      context: el.context.value,
      entries: entries.slice(-3000),
      updatedAt: Date.now(),
    },
  });
}

async function loadSession(key) {
  if (key === sessionKey) return;
  if (sessionKey) await saveSession();
  sessionKey = key;
  const data = (await chrome.storage.local.get('session:' + key))['session:' + key] || {};
  el.notes.value = data.notes || '';
  el.context.value = data.context || '';
  if (data.context) el.contextBox.open = true;
  entries = data.entries || [];
  byId.clear();
  entries.forEach((e) => byId.set(e.id, e));
  undoStack = [];
  refreshUndo();
  renderTranscript();
  refreshPreview();
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function syncToActiveTab() {
  if (capture) return; // keep notes tied to the tab being captured
  const tab = await activeTab();
  const key = tab?.url ? meetingKey(tab.url) : null;
  // Switch notes only when moving to a meeting; other tabs keep showing the current notes.
  if (key?.startsWith('meet:')) await loadSession(key);
  else if (!sessionKey) await loadSession('default');
}

// ---------- UI helpers ----------

function setStatus(text) {
  el.status.textContent = text || '';
}

function banner(html, kind = 'warn') {
  if (!html) {
    el.banner.classList.add('hidden');
    return;
  }
  el.banner.innerHTML = html;
  el.banner.classList.toggle('error', kind === 'error');
  el.banner.classList.remove('hidden');
}

function showError(e) {
  console.error(e);
  const div = document.createElement('div');
  div.textContent = e?.message || String(e);
  banner(div.innerHTML + ' <button data-act="settings">Settings</button>', 'error');
}

el.banner.addEventListener('click', (ev) => {
  const act = ev.target?.dataset?.act;
  if (act === 'settings') chrome.runtime.openOptionsPage();
  if (act === 'mic') chrome.tabs.create({ url: chrome.runtime.getURL('permission/mic.html') });
  if (act === 'dismiss') banner('');
});

function setWorking(on, label = '✎ writing…') {
  el.working.textContent = label;
  el.working.classList.toggle('hidden', !on);
  renderInfo();
}

function refreshUndo() {
  el.undoBtn.disabled = undoStack.length === 0;
}

function pushUndo() {
  undoStack.push(el.notes.value);
  if (undoStack.length > 30) undoStack.shift();
  refreshUndo();
}

function refreshPreview() {
  if (!el.preview.classList.contains('hidden')) el.preview.innerHTML = renderMarkdown(el.notes.value);
}

function flashNotes() {
  el.notes.classList.add('flash');
  setTimeout(() => el.notes.classList.remove('flash'), 700);
}

function renderCaptureState() {
  const on = !!capture;
  el.startBtn.textContent = on ? 'Stop' : 'Start';
  el.startBtn.classList.toggle('stop', on);
  el.dot.classList.toggle('live', on);
  el.source.disabled = on;
  if (!on) el.hearing.classList.add('hidden');
  renderInfo();
}

// Always-visible summary of what is running: state, source, provider + model, update style.
function renderInfo() {
  if (!settings) return;
  const on = !!capture;
  el.pillState.textContent = busy ? (on ? 'Listening · writing' : 'Writing') : on ? 'Listening' : 'Idle';
  el.pillState.classList.toggle('live', on && !busy);
  el.pillState.classList.toggle('busy', busy);
  const kind = capture?.kind || el.source.value;
  el.pillSource.textContent = kind === 'audio' ? `Tab audio${settings.includeMic ? ' + mic' : ''} · ${sttConfig(settings).model}` : 'Meet captions';
  el.pillModel.textContent = modelLabel(settings);
  el.pillStyle.textContent = `${settings.updateStyle === 'rewrite' ? 'Rewrite' : 'Append'} · every ${settings.updateSeconds}s`;
}

let renderTimer;
function renderTranscript() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    const atBottom = el.transcript.scrollHeight - el.transcript.scrollTop - el.transcript.clientHeight < 30;
    const frag = document.createDocumentFragment();
    for (const e of entries.slice(-200)) {
      if (!e.text) continue;
      const p = document.createElement('p');
      if (!e.final && Date.now() - e.updatedAt < STABLE_MS) p.className = 'partial';
      const b = document.createElement('b');
      b.textContent = e.speaker + ': ';
      p.append(b, document.createTextNode(e.text));
      frag.append(p);
    }
    el.transcript.replaceChildren(frag);
    el.transcriptCount.textContent = entries.length ? `(${entries.length} lines)` : '';
    if (atBottom) el.transcript.scrollTop = el.transcript.scrollHeight;
  }, 200);
}

// ---------- transcript intake ----------

function upsertEntry({ id, speaker, text, final }) {
  let e = byId.get(id);
  if (!e) {
    if (!text) return;
    e = { id, speaker, text: '', ts: Date.now(), updatedAt: Date.now(), final: false, sent: 0 };
    byId.set(id, e);
    entries.push(e);
  }
  if (text) e.text = text;
  if (speaker) e.speaker = speaker;
  e.updatedAt = Date.now();
  if (final) e.final = true;
  if (e.sent > e.text.length) e.sent = e.text.length; // caption was corrected and got shorter
  if (capture && e.text) {
    el.hearing.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = `🎙 ${e.speaker}: ${e.text.slice(-160)}`;
    el.hearing.append(span);
    el.hearing.classList.remove('hidden');
  }
  renderTranscript();
  scheduleSave();
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!capture || capture.kind !== 'captions' || sender.tab?.id !== capture.tabId) return;
  if (msg.type === 'mvn-caption') upsertEntry(msg);
  if (msg.type === 'mvn-caption-status') {
    if (msg.status === 'no-captions') {
      banner('Waiting for captions. Turn on captions in Meet (the <b>CC</b> button, or press <b>c</b>).');
      setStatus('Waiting for Meet captions…');
    } else {
      banner('');
      setStatus('Listening to Meet captions.');
    }
  }
});

/** Collects transcript text not yet turned into notes. Marks are committed only after a successful AI call. */
function collectNew(force = false) {
  const now = Date.now();
  const lines = [];
  const marks = [];
  for (const e of entries) {
    const pending = e.text.slice(e.sent);
    if (!pending.trim()) continue;
    const settled = force || e.final || now - e.updatedAt > STABLE_MS;
    let take = pending;
    if (!settled) {
      if (pending.length < LONG_PARTIAL) continue;
      let cut = Math.max(pending.lastIndexOf('. '), pending.lastIndexOf('? '), pending.lastIndexOf('! '));
      // No sentence end yet in a long run-on caption: cut at the last word boundary instead.
      if (cut < 40 && pending.length > 220) cut = pending.lastIndexOf(' ') - 1;
      if (cut < 40) continue;
      take = pending.slice(0, cut + 1);
    }
    lines.push(`${e.speaker}: ${take.trim()}`);
    marks.push([e, e.sent + take.length]);
  }
  const text = lines.join('\n');
  return { text, marks, chars: text.length };
}

function fullTranscript() {
  return entries.filter((e) => e.text).map((e) => `${e.speaker}: ${e.text}`).join('\n');
}

// ---------- AI updates ----------

async function runUpdate({ force = false } = {}) {
  if (busy) return;
  const batch = collectNew(force);
  if (!batch.chars) {
    if (force) setStatus('Nothing new to add yet.');
    return;
  }
  busy = true;
  lastUpdateAt = Date.now();
  const t0 = performance.now();
  setWorking(true);
  const before = el.notes.value;
  const args = {
    notes: before,
    context: el.context.value,
    standing: settings.standingInstructions,
    newTranscript: batch.text,
  };
  try {
    if (settings.updateStyle === 'rewrite') {
      const reply = await complete({
        ...rewritePrompt(args), settings, effort: 'low',
        onDelta: (t) => setWorking(true, `✎ rewriting… ${t.length} chars`),
      });
      if (el.notes.value !== before) {
        setStatus('You were editing, so this update was skipped. It will retry shortly.');
        lastUpdateAt = 0;
        return;
      }
      if (reply.trim()) {
        pushUndo();
        el.notes.value = reply.trim() + '\n';
        flashNotes();
      }
    } else {
      // Stream new lines straight into the bottom of the notes as the model writes them.
      const live = liveAppender();
      const reply = await complete({ ...appendPrompt(args), settings, effort: 'low', onDelta: live.update });
      live.finish(isNothing(reply) ? '' : reply.trim());
    }
    batch.marks.forEach(([e, len]) => (e.sent = len));
    banner('');
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    el.lastUpdate.textContent = `Last update ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })} · took ${secs}s`;
    setStatus('');
    refreshPreview();
    scheduleSave();
  } catch (e) {
    showError(e);
  } finally {
    busy = false;
    setWorking(false);
  }
}

// Writes streamed text at the end of the notes. If the user types in the notes mid-stream,
// live writing pauses and the rest is added when the reply is complete.
function liveAppender() {
  const ta = el.notes;
  const base = ta.value.replace(/\s+$/, '');
  const sep = base ? '\n' : '';
  let lastWritten = ta.value;
  let shown = '';
  let live = true;

  const write = (value) => {
    const { selectionStart, selectionEnd } = ta;
    const hadFocus = document.activeElement === ta;
    const nearBottom = ta.scrollHeight - ta.scrollTop - ta.clientHeight < 60;
    ta.value = value;
    lastWritten = value;
    if (hadFocus) ta.setSelectionRange(Math.min(selectionStart, value.length), Math.min(selectionEnd, value.length));
    if (nearBottom || !hadFocus) ta.scrollTop = ta.scrollHeight;
  };

  return {
    update(visible) {
      if (!live) return;
      if (ta.value !== lastWritten) {
        live = false; // the user is typing; don't fight them
        return;
      }
      const text = visible.trimStart();
      if (!text || 'NOTHING'.startsWith(text.trim().toUpperCase())) return;
      shown = text;
      write(base + sep + text);
    },
    finish(reply) {
      if (!reply && !shown) return;
      if (live && ta.value === lastWritten) {
        write(reply ? base + sep + reply + '\n' : before());
      } else {
        const rest = reply.startsWith(shown.trim()) ? reply.slice(shown.trim().length) : reply;
        if (rest.trim()) appendToNotes(rest.trim());
      }
      if (reply) flashNotes();
    },
  };

  function before() {
    return base ? base + '\n' : '';
  }
}

// Appends at the end without disturbing the user's cursor or selection.
function appendToNotes(text) {
  const ta = el.notes;
  const { selectionStart, selectionEnd } = ta;
  const hadFocus = document.activeElement === ta;
  const nearBottom = ta.scrollHeight - ta.scrollTop - ta.clientHeight < 60;
  const base = ta.value.replace(/\s+$/, '');
  ta.value = (base ? base + '\n' : '') + text + '\n';
  if (hadFocus) ta.setSelectionRange(selectionStart, selectionEnd);
  if (nearBottom || !hadFocus) ta.scrollTop = ta.scrollHeight;
  flashNotes();
}

setInterval(() => {
  if (!capture || busy || !settings) return;
  const due = Date.now() - lastUpdateAt >= Math.max(2, settings.updateSeconds) * 1000;
  if (!due) return;
  if (collectNew().chars >= Math.max(1, settings.minNewChars)) runUpdate();
}, 1000);

async function refine(instruction) {
  instruction = instruction.trim();
  if (!instruction || busy) return;
  busy = true;
  setWorking(true, '✎ refining…');
  el.notes.readOnly = true;
  el.refineBtn.disabled = true;
  try {
    const reply = await complete({
      ...refinePrompt({
        notes: el.notes.value,
        context: el.context.value,
        standing: settings.standingInstructions,
        transcript: fullTranscript(),
        instruction,
      }),
      settings,
      effort: 'medium',
      onDelta: (t) => setWorking(true, `✎ refining… ${t.length} chars`),
    });
    if (!reply.trim()) throw new Error('The model returned an empty reply.');
    pushUndo();
    el.notes.value = reply.trim() + '\n';
    el.refineInput.value = '';
    flashNotes();
    refreshPreview();
    scheduleSave();
    banner('');
    setStatus('Notes refined. Use ↶ to undo.');
  } catch (e) {
    showError(e);
  } finally {
    busy = false;
    el.notes.readOnly = false;
    el.refineBtn.disabled = false;
    setWorking(false);
  }
}

// ---------- capture ----------

async function sendToTab(tabId, msg) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    // Meet was open before the extension was installed or reloaded: inject the reader now.
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content/meet-captions.js'] });
    return await chrome.tabs.sendMessage(tabId, msg);
  }
}

async function start() {
  banner('');
  const tab = await activeTab();
  if (!tab) return showError(new Error('No active tab.'));
  const kind = el.source.value;
  await loadSession(tab.url ? meetingKey(tab.url) : sessionKey || 'default');

  if (kind === 'captions') {
    if (!tab.url || !tab.url.startsWith('https://meet.google.com/')) {
      return banner('Open your Google Meet tab first (or switch the source to <b>Tab audio + mic</b> for other sites).');
    }
    capture = { kind, tabId: tab.id }; // set first so the reader's first status message is accepted
    setStatus('Starting… turning on Meet captions.');
    try {
      await sendToTab(tab.id, { type: 'mvn-start' });
    } catch (e) {
      capture = null;
      return showError(new Error(`Could not connect to the Meet tab: ${e.message}. Reload the Meet tab and try again.`));
    }
  } else {
    const transcriber = new AudioTranscriber({
      tabId: tab.id,
      stt: sttConfig(settings),
      includeMic: settings.includeMic,
      chunkSeconds: settings.chunkSeconds,
      onText: (text) => upsertEntry({ id: 'a' + Date.now().toString(36), speaker: 'Audio', text, final: true }),
      onStatus: (s) => {
        if (s === 'mic-denied') {
          banner('Capturing the tab only: your own voice is not included because the microphone is blocked. <button data-act="mic">Allow microphone</button>');
        }
        if (s === 'listening') setStatus('Listening to tab audio' + (settings.includeMic ? ' and your mic.' : '.'));
      },
      onError: showError,
    });
    try {
      await transcriber.start();
    } catch (e) {
      await transcriber.stop();
      return showError(e);
    }
    capture = { kind, tabId: tab.id, transcriber };
  }
  lastUpdateAt = 0; // write the first notes as soon as someone speaks
  renderCaptureState();
}

async function stop() {
  const c = capture;
  capture = null;
  renderCaptureState();
  if (!c) return;
  if (c.kind === 'captions') await sendToTab(c.tabId, { type: 'mvn-stop' }).catch(() => {});
  if (c.kind === 'audio') await c.transcriber.stop();
  setStatus('Stopped. Writing the last notes…');
  await new Promise((r) => setTimeout(r, 300));
  await runUpdate({ force: true });
  await saveSession();
}

// ---------- events ----------

el.startBtn.addEventListener('click', () => (capture ? stop() : start()));
el.updateNowBtn.addEventListener('click', () => runUpdate({ force: true }));
el.settingsBtn.addEventListener('click', () => chrome.runtime.openOptionsPage());
el.infobar.addEventListener('click', () => chrome.runtime.openOptionsPage());
el.notes.addEventListener('input', () => scheduleSave());
el.context.addEventListener('input', () => scheduleSave());

el.editTab.addEventListener('click', () => {
  el.editTab.classList.add('active');
  el.previewTab.classList.remove('active');
  el.preview.classList.add('hidden');
  el.notes.classList.remove('hidden');
});
el.previewTab.addEventListener('click', () => {
  el.previewTab.classList.add('active');
  el.editTab.classList.remove('active');
  el.notes.classList.add('hidden');
  el.preview.classList.remove('hidden');
  refreshPreview();
});

el.undoBtn.addEventListener('click', () => {
  if (!undoStack.length) return;
  el.notes.value = undoStack.pop();
  refreshUndo();
  refreshPreview();
  scheduleSave();
});

el.copyBtn.addEventListener('click', async () => {
  await navigator.clipboard.writeText(el.notes.value);
  setStatus('Notes copied.');
});

el.downloadBtn.addEventListener('click', () => {
  const name = (sessionKey || 'notes').replace(/[^a-z0-9-]+/gi, '-');
  const date = new Date().toISOString().slice(0, 10);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([el.notes.value], { type: 'text/markdown' }));
  a.download = `${date}-${name}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

let clearArmed = 0;
el.clearBtn.addEventListener('click', () => {
  if (Date.now() - clearArmed > 3000) {
    clearArmed = Date.now();
    setStatus('Click ⟲ again within 3 seconds to clear the notes and transcript.');
    return;
  }
  clearArmed = 0;
  pushUndo();
  el.notes.value = '';
  entries = [];
  byId.clear();
  renderTranscript();
  refreshPreview();
  scheduleSave();
  setStatus('Cleared. ↶ brings the notes back.');
});

el.refineForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  refine(el.refineInput.value);
});
document.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => refine(b.dataset.prompt)));

el.source.addEventListener('change', () => renderInfo() || chrome.storage.local.get('settings').then(({ settings: s }) =>
  chrome.storage.local.set({ settings: { ...(s || {}), source: el.source.value } })
));

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  settings = await loadSettings();
  if (!capture) el.source.value = settings.source;
  renderInfo();
});

chrome.tabs.onActivated.addListener(() => syncToActiveTab());
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.url && !capture) syncToActiveTab();
  if (capture && tabId === capture.tabId && info.status === 'loading' && capture.kind === 'captions') {
    // The meeting page reloaded or navigated away.
    stop();
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (capture && tabId === capture.tabId) stop();
});
window.addEventListener('pagehide', () => saveSession());

// ---------- init ----------

(async () => {
  settings = await loadSettings();
  el.source.value = settings.source;
  renderInfo();
  await syncToActiveTab();
  const key = settings[settings.provider + 'Key'];
  if (settings.provider !== 'ollama' && settings.provider !== 'compat' && !key) {
    banner('Pick your AI model and add an API key (or use local Ollama) to start. <button data-act="settings">Open settings</button>');
  }
})();
