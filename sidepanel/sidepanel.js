import { loadSettings, modelLabel, modelReady, sttConfig, currentModel } from '../lib/settings.js';
import * as dlog from '../lib/log.js';
import { appendPrompt, refinePrompt, FINAL_REWRITE } from '../lib/prompts.js';
import { completeJSON, testing } from '../lib/structured.js';
import { partialItems, itemsToMarkdown } from '../lib/notes-schema.js';
import { withMetrics, metricsMarkdown, metricsLines } from '../lib/metrics.js';
import { score, whyFailed, TASK_TITLES } from '../bench/score.js';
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
const UPDATE_TIMEOUT_MS = 60000; // a live update that takes longer is abandoned and retried
const UPDATE_ATTEMPTS = 3; // tries per live update before an error is shown
const RETRY_WAIT_MS = [2000, 5000]; // pause before the 2nd and 3rd try

/** Timeouts, rate limits, server errors and network failures are worth retrying; bad keys or models are not. */
function isRetryable(e) {
  if (e?.name === 'SchemaError') return false; // already retried once with the validation error
  if (e?.name === 'AbortError') return true;
  if (e?.status) return e.status === 408 || e.status === 429 || e.status >= 500;
  return /Could not reach|network|Failed to fetch|overloaded|timeout/i.test(e?.message || '');
}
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

// Sites whose own captions we can read. Each has a content script with the same messages.
const CAPTION_SITES = {
  meet: { name: 'Meet', script: 'content/meet-captions.js', cc: 'Turn on captions in Meet (the <b>CC</b> button, or press <b>c</b>).' },
  youtube: { name: 'YouTube', script: 'content/youtube-captions.js', cc: 'Turn on captions on the video (the <b>CC</b> button, or press <b>c</b>). Videos without captions need the <b>Tab audio + mic</b> source.' },
};

function captionSite(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && u.hostname === 'meet.google.com') return 'meet';
    if (u.protocol === 'https:' && /^(www|m)\.youtube\.com$/.test(u.hostname) && (u.pathname === '/watch' || u.pathname.startsWith('/live/'))) return 'youtube';
  } catch {}
  return null;
}

function meetingKey(url) {
  try {
    const u = new URL(url);
    if (captionSite(url) === 'youtube') {
      const v = u.searchParams.get('v') || u.pathname.split('/')[2];
      if (v) return 'yt:' + v;
    }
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
  // Switch notes only when moving to a meeting or video; other tabs keep showing the current notes.
  if (key?.startsWith('meet:') || key?.startsWith('yt:')) await loadSession(key);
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
  dlog.error('error', e?.message || String(e), e?.status ? { status: e.status } : undefined);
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
  el.pillSource.textContent = kind === 'audio' ? `Tab audio${settings.includeMic ? ' + mic' : ''} · ${sttConfig(settings).model}` : `${CAPTION_SITES[capture?.site]?.name || 'Meet / YouTube'} captions`;
  el.pillModel.textContent = modelLabel(settings);
  el.pillModel.classList.toggle('missing', !modelReady(settings));
  el.pillStyle.textContent = `${settings.updateStyle === 'rewrite' ? 'Append · rewrite at Stop' : 'Append'} · every ${settings.updateSeconds}s`;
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
    dlog.info('capture', `new line from ${speaker || 'unknown'}`, { id, chars: text.length });
  }
  if (final && !e.final) dlog.info('capture', `line finished: "${text || e.text}"`, { id });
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
    capture.heard = true;
    dlog.info('capture', `caption reader: ${msg.status}`, { site: capture.site });
    if (msg.status === 'no-captions') {
      const site = CAPTION_SITES[capture.site];
      banner('Waiting for captions. ' + site.cc);
      setStatus(`Waiting for ${site.name} captions…`);
    } else {
      banner('');
      setStatus(`Listening to ${CAPTION_SITES[capture.site].name} captions.`);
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

let warnedNoModel = false;
async function runUpdate({ force = false } = {}) {
  if (busy) return;
  if (!modelReady(settings)) {
    // Keep capturing; the words are written up once a model is chosen.
    if (force || !warnedNoModel) {
      warnedNoModel = true;
      dlog.warn('update', 'skipped: no notes model chosen');
      banner('No notes model chosen yet, so the transcript is being kept but no notes are written. <button data-act="settings">Choose a model</button>');
    }
    return;
  }
  const batch = collectNew(force);
  if (!batch.chars) {
    if (force) setStatus('Nothing new to add yet.');
    return;
  }
  busy = true;
  lastUpdateAt = Date.now();
  const t0 = performance.now();
  dlog.info('update', `start${force ? ' (forced)' : ''}`, { chars: batch.chars, lines: batch.marks.length, model: modelLabel(settings) });
  dlog.info('update', `text sent to the model:\n${batch.text}`);
  setWorking(true);
  const before = el.notes.value;
  const args = {
    notes: before,
    context: el.context.value,
    standing: settings.standingInstructions,
    vocabulary: settings.vocabulary,
    newTranscript: batch.text,
  };
  try {
    // Live notes always append, so they never fight the user's typing. 'rewrite' runs once at Stop (finalRewrite).
    // Stream new lines straight into the bottom of the notes as the model writes them.
    // Retry a timed-out or temporarily failing call (rate limit, server error, network) a few times
    // before showing an error. Nothing from the transcript is lost: it is only marked done on success.
    let live;
    let reply;
    const prompt = appendPrompt(args);
    // Show complete items while the JSON reply is still streaming.
    const onDelta = (raw) => live.update(itemsToMarkdown(partialItems(raw)));
    const onRetry = (errors) => {
      live.discard();
      live = liveAppender();
      setWorking(true, '↻ fixing format…');
      setStatus(`The model's reply didn't match the notes format (${errors[0]}). Asking it once more with the error.`);
    };
    for (let attempt = 1; ; attempt++) {
      live = liveAppender();
      dlog.info('model', `call ${attempt}/${UPDATE_ATTEMPTS}`, { model: modelLabel(settings) });
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), UPDATE_TIMEOUT_MS);
      try {
        const value = await withMetrics({ task: 'append', settings }, (hooks) => completeJSON({ ...prompt, settings, effort: 'low', onDelta, onRetry, signal: ac.signal, ...hooks }));
        reply = itemsToMarkdown(value.items);
        dlog.info('model', `answered in ${((performance.now() - t0) / 1000).toFixed(1)} s`, { items: value.items.length });
        break;
      } catch (e) {
        live.discard(); // take back half-written lines, so the retry doesn't repeat them
        const timedOut = e.name === 'AbortError';
        const why = timedOut ? `no answer in ${UPDATE_TIMEOUT_MS / 1000} s` : e.message;
        if (!isRetryable(e) || attempt >= UPDATE_ATTEMPTS) {
          if (!isRetryable(e)) throw e;
          throw new Error(`${modelLabel(settings)} failed ${UPDATE_ATTEMPTS} times (${why}). The transcript is kept and the next update will try again. A faster model or the Economical speed in Settings helps.`);
        }
        const wait = RETRY_WAIT_MS[attempt - 1] ?? 5000;
        dlog.warn('model', `attempt ${attempt} failed, retrying in ${wait / 1000} s`, { reason: why });
        setWorking(true, `↻ retrying ${attempt + 1}/${UPDATE_ATTEMPTS}…`);
        setStatus(`${timedOut ? 'The model took too long' : 'The model call failed'} (${why}). Retrying in ${wait / 1000} s…`);
        await new Promise((r) => setTimeout(r, wait));
        setWorking(true);
      } finally {
        clearTimeout(timer);
      }
    }
    const nothing = !reply.trim();
    dlog.info('notes', nothing ? 'model found nothing worth noting' : `notes written:\n${reply.trim()}`);
    live.finish(nothing ? '' : reply.trim());
    batch.marks.forEach(([e, len]) => (e.sent = len));
    banner('');
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    el.lastUpdate.textContent = `Last update ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })} · took ${secs}s`;
    setStatus(nothing ? `The model found nothing worth noting in the last ${batch.text.split(/\s+/).length} words.` : '');
    refreshPreview();
    scheduleSave();
  } catch (e) {
    setStatus('');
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
    // Removes what was streamed in so far, after a failed call.
    discard() {
      if (!shown) return;
      if (ta.value === lastWritten) write(before());
      else {
        const at = ta.value.lastIndexOf(shown);
        if (at >= 0) ta.value = ta.value.slice(0, at).replace(/\s+$/, '') + '\n' + ta.value.slice(at + shown.length).replace(/^\s+/, '');
      }
      shown = '';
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

let lastWaitLog = 0;
setInterval(() => {
  if (!capture || busy || !settings) return;
  const due = Date.now() - lastUpdateAt >= Math.max(2, settings.updateSeconds) * 1000;
  if (!due) return;
  if (!modelReady(settings)) return void runUpdate(); // warns once, keeps the transcript
  const ready = collectNew().chars;
  if (ready >= Math.max(1, settings.minNewChars)) {
    dlog.info('update', `triggered: ${ready} new characters ready`);
    runUpdate();
  } else if (Date.now() - lastWaitLog > 15000) {
    // Explains why no notes are being written yet.
    lastWaitLog = Date.now();
    const unsent = entries.reduce((n, e) => n + Math.max(0, e.text.length - e.sent), 0);
    dlog.info('update', 'waiting', {
      readyChars: ready, needChars: settings.minNewChars, unsentChars: unsent, lines: entries.length,
      reason: !unsent ? 'nothing new said yet' : ready ? 'below the character threshold' : 'captions still changing (no pause or sentence end yet)',
    });
  }
}, 1000);


/** Which benchmark task a refine is: the Shorter quick button, the rewrite at Stop, or any other refine. */
function refineTask(instruction) {
  if (instruction === FINAL_REWRITE.trim()) return 'rewrite';
  if (instruction === document.querySelector('.chip[data-task="shorter"]')?.dataset.prompt.trim()) return 'shorter';
  return 'refine';
}

async function refine(instruction, { label = 'refining', done = 'Notes refined. Use ↶ to undo.', keepInput = false } = {}) {
  instruction = instruction.trim();
  if (!instruction || busy) return;
  dlog.info('notes', `${label}: ${instruction.slice(0, 80)}`);
  const notesOnly = settings.refineSource === 'notes';
  dlog.info('notes', `refine source: ${notesOnly ? 'notes only (transcript not sent)' : 'notes + transcript'}`);
  busy = true;
  setWorking(true, `✎ ${label}…`);
  el.notes.readOnly = true;
  el.refineBtn.disabled = true;
  try {
    const value = await withMetrics({ task: refineTask(instruction), settings, extra: { refine_source: notesOnly ? 'notes' : 'transcript' } }, (hooks) => completeJSON({
      ...hooks,
      ...refinePrompt({
        notes: el.notes.value,
        context: el.context.value,
        standing: settings.standingInstructions,
        vocabulary: settings.vocabulary,
        transcript: notesOnly ? null : fullTranscript(),
        instruction,
      }),
      settings,
      effort: 'medium',
      onDelta: (t) => setWorking(true, `✎ ${label}… ${t.length} chars`),
      onRetry: (errors) => setStatus(`The model's reply didn't match the notes format (${errors[0]}). Asking it once more with the error.`),
      stage: 'notes',
    }));
    const reply = value.notes;
    pushUndo();
    el.notes.value = reply.trim() + '\n';
    if (!keepInput) el.refineInput.value = '';
    flashNotes();
    refreshPreview();
    scheduleSave();
    banner('');
    setStatus(done);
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

async function sendToTab(tabId, msg, site = capture?.site || 'meet') {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    // The page was open before the extension was installed or reloaded: inject the reader now.
    await chrome.scripting.executeScript({ target: { tabId }, files: [CAPTION_SITES[site].script] });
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
  dlog.info('session', 'start pressed', {
    source: kind, site: tab.url ? captionSite(tab.url) || new URL(tab.url).hostname : null, model: modelLabel(settings),
    style: settings.updateStyle, speed: settings.speed, updateSeconds: settings.updateSeconds, minNewChars: settings.minNewChars,
    ...(kind === 'audio' ? { stt: sttConfig(settings).provider, sttModel: sttConfig(settings).model } : {}),
  });
  await loadSession(tab.url ? meetingKey(tab.url) : sessionKey || 'default');

  if (kind === 'captions') {
    const site = captionSite(tab.url);
    if (!site) {
      return banner('Open a Google Meet call or a YouTube video first (or switch the source to <b>Tab audio + mic</b> for other sites).');
    }
    const name = CAPTION_SITES[site].name;
    capture = { kind, site, key: meetingKey(tab.url), tabId: tab.id }; // set first so the reader's first status message is accepted
    setStatus(`Starting… turning on ${name} captions.`);
    try {
      await sendToTab(tab.id, { type: 'mvn-start' }, site);
    } catch (e) {
      capture = null;
      return showError(new Error(`Could not connect to the ${name} tab: ${e.message}. Reload the ${name} tab and try again.`));
    }
    // Never fail silently: if the page's caption reader doesn't answer, say what to do.
    const started = capture;
    setTimeout(() => {
      if (capture === started && !capture.heard) {
        banner(`The ${name} tab isn't answering. Reload the ${name} tab (and the extension, if you just updated it), then press Start again.`, 'error');
      }
    }, 4000);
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
        dlog.info('capture', `audio: ${s}`);
        if (s === 'picker') setStatus('Chrome is asking which tab to share: pick the tab to listen to and keep "Also share tab audio" on.');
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
  warnedNoModel = false;
  renderCaptureState();
}

/** Stops listening without writing final notes, so another window can carry on from here. */
async function handOff() {
  const c = capture;
  capture = null;
  renderCaptureState();
  if (c?.kind === 'captions') await sendToTab(c.tabId, { type: 'mvn-stop' }, c.site).catch(() => {});
  if (c?.kind === 'audio') await c.transcriber.stop();
}

/** reason: why capture stopped when the user didn't press Stop. It is logged and shown, so a stop is never silent. */
async function stop(reason) {
  const c = capture;
  capture = null;
  renderCaptureState();
  if (!c) return;
  dlog[reason ? 'warn' : 'info']('session', reason ? `stopped automatically: ${reason}` : 'stopped', { lines: entries.length });
  if (c.kind === 'captions') await sendToTab(c.tabId, { type: 'mvn-stop' }, c.site).catch(() => {});
  if (c.kind === 'audio') await c.transcriber.stop();
  setStatus('Stopped. Writing the last notes…');
  await new Promise((r) => setTimeout(r, 300));
  await runUpdate({ force: true });
  if (settings.updateStyle === 'rewrite' && el.notes.value.trim()) {
    setStatus('Stopped. Rewriting into clean notes…');
    dlog.info('notes', 'final rewrite at Stop');
    await refine(FINAL_REWRITE, { label: 'rewriting', done: 'Notes rewritten. Use ↶ to get the live notes back.', keepInput: true });
  }
  await saveSession();
  // Shown last, so the final notes update doesn't clear it.
  if (reason) banner(`Capture stopped by itself: ${reason}. Press <b>Start</b> to carry on; the transcript so far is kept.`, 'error');
}

// Watchdog: the caption reader lives in the page and can disappear without telling us (page reloaded,
// extension reloaded, Chrome discarded the tab). Check it every few seconds and restart it if needed.
let readerCheck = null;
async function ensureReader(why) {
  const c = capture;
  if (!c || c.kind !== 'captions' || readerCheck) return;
  readerCheck = (async () => {
    let r = null;
    try {
      r = await chrome.tabs.sendMessage(c.tabId, { type: 'mvn-ping' });
    } catch {}
    if (capture !== c || r?.capturing) return;
    dlog.warn('capture', `caption reader was ${r ? 'stopped' : 'gone'} (${why}); restarting it`, { site: c.site });
    try {
      await sendToTab(c.tabId, { type: 'mvn-start' }, c.site);
      dlog.info('capture', 'caption reader restarted');
    } catch (e) {
      if (capture === c) stop(`the ${CAPTION_SITES[c.site].name} tab stopped answering (${e.message})`);
    }
  })().finally(() => (readerCheck = null));
}
setInterval(() => ensureReader('watchdog check'), 10000);

// ---------- debug log view ----------

{
  const box = $('debugLog');
  const add = (e) => {
    const line = document.createElement('div');
    line.className = 'log-' + e.level;
    line.textContent = dlog.formatEntry(e);
    box.append(line);
    while (box.childElementCount > 300) box.firstElementChild.remove();
    if ($('debugBox').open) box.scrollTop = box.scrollHeight;
  };
  dlog.logEntries().forEach(add);
  dlog.onLog(add);
  $('debugCopy').addEventListener('click', async () => {
    await navigator.clipboard.writeText(dlog.logText());
    setStatus('Debug log copied. Paste it into a message to share it (it contains no API keys).');
  });
  dlog.onLog(() => {
    if (!testing.spoilReplies && $('debugSpoil').value !== '0') $('debugSpoil').value = '0'; // used up
  });
  $('debugSpoil').addEventListener('change', () => {
    testing.spoilReplies = Number($('debugSpoil').value);
    if (testing.spoilReplies && !testing.logJSON) $('debugJSON').click(); // show the JSON while testing
    dlog.info('test', testing.spoilReplies ? `the next ${testing.spoilReplies} model repl${testing.spoilReplies > 1 ? 'ies' : 'y'} will be spoiled on purpose` : 'test switch off');
  });
  $('debugJSON').addEventListener('change', () => {
    testing.logJSON = $('debugJSON').checked;
    dlog.info('test', testing.logJSON ? 'logging full request and reply JSON' : 'full JSON logging off');
  });
  $('debugClear').addEventListener('click', () => {
    dlog.clearLog();
    box.replaceChildren();
    benchCount();
  });
}

// ---------- benchmark runs (docs/benchmark.md) ----------
// Runs one benchmark task on a fixed sample transcript with the chosen notes model, through the same
// prompt, schema check and retry as live notes, then scores it against the sample's checklist.
// Every run adds a metrics line to the log; "Copy metrics" turns them into tables to paste.

const samples = new Map();

async function loadSamples() {
  try {
    const url = (f) => chrome.runtime.getURL('bench/samples/' + f);
    const { samples: files } = await (await fetch(url('index.json'))).json();
    for (const f of files) {
      const s = await (await fetch(url(f))).json();
      samples.set(s.id, s);
      $('benchSample').append(new Option(s.id, s.id));
    }
  } catch (e) {
    dlog.warn('bench', `couldn't load the sample transcripts (${e.message})`);
  }
}

function benchCount() {
  const runs = metricsLines().filter((l) => l.sample && !l.test);
  const key = `${$('benchTask').value}|${$('benchSample').value}|${currentModel(settings)}`;
  const n = runs.filter((l) => `${l.task}|${l.sample}|${l.model}` === key).length;
  $('benchCount').textContent = runs.length ? `${n} run${n === 1 ? '' : 's'} of this so far · ${runs.length} in total` : '';
}

async function benchRun({ test = false } = {}) {
  // test: a format-retry check from the Test row. It uses the first sample, never changes the notes,
  // and is left out of the benchmark results.
  const sample = test ? samples.values().next().value : samples.get($('benchSample').value);
  const task = test ? 'append' : $('benchTask').value;
  if (!sample || busy) return;
  if (!modelReady(settings)) return showError(new Error('Choose a notes model in Settings first.'));
  const transcript = sample.transcript.join('\n');
  // Standing instructions are left out so results compare across people; the sample brings its own names and terms.
  const prompt = task === 'append'
    ? appendPrompt({ notes: '', context: sample.context, standing: '', vocabulary: sample.vocabulary, newTranscript: transcript })
    : refinePrompt({
      notes: sample.notes_before, context: sample.context, standing: '', vocabulary: sample.vocabulary,
      transcript: settings.refineSource === 'notes' ? null : transcript,
      instruction: task === 'rewrite' ? FINAL_REWRITE : document.querySelector('.chip[data-task="shorter"]').dataset.prompt,
    });
  dlog.info('bench', `${test ? 'test call' : 'run'}: ${TASK_TITLES[task]} on ${sample.id} with ${modelLabel(settings)}`);
  busy = true;
  setWorking(true, `⏱ ${TASK_TITLES[task]}…`);
  const extra = { sample: sample.id, ...(test ? { test: true } : {}), ...(task === 'append' ? {} : { refine_source: settings.refineSource === 'notes' ? 'notes' : 'transcript' }) };
  try {
    const value = await withMetrics(
      {
        task, settings, extra,
        // Scored before the metrics line is written, so the line says whether the run passed.
        evaluate: (v) => {
          const check = score(sample, task, task === 'append' ? itemsToMarkdown(v.items) : v.notes);
          return { success: check.pass, ...(check.pass ? {} : { why: whyFailed(check) }) };
        },
      },
      (hooks) => completeJSON({ ...prompt, settings, effort: task === 'append' ? 'low' : 'medium', stage: 'bench', ...hooks }),
    );
    const notes = task === 'append' ? itemsToMarkdown(value.items) : value.notes;
    const check = score(sample, task, notes);
    if (test) {
      dlog.info('bench', 'test call finished: the reply passed the format check (see above for any retry). Notes not changed.');
      setStatus('Test call finished. See the debug log for the format check and any retry.');
      return;
    }
    pushUndo();
    el.notes.value = notes.trim() + '\n';
    refreshPreview();
    dlog.info('bench', check.pass ? 'checklist: pass' : `checklist: fail (${whyFailed(check)})`);
    setStatus(`${TASK_TITLES[task]} on ${sample.id}: ${check.pass ? 'passed' : 'failed'} the checklist. The notes show the result; ↶ brings yours back.`);
  } catch (e) {
    showError(e);
  } finally {
    busy = false;
    setWorking(false);
  }
}

loadSamples().then(benchCount);
// The benchmark tools only show when "Benchmark" is ticked in the debug log; the choice is remembered.
chrome.storage.local.get('benchMode').then(({ benchMode }) => {
  $('benchToggle').checked = !!benchMode;
  $('benchRow').classList.toggle('hidden', !benchMode);
});
$('benchToggle').addEventListener('change', () => {
  const on = $('benchToggle').checked;
  $('benchRow').classList.toggle('hidden', !on);
  chrome.storage.local.set({ benchMode: on });
});
dlog.onLog((e) => e.stage === 'metrics' && benchCount());
$('benchRun').addEventListener('click', () => benchRun());
$('debugTestRun').addEventListener('click', () => {
  if ($('debugSpoil').value === '0') {
    $('debugSpoil').value = '1';
    $('debugSpoil').dispatchEvent(new Event('change'));
  }
  benchRun({ test: true });
});
$('benchTask').addEventListener('change', benchCount);
$('benchSample').addEventListener('change', benchCount);
$('metricsCopy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(metricsMarkdown());
  setStatus('Metrics copied as tables. Paste them into a message (no API keys in them).');
});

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
  if (capture && tabId === capture.tabId && capture.kind === 'captions') {
    // Chrome also reports 'loading' for in-page URL changes (YouTube and Meet use them all the time),
    // so only a move to a different video or meeting stops capture. A reload of the same page just
    // restarts the caption reader once the page has loaded.
    if (info.url && meetingKey(info.url) !== capture.key) {
      stop(`the tab moved to a different ${capture.site === 'youtube' ? 'video' : 'page'} (${info.url.slice(0, 80)})`);
    } else if (info.status === 'complete') {
      ensureReader('page finished loading');
    }
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (capture && tabId === capture.tabId) stop('the tab was closed');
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
    banner('Pick your AI model for transcript → notes and add an API key (or use local Ollama) to start. <button data-act="settings">Open settings</button>');
  }
})();
