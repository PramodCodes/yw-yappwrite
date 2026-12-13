// Captures a tab's audio (everyone else in the call) plus, optionally, your microphone
// (Meet does not play your own voice back into the tab), cuts it into short clips and
// sends each clip to a Whisper-compatible /audio/transcriptions endpoint.

const SILENCE_PEAK = 0.02; // skip clips quieter than this (saves money, avoids Whisper hallucinations)
const HALLUCINATIONS = [
  /^thank(s| you)( so much)? for watching[.!]?$/i,
  /^please subscribe[.!]?$/i,
  /^(you|bye)[.!]?$/i,
  /^\[?(music|silence|blank_audio)\]?$/i,
];

export class AudioTranscriber {
  constructor({ tabId, stt, includeMic, chunkSeconds, onText, onStatus, onError }) {
    Object.assign(this, { tabId, stt, includeMic, onText, onStatus, onError });
    this.chunkMs = Math.max(5, Math.min(60, Number(chunkSeconds) || 15)) * 1000;
    this.running = false;
    this.queue = Promise.resolve();
    this.lastText = '';
  }

  async start() {
    if (!this.stt.url) throw new Error('Set a speech-to-text endpoint in Settings.');
    let streamId;
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: this.tabId });
    } catch (e) {
      throw new Error(
        `Chrome would not share this tab's audio (${e.message}). Click the extension icon while on the meeting tab, then press Start again.`
      );
    }
    this.tabStream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
      video: false,
    });

    this.ctx = new AudioContext();
    const tabSrc = this.ctx.createMediaStreamSource(this.tabStream);
    tabSrc.connect(this.ctx.destination); // capturing mutes the tab; play it back so you still hear the call
    this.dest = this.ctx.createMediaStreamDestination();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    tabSrc.connect(this.dest);
    tabSrc.connect(this.analyser);

    if (this.includeMic) {
      try {
        this.micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        const micSrc = this.ctx.createMediaStreamSource(this.micStream);
        micSrc.connect(this.dest);
        micSrc.connect(this.analyser);
      } catch (e) {
        this.onStatus?.('mic-denied', e);
      }
    }

    this.running = true;
    this.levelBuf = new Float32Array(this.analyser.fftSize);
    this.levelTimer = setInterval(() => this.sampleLevel(), 150);
    this.recorder = this.newRecorder();
    this.cutTimer = setInterval(() => this.cut(), this.chunkMs);
    this.onStatus?.('listening');
  }

  sampleLevel() {
    this.analyser.getFloatTimeDomainData(this.levelBuf);
    let peak = 0;
    for (const v of this.levelBuf) peak = Math.max(peak, Math.abs(v));
    if (this.recorder) this.recorder.peak = Math.max(this.recorder.peak, peak);
  }

  newRecorder() {
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    const rec = new MediaRecorder(this.dest.stream, { mimeType: mime });
    rec.peak = 0;
    const parts = [];
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    rec.onstop = () => {
      if (rec.peak < SILENCE_PEAK || !parts.length) return;
      const blob = new Blob(parts, { type: 'audio/webm' });
      this.queue = this.queue.then(() => this.transcribe(blob)).catch((e) => this.onError?.(e));
    };
    rec.start();
    return rec;
  }

  // Each clip is a complete, standalone file: start the next recorder, then stop the old one.
  cut() {
    if (!this.running) return;
    const old = this.recorder;
    this.recorder = this.newRecorder();
    old.stop();
  }

  async transcribe(blob) {
    const form = new FormData();
    form.append('file', blob, 'clip.webm');
    form.append('model', this.stt.model);
    form.append('response_format', 'json');
    if (this.stt.language) form.append('language', this.stt.language);
    if (this.lastText) form.append('prompt', this.lastText.slice(-200));
    const res = await fetch(this.stt.url + '/audio/transcriptions', {
      method: 'POST',
      headers: this.stt.key ? { authorization: `Bearer ${this.stt.key}` } : {},
      body: form,
    });
    const raw = await res.text();
    if (!res.ok) {
      let msg = raw.slice(0, 300);
      try {
        msg = JSON.parse(raw).error?.message || msg;
      } catch {}
      throw new Error(`Speech-to-text ${res.status}: ${msg}`);
    }
    let text;
    try {
      text = JSON.parse(raw).text;
    } catch {
      text = raw;
    }
    text = (text || '').trim();
    if (!text || HALLUCINATIONS.some((r) => r.test(text))) return;
    this.lastText = text;
    this.onText?.(text);
  }

  async stop() {
    this.running = false;
    clearInterval(this.cutTimer);
    clearInterval(this.levelTimer);
    try {
      if (this.recorder?.state === 'recording') this.recorder.stop();
    } catch {}
    this.tabStream?.getTracks().forEach((t) => t.stop());
    this.micStream?.getTracks().forEach((t) => t.stop());
    await this.ctx?.close().catch(() => {});
    await this.queue.catch(() => {});
  }
}
