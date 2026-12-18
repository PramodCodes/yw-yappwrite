import { NEW_ITEMS, FULL_NOTES, APPEND_REQUEST, REFINE_REQUEST, schemaText, validate } from './notes-schema.js';

const MAX_NOTES = 40000;
const MAX_TRANSCRIPT = 60000;
// Live updates only need the end of the notes to avoid repeating points; a short prompt answers much faster.
const APPEND_NOTES_TAIL = 2500;

/** The instruction sent for "Append, then rewrite at Stop" (also used by the benchmark). */
export const FINAL_REWRITE =
  'The meeting has ended. Rewrite these notes into a clean final version: merge duplicate points, group them under ' +
  'clear topic headings in a sensible order, and fix anything the transcript shows was misheard. Keep every fact, ' +
  'decision and action item, and keep anything I wrote by hand.';

const tail = (s, n) => (s.length > n ? '…' + s.slice(-n) : s);

function contextFields(context, standing, vocabulary) {
  const out = {};
  if (standing?.trim()) out.standing_instructions = standing.trim();
  const terms = (vocabulary || '').split(/\n|,/).map((t) => t.trim()).filter(Boolean);
  if (terms.length) out.names_and_terms = terms;
  if (context?.trim()) out.context = context.trim();
  return out;
}

/** Checks a request against its schema before it is sent; a failure here is a bug in the extension. */
function checked(schema, request) {
  const errors = validate(schema, request);
  if (errors.length) throw new Error(`Internal request did not match ${schema.$id}: ${errors.join('; ')}`);
  return request;
}

const INPUT_RULES =
  `The user message is one JSON object (the request). names_and_terms: live captions often mishear these, so when a word in the transcript sounds like one of them, use that exact spelling. ` +
  `standing_instructions and context come from the user: follow them for format, focus and spelling. ` +
  `If format_error is present, your previous reply was rejected for the listed reasons: fix them. `;

const STYLE = `Be concise and concrete: names, numbers, dates, decisions, definitions. ` +
  `Stay faithful to what was said: write only what the speaker actually said or clearly meant, in their terms, and never add ideas, examples or conclusions of your own. ` +
  `Copy names, product names, brand names and technical terms exactly as they appear in the transcript, even if they look unusual or misspelled; never replace them with a different word you think fits, and never rename something partway through. ` +
  `Only add an action item when someone clearly asks for a task to be done. ` +
  `Start a new topic heading only when the talk clearly moves to a new topic. ` +
  `The transcript may be a meeting, a lecture or a video, and it comes from live captions, so it can have small recognition errors; leave unclear words as they are rather than guessing, except for words that sound like an entry in names_and_terms.`;

export function appendPrompt({ notes, context, standing, vocabulary, newTranscript }) {
  const request = checked(APPEND_REQUEST, {
    task: 'append',
    reply_schema: NEW_ITEMS.$id,
    ...contextFields(context, standing, vocabulary),
    notes_so_far: tail(notes, APPEND_NOTES_TAIL),
    new_transcript: newTranscript,
  });
  return {
    request,
    requestSchema: APPEND_REQUEST,
    schema: NEW_ITEMS,
    system:
      `You are a live note-taker. Notes are being written while the meeting, lecture or video is happening. ` +
      `${INPUT_RULES}The request follows this JSON Schema:\n${schemaText(APPEND_REQUEST)}\n` +
      `notes_so_far is the end of the notes (the user may have edited them by hand); new_transcript is the NEW chunk. ` +
      `Write notes for the new chunk only. Never repeat or rewrite what is already in the notes. ${STYLE} ` +
      `Reply with ONLY one JSON object, no Markdown fences and no text around it, that matches this JSON Schema:\n${schemaText(NEW_ITEMS)}\n` +
      `Item types: "heading" for a new topic, "point" for a fact or idea (level 1 for a sub-point of the previous point), ` +
      `"decision" for something decided, "action" for a task someone asked for (with owner and due when said), ` +
      `"definition" for a term being explained (term + text), "question" for an open question. ` +
      `If the new chunk has nothing worth noting (small talk, filler, audio checks), reply with {"items":[]}. ` +
      `Example: {"items":[{"type":"heading","text":"Budget"},{"type":"point","text":"Q3 budget is $50k"},{"type":"action","text":"Send the draft","owner":"Priya","due":"Friday"}]}`,
    user: JSON.stringify(request, null, 1),
  };
}

export function refinePrompt({ notes, context, standing, vocabulary, transcript, instruction }) {
  const request = checked(REFINE_REQUEST, {
    task: 'refine',
    reply_schema: FULL_NOTES.$id,
    ...contextFields(context, standing, vocabulary),
    instruction,
    current_notes: tail(notes, MAX_NOTES),
    // transcript === null means "Notes only" mode: the field is left out.
    ...(transcript == null ? {} : { transcript_so_far: tail(transcript, MAX_TRANSCRIPT) }),
  });
  return {
    request,
    requestSchema: REFINE_REQUEST,
    schema: FULL_NOTES,
    system:
      `You edit notes on request. ${INPUT_RULES}The request follows this JSON Schema:\n${schemaText(REFINE_REQUEST)}\n` +
      (transcript == null
        ? `There is no transcript: the notes are the only source. Apply the instruction using only what current_notes says, and do not add facts, names or numbers that are not already there. `
        : `Apply the instruction to the notes, using the transcript for facts. `) +
      `Keep anything the instruction does not ask you to change. ` +
      `${STYLE} Write the notes in Markdown (### headings, - bullets, - [ ] **Owner**: task for action items). ` +
      `Reply with ONLY one JSON object, no Markdown fences and no text around it, that matches this JSON Schema:\n${schemaText(FULL_NOTES)}\n` +
      `Put the complete revised notes in "notes".`,
    user: JSON.stringify(request, null, 1),
  };
}
