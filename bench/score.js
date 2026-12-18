// The success checklist for a benchmark run, shared by bench/run.mjs and the side panel's debug tools.
// Success = every key fact for the task is in the notes, no forbidden phrase (known likely mistake)
// appears, and every number in the notes is also in the inputs. See docs/benchmark.md.

export const TASK_TITLES = { append: 'Append notes (chunk)', shorter: 'Refine: shorter', rewrite: 'Rewrite at Stop' };

/** What the model was given for each task: the numbers in it are "known". */
export function taskInput(sample, task) {
  const transcript = sample.transcript.join('\n');
  return task === 'append' ? transcript : transcript + '\n' + sample.notes_before;
}

const norm = (s) => s.toLowerCase().replace(/[*_`]/g, '').replace(/[ \t]+/g, ' ');

function matches(text, alt) {
  if (alt.startsWith('re:')) return new RegExp(alt.slice(3), 'i').test(text);
  return text.includes(alt.toLowerCase());
}

/** Numbers in a text, as values: "4,200" → 4200, "4.2k" → 4200. Whole numbers ≤ 10 are skipped (list numbering). */
export function numbersIn(text) {
  const out = [];
  for (const m of text.matchAll(/(\d[\d,]*(?:\.\d+)?)(\s?k\b)?/gi)) {
    let n = Number(m[1].replace(/,/g, ''));
    if (m[2]) n *= 1000;
    if (Number.isFinite(n) && !(Number.isInteger(n) && n <= 10)) out.push({ text: m[0].trim(), value: n });
  }
  return out;
}

export function score(sample, task, notes) {
  const text = norm(notes);
  const missing = sample.facts.filter((f) => f.tasks.includes(task)).filter((f) => !f.any.some((a) => matches(text, a))).map((f) => f.name);
  const forbidden = (sample.forbidden || []).filter((p) => text.includes(p.toLowerCase()));
  const known = new Set(numbersIn(taskInput(sample, task)).map((n) => n.value));
  const inventedNumbers = [...new Set(numbersIn(notes).filter((n) => !known.has(n.value)).map((n) => n.text))];
  return { pass: !missing.length && !forbidden.length && !inventedNumbers.length, missing, forbidden, inventedNumbers };
}

/** One line saying why a run failed its checklist ('' when it passed). */
export function whyFailed(check) {
  return [
    check.missing.length && `missing: ${check.missing.join(', ')}`,
    check.forbidden.length && `wrong phrase: ${check.forbidden.join(', ')}`,
    check.inventedNumbers.length && `number not in the input: ${check.inventedNumbers.join(', ')}`,
  ].filter(Boolean).join('; ');
}
