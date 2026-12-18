// A fake model for `node bench/run.mjs --mock`: checks the benchmark's plumbing with no network and no cost.
// It answers in OpenRouter's streaming format, with usage and cost, and spoils every 4th reply so the
// validation retry is exercised. Its notes come from each sample's notes_before, so most runs pass.

const PRICE = { in: 0.1, out: 0.5 }; // $ per million tokens, made up

export function installMock(samples) {
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.endsWith('/api/v1/models')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (!/\/chat\/completions$/.test(url)) return realFetch(url, init);
    calls++;
    const body = JSON.parse(init.body);
    const request = JSON.parse(body.messages.find((m) => m.role === 'user').content);
    const sample = samples.find((s) => (request.new_transcript || request.transcript_so_far || '').includes(s.transcript[1].slice(0, 40))) || samples[0];
    let reply;
    if (calls % 4 === 0 && !request.format_error) reply = 'Sure! Here are your notes: (not JSON)';
    else if (request.task === 'append') {
      const items = sample.notes_before.split('\n').map((l) => l.trim()).filter(Boolean).map((l) =>
        l.startsWith('###') ? { type: 'heading', text: l.replace(/^#+\s*/, '') } : { type: 'point', text: l.replace(/^[-*]\s*(\[ \]\s*)?/, '') });
      reply = JSON.stringify({ items });
    } else reply = JSON.stringify({ notes: request.current_notes });
    const inTok = Math.round(JSON.stringify(body).length / 4);
    const outTok = Math.round(reply.length / 4);
    const chunks = reply.match(/[\s\S]{1,40}/g).map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
    chunks.push(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: inTok, completion_tokens: outTok, cost: (inTok * PRICE.in + outTok * PRICE.out) / 1e6 } })}\n\n`, 'data: [DONE]\n\n');
    await new Promise((r) => setTimeout(r, 20));
    return new Response(chunks.join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
}
