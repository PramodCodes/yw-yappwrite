// A rough guide to how good the notes will be with a model, shown under the model picker.
// It goes by model family and size, not by benchmarks, so new model versions are rated like their family.

const CLOUD = [
  // [pattern, quality 1-5, speed, cost, note]
  [/opus/i, 5, 'slow', 'high', 'Best notes: catches decisions and nuance. Can lag on the Live speed.'],
  [/sonnet/i, 4.5, 'medium', 'medium', 'Very good notes at a moderate price.'],
  [/haiku/i, 3.5, 'fast', 'low', 'Keeps up easily; notes are a little plainer.'],
  [/gemini.*flash-lite/i, 2.5, 'fast', 'low', 'Cheapest and fastest; may miss detail.'],
  [/gemini.*flash/i, 3.5, 'fast', 'low', 'Fast and cheap with good notes.'],
  [/gemini.*pro/i, 4.5, 'medium', 'medium', 'Very good notes.'],
  [/gpt.*nano/i, 2.5, 'fast', 'low', 'Cheapest and fastest; may miss detail.'],
  [/gpt.*mini/i, 3.5, 'fast', 'low', 'Fast and cheap with good notes.'],
  [/gpt-\d+(\.\d+)?(-\d{4}-\d{2}-\d{2})?$|gpt-\d+(\.\d+)?-(chat|latest)/i, 4.5, 'medium', 'medium', 'Very good notes.'],
  [/deepseek/i, 4, 'medium', 'low', 'Good notes at a low price.'],
  [/qwen|llama|mistral|gemma|phi/i, null, null, null, ''], // open models: rated by size below
];

const LOCAL_BY_SIZE = [
  // [max billions of parameters, quality, speed, note]
  [4.5, 2.5, 'fast', 'Keeps up on most laptops; notes are basic and may miss points.'],
  [9.5, 3, 'medium', 'Decent notes; needs about 8 GB of GPU memory to keep up.'],
  [15, 3.5, 'medium', 'Good notes; needs about 12 GB of GPU memory to keep up.'],
  [40, 4, 'slow', 'Good notes, but slow without a large GPU. Use the Economical speed.'],
  [Infinity, 4.5, 'slow', 'Very good notes, but needs a workstation GPU. Use the Economical speed.'],
];

function sizeOf(id, label) {
  const hit = /(\d+(?:\.\d+)?)\s*B\b/i.exec(label || '') || /[:\-_/](\d+(?:\.\d+)?)b\b/i.exec(id || '');
  return hit ? parseFloat(hit[1]) : null;
}

/**
 * Rates a model for live note-taking. Returns null when there is nothing sensible to say.
 * { quality: 1-5, speed: 'fast'|'medium'|'slow', cost: 'free'|'low'|'medium'|'high', note }
 */
export function rateModel(provider, id, label = '') {
  if (!id) return null;
  const local = provider === 'ollama' || (provider === 'compat' && /localhost|127\.0\.0\.1/.test(label));
  const free = local || /:free\b|· free/i.test(id + ' ' + label);
  for (const [re, quality, speed, cost, note] of CLOUD) {
    if (!re.test(id)) continue;
    if (quality == null) break;
    return { quality, speed, cost: free ? 'free' : cost, note };
  }
  const b = sizeOf(id, label);
  if (b != null) {
    const [, quality, speed, note] = LOCAL_BY_SIZE.find(([max]) => b <= max);
    // In the cloud, open models run on big GPUs, so size costs little speed.
    return local
      ? { quality, speed, cost: 'free', note: `${b}B model. ${note}` }
      : { quality, speed: b > 40 ? 'medium' : 'fast', cost: free ? 'free' : 'low', note: `${b}B open model.` };
  }
  return null;
}

/** Whether a model's speed suits an update-speed preset; returns a warning or ''. */
export function speedWarning(rating, speed) {
  if (!rating) return '';
  if (speed === 'live' && rating.speed === 'slow') return 'This model may fall behind at the Live speed; Balanced or Economical suits it better.';
  return '';
}
