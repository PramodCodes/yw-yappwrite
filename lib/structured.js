// Asks the notes model for JSON that follows a schema from lib/notes-schema.js, validates the reply,
// and if it doesn't match, asks once more with the validation errors. This is separate from the
// network retries in the side panel, which repeat a call that timed out or failed to connect.

import { complete } from './llm.js';
import { parseReply, validate } from './notes-schema.js';
import * as dlog from './log.js';

/** Test switch (Debug log in the side panel): how many upcoming replies to spoil on purpose. */
export const testing = { spoilReplies: 0, logJSON: false };

const loggedSystem = new Set();
const MAX_LOGGED = 8000; // characters of each JSON payload kept in the debug log
const clip = (s) => (s.length > MAX_LOGGED ? s.slice(0, MAX_LOGGED) + `\n… (${s.length - MAX_LOGGED} more characters)` : s);
const pretty = (raw) => {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw; // not JSON: show it as it came
  }
};

export class SchemaError extends Error {
  constructor(errors, raw) {
    super(`The model's reply didn't follow the notes format twice in a row: ${errors.slice(0, 3).join('; ')}`);
    this.name = 'SchemaError';
    this.errors = errors;
    this.raw = raw;
  }
}

/**
 * Sends a request built by lib/prompts.js ({ system, request, requestSchema, schema }) and returns the
 * validated JSON reply. onDelta(rawSoFar) streams the raw reply. onRetry(errors) is called before the
 * single validation retry, so the caller can show it and take back anything shown from the rejected reply.
 * Optional, used by the benchmark (bench/run.mjs): onUsage(tokens) per streamed usage event, and
 * onAttempt({ attempt, request, raw, errors }) after each reply is checked.
 */
export async function completeJSON({ system, request, requestSchema, schema, settings, effort, signal, onDelta, onRetry, onUsage, onAttempt, stage = 'model' }) {
  let req = request;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const reqErrors = validate(requestSchema, req);
    if (reqErrors.length) throw new Error(`Internal request did not match ${requestSchema.$id}: ${reqErrors.join('; ')}`);
    const body = JSON.stringify(req, null, 1);
    if (testing.logJSON && attempt === 1 && !loggedSystem.has(system)) {
      loggedSystem.add(system); // the system prompt is fixed per task, so log it once per panel session
      dlog.info(stage, `system prompt sent with this task (fixed text from lib/prompts.js, logged once):\n${clip(system)}`);
    }
    if (testing.logJSON) dlog.info(stage, `request JSON sent (attempt ${attempt}/2${req.format_error ? ', with format_error' : ''}):\n${clip(JSON.stringify(req, null, 2))}`);
    let raw = await complete({ system, user: body, settings, effort, signal, onDelta, onUsage });
    if (testing.spoilReplies > 0) {
      testing.spoilReplies--;
      raw = 'TEST: spoiled on purpose. ' + raw.replace(/[{}]/g, '');
      dlog.warn(stage, 'test switch: spoiled this reply on purpose', { left: testing.spoilReplies });
    }
    if (testing.logJSON) dlog.info(stage, `reply received (attempt ${attempt}/2, raw):\n${clip(pretty(raw))}`);
    const { value, errors } = parseReply(raw, schema);
    onAttempt?.({ attempt, request: req, raw, errors: errors || null });
    if (!errors) {
      if (testing.logJSON) dlog.info(stage, `reply accepted (${schema.$id}):\n${clip(JSON.stringify(value, null, 2))}`);
      if (attempt > 1) dlog.info(stage, 'reply passed validation on the retry');
      return value;
    }
    dlog.warn(stage, `reply failed ${schema.$id} validation (attempt ${attempt}/2)`, { errors: errors.slice(0, 8), reply: raw.slice(0, 400) });
    if (attempt === 2) throw new SchemaError(errors, raw);
    onRetry?.(errors);
    // The retry is the same request plus the reasons the reply was rejected.
    req = { ...request, format_error: { errors: errors.slice(0, 8).map((e) => e.slice(0, 300)), previous_reply_start: raw.slice(0, 300) } };
  }
}
