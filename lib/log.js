// A small debug log: every stage of the pipeline (capture, update, model call, notes) with a timestamp.
// Entries go to the DevTools console (filter by "[notes]") and to an in-memory list that the side panel
// shows under "Debug log" with a Copy button. API keys are never logged: details are scrubbed.

const MAX = 500;
const entries = [];
const listeners = new Set();

const SECRET_KEYS = /key|token(?!s)|secret|authorization|password/i; // token counts (prompt_tokens) are not secrets
const SECRET_VALUES = /\b(sk-[\w-]{8,}|sk-ant-[\w-]{8,}|sk-or-[\w-]{8,}|gsk_[\w-]{8,}|AIza[\w-]{20,})\b/g;

function scrub(v, depth = 0) {
  if (v == null) return v;
  if (typeof v === 'string') return v.replace(SECRET_VALUES, '[key hidden]');
  if (typeof v !== 'object' || depth > 3) return v;
  if (v instanceof Error) return { name: v.name, message: scrub(v.message), status: v.status };
  const out = Array.isArray(v) ? [] : {};
  for (const [k, val] of Object.entries(v)) out[k] = SECRET_KEYS.test(k) ? (val ? '[set]' : '[empty]') : scrub(val, depth + 1);
  return out;
}

const time = (d) => d.toLocaleTimeString([], { hour12: false }) + '.' + String(d.getMilliseconds()).padStart(3, '0');

/** level: 'info' | 'warn' | 'error'. stage: a short area name such as 'capture', 'update', 'model'. */
export function log(level, stage, message, details) {
  const e = { at: new Date(), level, stage, message: scrub(String(message)), details: details === undefined ? undefined : scrub(details) };
  entries.push(e);
  if (entries.length > MAX) entries.shift();
  const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  fn(`[notes] ${time(e.at)} ${stage}: ${message}`, ...(e.details === undefined ? [] : [e.details]));
  listeners.forEach((l) => l(e));
}

export const info = (stage, message, details) => log('info', stage, message, details);
export const warn = (stage, message, details) => log('warn', stage, message, details);
export const error = (stage, message, details) => log('error', stage, message, details);

export function onLog(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function logEntries() {
  return entries.slice();
}

/** One line per entry, ready to paste into a bug report or a chat. */
export function formatEntry(e) {
  const d = e.details === undefined ? '' : ' ' + JSON.stringify(e.details);
  return `${time(e.at)} ${e.level.toUpperCase().padEnd(5)} ${e.stage.padEnd(8)} ${e.message}${d}`;
}

export function logText() {
  return entries.map(formatEntry).join('\n');
}

export function clearLog() {
  entries.length = 0;
}
