const MAX_NOTES = 40000;
const MAX_TRANSCRIPT = 60000;
// Live updates only need the end of the notes to avoid repeating points; a short prompt answers much faster.
const APPEND_NOTES_TAIL = 2500;

const tail = (s, n) => (s.length > n ? '…' + s.slice(-n) : s);

function contextBlock(context, standing, vocabulary) {
  const parts = [];
  const terms = (vocabulary || '').split(/\n|,/).map((t) => t.trim()).filter(Boolean);
  if (terms.length) {
    parts.push(`<names_and_terms>\nLive captions often mishear these. When a word or phrase in the transcript sounds like one of them, write it with this exact spelling:\n${terms.map((t) => '- ' + t).join('\n')}\n</names_and_terms>`);
  }
  if (standing?.trim()) parts.push(`<standing_instructions>\n${standing.trim()}\n</standing_instructions>`);
  if (context?.trim()) parts.push(`<meeting_context>\n${context.trim()}\n</meeting_context>`);
  return parts.join('\n\n');
}

const STYLE = `Write in Markdown. Be concise and concrete: names, numbers, dates, decisions, definitions. ` +
  `Stay faithful to what was said: write only what the speaker actually said or clearly meant, in their terms, and never add ideas, examples or conclusions of your own. ` +
  `Copy names, product names, brand names and technical terms exactly as they appear in the transcript, even if they look unusual or misspelled; never replace them with a different word you think fits, and never rename something partway through. ` +
  `Only add an action item when someone clearly asks for a task to be done; write it as "- [ ] **Owner**: task (due date if mentioned)". ` +
  `Use "### Topic" headings only when the talk clearly moves to a new topic. ` +
  `The transcript may be a meeting, a lecture or a video, and it comes from live captions, so it can have small recognition errors; leave unclear words as they are rather than guessing, except for words that sound like an entry in names_and_terms. ` +
  `If the context or standing instructions ask for a specific format, focus or spelling of names, follow them.`;

export function appendPrompt({ notes, context, standing, vocabulary, newTranscript }) {
  return {
    system:
      `You are a live note-taker. Notes are being written while the meeting, lecture or video is happening. ` +
      `You receive the notes so far (the user may have edited them by hand) and a NEW chunk of transcript. ` +
      `Reply with ONLY the new lines to append for the new chunk. Never repeat or rewrite what is already in the notes. ` +
      `${STYLE} If the new chunk has nothing worth noting (small talk, filler, audio checks), reply with exactly NOTHING.`,
    user: [
      contextBlock(context, standing, vocabulary),
      `<notes_so_far>\n${tail(notes, APPEND_NOTES_TAIL) || '(empty)'}\n</notes_so_far>`,
      `<new_transcript>\n${newTranscript}\n</new_transcript>`,
    ].filter(Boolean).join('\n\n'),
  };
}

export function rewritePrompt({ notes, context, standing, vocabulary, newTranscript }) {
  return {
    system:
      `You are a live note-taker. Update the full meeting notes to include a NEW chunk of transcript. ` +
      `Keep the existing structure and anything the user wrote by hand; merge new points into the right sections, ` +
      `tidy duplicates, and keep it skimmable. ${STYLE} Reply with ONLY the complete updated notes, no preamble.`,
    user: [
      contextBlock(context, standing, vocabulary),
      `<current_notes>\n${tail(notes, MAX_NOTES) || '(empty)'}\n</current_notes>`,
      `<new_transcript>\n${newTranscript}\n</new_transcript>`,
    ].filter(Boolean).join('\n\n'),
  };
}

export function refinePrompt({ notes, context, standing, vocabulary, transcript, instruction }) {
  return {
    system:
      `You edit meeting notes on request. You get the current notes, optional context, the transcript so far, and an instruction from the user. ` +
      `Apply the instruction to the notes, using the transcript for facts. Keep anything the instruction does not ask you to change. ` +
      `${STYLE} Reply with ONLY the complete revised notes, no preamble or explanation.`,
    user: [
      contextBlock(context, standing, vocabulary),
      `<transcript_so_far>\n${tail(transcript, MAX_TRANSCRIPT) || '(no transcript yet)'}\n</transcript_so_far>`,
      `<current_notes>\n${tail(notes, MAX_NOTES) || '(empty)'}\n</current_notes>`,
      `<instruction>\n${instruction}\n</instruction>`,
    ].filter(Boolean).join('\n\n'),
  };
}

export function isNothing(reply) {
  return !reply || /^\s*NOTHING\.?\s*$/i.test(reply);
}
