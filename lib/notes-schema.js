// The one definition of what the notes model must reply with, for every provider.
// docs/notes-schema.md describes the same schemas for people; keep the two in step.
//
// Live updates reply with NEW_ITEMS (a list of typed note items, rendered to Markdown here),
// whole-page edits (Refine, Rewrite at Stop) reply with FULL_NOTES (the complete Markdown page).
// Every reply is parsed and validated; see completeJSON in lib/structured.js for the retry.

export const ITEM_TYPES = ['heading', 'point', 'decision', 'action', 'definition', 'question'];

/** Live update: only the new note items for the new chunk of transcript. */
export const NEW_ITEMS = {
  $id: 'notes.new-items/v1',
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      maxItems: 40,
      description: 'New note items for the new transcript only, in order. Empty when nothing is worth noting.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'text'],
        properties: {
          type: { enum: ITEM_TYPES, description: 'What kind of item this is.' },
          text: { type: 'string', minLength: 1, maxLength: 1000, description: 'The note itself, one sentence or short phrase. **bold** allowed.' },
          level: { enum: [0, 1], description: '0 = top-level bullet (default), 1 = sub-point of the bullet above.' },
          term: { type: 'string', maxLength: 120, description: 'definition only: the word being defined.' },
          owner: { type: 'string', maxLength: 120, description: 'action only: who will do it.' },
          due: { type: 'string', maxLength: 120, description: 'action only: when, if said.' },
        },
      },
    },
  },
};

/** Whole-page edit: the complete notes as Markdown. */
export const FULL_NOTES = {
  $id: 'notes.full-page/v1',
  type: 'object',
  additionalProperties: false,
  required: ['notes'],
  properties: {
    notes: { type: 'string', minLength: 1, maxLength: 60000, description: 'The complete revised notes, in Markdown.' },
  },
};

// ---------- requests: what the extension sends to the model ----------

const CONTEXT_PROPS = {
  standing_instructions: { type: 'string', maxLength: 4000, description: 'Your standing instructions from Settings (may be empty).' },
  names_and_terms: { type: 'array', maxItems: 200, items: { type: 'string', minLength: 1, maxLength: 200 }, description: 'Spellings to use when the captions mishear a name or term.' },
  context: { type: 'string', maxLength: 8000, description: 'Meeting or lecture context typed in the side panel (may be empty).' },
};
const FORMAT_ERROR = {
  type: 'object',
  additionalProperties: false,
  required: ['errors', 'previous_reply_start'],
  description: 'Only on a retry: why the previous reply was rejected.',
  properties: {
    errors: { type: 'array', maxItems: 8, items: { type: 'string', minLength: 1 } },
    previous_reply_start: { type: 'string', maxLength: 300 },
  },
};

/** Live update request: the new chunk of transcript to turn into NEW_ITEMS. */
export const APPEND_REQUEST = {
  $id: 'notes.append-request/v1',
  type: 'object',
  additionalProperties: false,
  required: ['task', 'reply_schema', 'notes_so_far', 'new_transcript'],
  properties: {
    task: { enum: ['append'] },
    reply_schema: { enum: [NEW_ITEMS.$id] },
    ...CONTEXT_PROPS,
    notes_so_far: { type: 'string', maxLength: 4000, description: 'The end of the current notes, to avoid repeating points ("" when empty).' },
    new_transcript: { type: 'string', minLength: 1, maxLength: 200000, description: 'New transcript lines, "Speaker: text" per line.' },
    format_error: FORMAT_ERROR,
  },
};

/** Whole-page edit request (Refine, Rewrite at Stop): reply with FULL_NOTES. */
export const REFINE_REQUEST = {
  $id: 'notes.refine-request/v1',
  type: 'object',
  additionalProperties: false,
  required: ['task', 'reply_schema', 'instruction', 'current_notes'],
  properties: {
    task: { enum: ['refine'] },
    reply_schema: { enum: [FULL_NOTES.$id] },
    ...CONTEXT_PROPS,
    instruction: { type: 'string', minLength: 1, maxLength: 4000, description: 'What to change in the notes.' },
    current_notes: { type: 'string', maxLength: 45000, description: 'The complete current notes in Markdown ("" when empty).' },
    transcript_so_far: { type: 'string', maxLength: 65000, description: 'The transcript so far, "Speaker: text" per line. Left out when Settings > Refine and rewrite use is "Notes only".' },
    format_error: FORMAT_ERROR,
  },
};

// ---------- validation (the subset of JSON Schema used above) ----------

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);

/** Returns a list of readable errors, empty when `value` matches `schema`. */
export function validate(schema, value, path = '$') {
  const errors = [];
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path} must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(', ')} (got ${JSON.stringify(value)})`);
    return errors;
  }
  if (schema.type) {
    const t = typeOf(value);
    const ok = schema.type === t || (schema.type === 'number' && t === 'integer');
    if (!ok) {
      errors.push(`${path} must be ${schema.type} (got ${t})`);
      return errors;
    }
  }
  if (typeof value === 'string') {
    if (schema.minLength != null && value.trim().length < schema.minLength) errors.push(`${path} must not be empty`);
    if (schema.maxLength != null && value.length > schema.maxLength) errors.push(`${path} is longer than ${schema.maxLength} characters`);
  }
  if (Array.isArray(value)) {
    if (schema.maxItems != null && value.length > schema.maxItems) errors.push(`${path} has more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => errors.push(...validate(schema.items, v, `${path}[${i}]`)));
  }
  if (typeOf(value) === 'object') {
    for (const k of schema.required || []) if (!(k in value)) errors.push(`${path}.${k} is required`);
    for (const [k, v] of Object.entries(value)) {
      const sub = schema.properties?.[k];
      if (sub) errors.push(...validate(sub, v, `${path}.${k}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${k} is not allowed`);
    }
  }
  return errors;
}

// ---------- parsing ----------

/** Takes the JSON object out of a reply (tolerating ```json fences or a sentence around it). */
export function extractJSON(raw) {
  let s = (raw || '').trim();
  const fence = s.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  if (fence) s = fence[1].trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('the reply has no JSON object');
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch (e) {
    throw new Error(`the reply is not valid JSON (${e.message})`);
  }
}

/** Parses and validates a reply. Returns { value } or { errors }. */
export function parseReply(raw, schema) {
  let value;
  try {
    value = extractJSON(raw);
  } catch (e) {
    return { errors: [e.message] };
  }
  const errors = validate(schema, value);
  return errors.length ? { errors } : { value };
}

/**
 * While a NEW_ITEMS reply is still streaming, returns the items that are already complete,
 * so notes can appear live. Incomplete trailing text is ignored.
 */
export function partialItems(raw) {
  const s = raw || '';
  const start = s.search(/"items"\s*:\s*\[/);
  if (start < 0) return [];
  let i = s.indexOf('[', start) + 1;
  const out = [];
  let depth = 0;
  let objStart = -1;
  let inStr = false;
  let esc = false;
  for (; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0 && objStart >= 0) {
        try {
          const item = JSON.parse(s.slice(objStart, i + 1));
          if (!validate(NEW_ITEMS.properties.items.items, item).length) out.push(item);
        } catch {}
        objStart = -1;
      }
    } else if (c === ']' && depth === 0) break;
  }
  return out;
}

// ---------- rendering ----------

/** Turns NEW_ITEMS items into the Markdown lines shown in the notes. */
export function itemsToMarkdown(items) {
  return items
    .map((it) => {
      const indent = it.level === 1 ? '  ' : '';
      const text = it.text.trim();
      switch (it.type) {
        case 'heading':
          return `### ${text.replace(/^#+\s*/, '')}`;
        case 'decision':
          return `${indent}- **Decision:** ${text}`;
        case 'action':
          return `${indent}- [ ] ${it.owner ? `**${it.owner.trim()}**: ` : ''}${text}${it.due ? ` (due ${it.due.trim()})` : ''}`;
        case 'definition':
          return `${indent}- ${it.term ? `**${it.term.trim()}**: ` : ''}${text}`;
        case 'question':
          return `${indent}- **Question:** ${text}`;
        default:
          return `${indent}- ${text}`;
      }
    })
    .join('\n');
}

/** The schema as compact JSON, for prompts. */
export const schemaText = (schema) => JSON.stringify(schema);
