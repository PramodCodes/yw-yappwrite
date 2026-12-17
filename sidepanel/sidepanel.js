import { loadSettings, modelLabel, sttConfig } from '../lib/settings.js';
import { complete } from '../lib/llm.js';
import { appendPrompt, rewritePrompt, refinePrompt, isNothing } from '../lib/prompts.js';
import { AudioTranscriber } from '../lib/audio.js';
import { StreamingTranscriber } from '../lib/stream-stt.js';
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
  settingsBtn: $('settingsBtn'), popoutBtn: $('popoutBtn'), target: $('target'),
};

// The same page runs in Chrome's side panel and, popped out, in its own window or tab
// (sidepanel.html?popout=1&tab=<id>). Popped out, it stays tied to the tab it was opened for.
const params = new URLSearchParams(location.search);
const POPOUT = params.has('popout');
let boundTabId = Number(params.get('tab')) || null;
// A side panel opened while the pop-out window exists only points to it, and saves nothing.
let passive = false;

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
  if (!sessionKey || passive) return;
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
  if (!POPOUT) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
  }
  if (boundTabId) {
    try {
      return await chrome.tabs.get(boundTabId);
    } catch {
      boundTabId = null; // that tab was closed
    }
  }
  // No tab yet: use the tab in front in the last browser window you used.
  const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
  if (!win) return null;
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  return tab || null;
}

function showTarget(tab) {
  if (!POPOUT) return;
  const title = tab ? tab.title || tab.url || 'the tab you popped out from' : 'no tab yet';
  el.target.textContent = tab ? `↳ ${title}` : '↳ Start uses the tab in front';
  el.target.title = tab ? `Notes follow this tab: ${tab.url || title}` : '';
  document.title = `Notes · ${tab ? title : 'Meet Voice Notes'}`;
}

// ---------- pop-out window ----------

const POPOUT_PATH = chrome.runtime.getURL('sidepanel/sidepanel.html');

async function findPopout() {
  if (!chrome.runtime.getContexts) return null;
  const ctx = await chrome.runtime.getContexts({ contextTypes: ['TAB'] }).catch(() => []);
  return ctx.find((c) => c.documentUrl?.startsWith(POPOUT_PATH + '?') && c.documentUrl.includes('popout=1')) || null;
}

async function focusPopout(ctx) {
  if (ctx.windowId >= 0) await chrome.windows.update(ctx.windowId, { focused: true, state: 'normal' }).catch(() => {});
  if (ctx.tabId >= 0) await chrome.tabs.update(ctx.tabId, { active: true }).catch(() => {});
}

function closePanel() {
  if (POPOUT) return;
  // chrome.sidePanel.close exists from Chrome 141; window.close() works in older versions.
  chrome.windows.getCurrent().then((w) => chrome.sidePanel.close?.({ windowId: w.id })).catch(() => {});
  setTimeout(() => window.close(), 50);
}

/** Moves the notes (and a running capture) into their own window, or a tab with Shift. */
async function popOut(asTab) {
  const existing = await findPopout();
  if (existing) {
    await focusPopout(existing);
    return closePanel();
  }
  const tab = capture ? await chrome.tabs.get(capture.tabId).catch(() => null) : await activeTab();
  const running = capture?.kind;
  if (capture) await handOff();
  await saveSession();
  passive = true; // the new window owns the notes from here

  const q = new URLSearchParams({ popout: '1' });
  if (tab?.id) q.set('tab', tab.id);
  if (running) q.set('autostart', running);
  if (asTab) q.set('as', 'tab');
  const url = POPOUT_PATH + '?' + q;
  if (asTab) {
    await chrome.tabs.create({ url, windowId: tab?.windowId, index: tab ? tab.index + 1 : undefined });
  } else {
    const { popoutBounds: b } = await chrome.storage.local.get('popoutBounds');
    await chrome.windows.create({
      url, type: 'popup', focused: true,
      width: b?.width || 440, height: b?.height || 780,
      ...(b ? { left: b.left, top: b.top } : {}),
    });
  }
  closePanel();
}

async function checkPopout() {
  if (POPOUT) return;
  const ctx = await findPopout();
  if (ctx && !passive) {
    await saveSession();
    passive = true;
    if (capture) await handOff();
    banner('Your notes are open in their own window. <button data-act="popout">Show it</button>', 'warn');
    el.startBtn.disabled = true;
  } else if (!ctx && passive) {
    // The window was closed: this panel takes the notes back.
    passive = false;
    el.startBtn.disabled = false;
    banner('');
    sessionKey = null;
    await syncToActiveTab();
  }
}

// Remember where the pop-out window sits and how big it is, for next time.
if (POPOUT && params.get('as') !== 'tab') {
  let boundsTimer;
  const saveBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => chrome.storage.local.set({
      popoutBounds: { left: window.screenX, top: window.screenY, width: window.outerWidth, height: window.outerHeight },
    }), 400);
  };
  window.addEventListener('resize', saveBounds);
  setInterval(() => {
    // There is no move event; check the position now and then.
    if (window.screenX !== saveBounds.x || window.screenY !== saveBounds.y) {
      if (saveBounds.x !== undefined) saveBounds();
      saveBounds.x = window.screenX;
      saveBounds.y = window.screenY;
    }
  }, 2000);
}

async function syncToActiveTab() {
  if (capture) return; // keep notes tied to the tab being captured
  const tab = await activeTab();
  showTarget(POPOUT && boundTabId ? tab : null);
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
  if (act === 'popout') findPopout().then((c) => c && focusPopout(c).then(closePanel));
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
  await checkPopout();
  if (passive) return;
  banner('');
  const tab = await activeTab();
  if (!tab) return showError(new Error('No active tab.'));
  if (POPOUT) {
    boundTabId = tab.id;
    showTarget(tab);
    params.set('tab', tab.id);
    history.replaceState(null, '', location.pathname + '?' + params);
  }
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
    const stt = sttConfig(settings);
    const Transcriber = stt.streaming ? StreamingTranscriber : AudioTranscriber;
    const transcriber = new Transcriber({
      tabId: tab.id,
      stt,
      includeMic: settings.includeMic,
      chunkSeconds: settings.chunkSeconds,
      onText: (text) => upsertEntry({ id: 'a' + Date.now().toString(36), speaker: 'Audio', text, final: true }),
      onEntry: upsertEntry, // streaming: live partial words, then the settled turn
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

/** Stops listening without writing final notes, so another window can carry on from here. */
async function handOff() {
  const c = capture;
  capture = null;
  renderCaptureState();
  if (c?.kind === 'captions') await sendToTab(c.tabId, { type: 'mvn-stop' }).catch(() => {});
  if (c?.kind === 'audio') await c.transcriber.stop();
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
el.popoutBtn.addEventListener('click', (ev) => popOut(ev.shiftKey));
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

chrome.tabs.onActivated.addListener(() => {
  if (!POPOUT) syncToActiveTab();
});
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (POPOUT && tabId === boundTabId && (info.title || info.url)) chrome.tabs.get(tabId).then(showTarget).catch(() => {});
  if (info.url && !capture && (!POPOUT || tabId === boundTabId)) syncToActiveTab();
  if (capture && tabId === capture.tabId && info.status === 'loading' && capture.kind === 'captions') {
    // The meeting page reloaded or navigated away.
    stop();
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (capture && tabId === capture.tabId) stop();
  if (POPOUT && tabId === boundTabId) {
    boundTabId = null;
    showTarget(null);
  }
  if (!POPOUT) setTimeout(checkPopout, 300); // the pop-out window may have been closed
});
chrome.windows.onRemoved.addListener(() => {
  if (!POPOUT) setTimeout(checkPopout, 300);
});
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'mvn-popout-opened' && !POPOUT) checkPopout();
});
window.addEventListener('pagehide', () => saveSession());

// ---------- init ----------

(async () => {
  settings = await loadSettings();
  el.source.value = settings.source;
  if (POPOUT) {
    document.body.classList.add('popout');
    el.popoutBtn.classList.add('hidden');
    el.target.classList.remove('hidden');
    chrome.runtime.sendMessage({ type: 'mvn-popout-opened' }).catch(() => {});
  }
  renderInfo();
  await checkPopout();
  await syncToActiveTab();
  const auto = params.get('autostart');
  if (POPOUT && auto) {
    // Carry on listening where the side panel left off.
    el.source.value = auto;
    params.delete('autostart'); // a reload should not start listening again by itself
    history.replaceState(null, '', location.pathname + '?' + params);
    await start();
  }
  const key = settings[settings.provider + 'Key'];
  if (!passive && settings.provider !== 'ollama' && settings.provider !== 'compat' && settings.provider !== 'litellm' && !key) {
    banner('Pick your AI model and add an API key (or use local Ollama) to start. <button data-act="settings">Open settings</button>');
  }
})();
