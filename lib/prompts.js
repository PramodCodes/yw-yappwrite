const MAX_NOTES = 40000;
const MAX_TRANSCRIPT = 60000;
// Live updates only need the end of the notes to avoid repeating points; a short prompt answers much faster.
const APPEND_NOTES_TAIL = 2500;

const tail = (s, n) => (s.length > n ? '…' + s.slice(-n) : s);

function contextBlock(context, standing) {
  const parts = [];
  if (standing?.trim()) parts.push(`<standing_instructions>\n${standing.trim()}\n</standing_instructions>`);
  if (context?.trim()) parts.push(`<meeting_context>\n${context.trim()}\n</meeting_context>`);
  return parts.join('\n\n');
}

const STYLE = `Write in Markdown. Be concise and concrete: names, numbers, dates, decisions. ` +
  `Mark action items as "- [ ] **Owner**: task (due date if mentioned)". ` +
  `Use "### Topic" headings only when the conversation clearly moves to a new topic. ` +
  `The transcript comes from live speech recognition, so silently fix obvious mis-hearings using the context. ` +
  `If the meeting context or standing instructions ask for a specific format or focus, follow them.`;

export function appendPrompt({ notes, context, standing, newTranscript }) {
  return {
    system:
      `You are a live meeting note-taker. Notes are being written while the meeting happens. ` +
      `You receive the notes so far (the user may have edited them by hand) and a NEW chunk of transcript. ` +
      `Reply with ONLY the new lines to append for the new chunk. Never repeat or rewrite what is already in the notes. ` +
      `${STYLE} If the new chunk has nothing worth noting (small talk, filler, audio checks), reply with exactly NOTHING.`,
    user: [
      contextBlock(context, standing),
      `<notes_so_far>\n${tail(notes, APPEND_NOTES_TAIL) || '(empty)'}\n</notes_so_far>`,
      `<new_transcript>\n${newTranscript}\n</new_transcript>`,
    ].filter(Boolean).join('\n\n'),
  };
}

export function rewritePrompt({ notes, context, standing, newTranscript }) {
  return {
    system:
      `You are a live meeting note-taker. Update the full meeting notes to include a NEW chunk of transcript. ` +
      `Keep the existing structure and anything the user wrote by hand; merge new points into the right sections, ` +
      `tidy duplicates, and keep it skimmable. ${STYLE} Reply with ONLY the complete updated notes, no preamble.`,
    user: [
      contextBlock(context, standing),
      `<current_notes>\n${tail(notes, MAX_NOTES) || '(empty)'}\n</current_notes>`,
      `<new_transcript>\n${newTranscript}\n</new_transcript>`,
    ].filter(Boolean).join('\n\n'),
  };
}

export function refinePrompt({ notes, context, standing, transcript, instruction }) {
  return {
    system:
      `You edit meeting notes on request. You get the current notes, optional context, the transcript so far, and an instruction from the user. ` +
      `Apply the instruction to the notes, using the transcript for facts. Keep anything the instruction does not ask you to change. ` +
      `${STYLE} Reply with ONLY the complete revised notes, no preamble or explanation.`,
    user: [
      contextBlock(context, standing),
      `<transcript_so_far>\n${tail(transcript, MAX_TRANSCRIPT) || '(no transcript yet)'}\n</transcript_so_far>`,
      `<current_notes>\n${tail(notes, MAX_NOTES) || '(empty)'}\n</current_notes>`,
      `<instruction>\n${instruction}\n</instruction>`,
    ].filter(Boolean).join('\n\n'),
  };
}

export function isNothing(reply) {
  return !reply || /^\s*NOTHING\.?\s*$/i.test(reply);
}
