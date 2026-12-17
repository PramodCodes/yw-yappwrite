// Live speech-to-text over a WebSocket: Deepgram (Nova-3) or AssemblyAI (STT-3.7 Realtime,
// Universal-Streaming). Words arrive as they are spoken and are corrected until a turn ends,
// unlike the clip-based Whisper path in audio.js.

const RATE = 16000;
const AAI_TOKEN_URL = 'https://token.assemblyai.com/v1/token';
const AAI_TOKEN_URL_OLD = 'https://streaming.assemblyai.com/v3/token?expires_in_seconds=60';
const AAI_WS = 'wss://streaming.assemblyai.com/v3/ws';
const DG_WS = 'wss://api.deepgram.com/v1/listen';

export class StreamingTranscriber {
  /**
   * stt: { provider: 'deepgram' | 'assemblyai', key, model, language, speakers }
   * onEntry({ id, speaker, text, final }) is called for every partial and final result.
   */
  constructor({ tabId, stt, includeMic, onEntry, onStatus, onError }) {
    Object.assign(this, { tabId, stt, includeMic, onEntry, onStatus, onError });
    this.running = false;
    this.pending = [];
    this.seq = Date.now().toString(36);
    this.turn = 0;
    this.committed = '';
    this.lastSpeaker = '';
  }

  async start() {
    if (!this.stt.key) throw new Error(`Add your ${this.name()} API key in Settings.`);
    let streamId;
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: this.tabId });
    } catch (e) {
      throw new Error(
        `Chrome would not share this tab's audio (${e.message}). Click the extension icon while on that tab, then press Start again.`
      );
    }
    this.tabStream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
      video: false,
    });

    // Capturing mutes the tab: play it back at full quality so you still hear it.
    this.playCtx = new AudioContext();
    this.playCtx.createMediaStreamSource(this.tabStream).connect(this.playCtx.destination);

    // A 16 kHz context does the resampling; the worklet turns it into PCM blocks.
    this.ctx = new AudioContext({ sampleRate: RATE });
    await this.ctx.audioWorklet.addModule(chrome.runtime.getURL('lib/pcm-worklet.js'));
    this.node = new AudioWorkletNode(this.ctx, 'pcm-writer', { channelCount: 1, channelCountMode: 'explicit' });
    this.node.port.onmessage = (e) => this.send(e.data);
    this.ctx.createMediaStreamSource(this.tabStream).connect(this.node);

    if (this.includeMic) {
      try {
        this.micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        this.ctx.createMediaStreamSource(this.micStream).connect(this.node);
      } catch (e) {
        this.onStatus?.('mic-denied', e);
      }
    }
    // The worklet only runs while connected to the output; a muted gain keeps it silent.
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.node.connect(mute).connect(this.ctx.destination);

    this.running = true;
    await this.connect();
    this.onStatus?.('listening');
  }

  name() {
    return this.stt.provider === 'assemblyai' ? 'AssemblyAI' : 'Deepgram';
  }

  async connect() {
    const ws = this.stt.provider === 'assemblyai' ? await this.openAssemblyAI() : this.openDeepgram();
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error(`Could not connect to ${this.name()}. Check the API key and model in Settings.`));
      ws.onclose = (e) => reject(new Error(`${this.name()} closed the connection (${e.code}${e.reason ? ': ' + e.reason : ''}).`));
    });
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (this.stt.provider === 'assemblyai') this.onAssemblyAI(msg);
        else this.onDeepgram(msg);
      } catch (err) {
        console.warn('Bad streaming message', err);
      }
    };
    ws.onerror = null;
    ws.onclose = (e) => {
      this.flushTurn();
      if (!this.running) return;
      this.running = false;
      this.onError?.(new Error(`${this.name()} stopped listening (${e.code}${e.reason ? ': ' + e.reason : ''}). Press Start to continue.`));
    };
    for (const buf of this.pending.splice(0)) ws.send(buf);
  }

  send(buf) {
    if (!this.running) return;
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(buf);
    else if (this.pending.length < 50) this.pending.push(buf); // up to ~5 s while connecting
  }

  // ---------- Deepgram ----------

  openDeepgram() {
    const q = new URLSearchParams({
      model: this.stt.model || 'nova-3',
      encoding: 'linear16',
      sample_rate: String(RATE),
      channels: '1',
      interim_results: 'true',
      smart_format: 'true',
      punctuate: 'true',
      endpointing: '300',
      utterance_end_ms: '1000',
    });
    if (this.stt.language) q.set('language', this.stt.language);
    if (this.stt.speakers) q.set('diarize', 'true');
    // Browsers can't set headers on a WebSocket; Deepgram takes the key as a subprotocol.
    return new WebSocket(`${DG_WS}?${q}`, ['token', this.stt.key]);
  }

  onDeepgram(msg) {
    if (msg.type === 'UtteranceEnd') return this.flushTurn();
    if (msg.type !== 'Results') return;
    const alt = msg.channel?.alternatives?.[0];
    const text = (alt?.transcript || '').trim();
    const sp = alt?.words?.find((w) => w.speaker != null)?.speaker;
    if (sp != null) this.lastSpeaker = `Speaker ${sp + 1}`;
    if (msg.is_final) {
      if (text) this.committed = (this.committed + ' ' + text).trim();
      this.emit(this.committed, false);
      if (msg.speech_final) this.flushTurn();
    } else if (text) {
      this.emit((this.committed + ' ' + text).trim(), false);
    }
  }

  // ---------- AssemblyAI ----------

  async openAssemblyAI() {
    // The permanent key never goes in the URL: trade it for a short-lived token first.
    let token;
    let res = await fetch(AAI_TOKEN_URL, {
      method: 'POST',
      headers: { authorization: this.stt.key, 'content-type': 'application/json' },
      body: JSON.stringify({ product: 'streaming', expires_in_seconds: 60 }),
    }).catch(() => null);
    if (!res || res.status === 404) res = await fetch(AAI_TOKEN_URL_OLD, { headers: { authorization: this.stt.key } });
    const raw = await res.text();
    if (!res.ok) throw new Error(`AssemblyAI ${res.status}: ${raw.slice(0, 200)}`);
    try {
      token = JSON.parse(raw).token;
    } catch {}
    if (!token) throw new Error('AssemblyAI did not return a streaming token.');

    const model = this.stt.model || 'assemblyai-stt-3-7-realtime';
    this.formatTurns = model.startsWith('universal-streaming');
    const q = new URLSearchParams({ sample_rate: String(RATE), encoding: 'pcm_s16le', speech_model: model, token });
    if (this.formatTurns) q.set('format_turns', 'true');
    if (this.stt.speakers) q.set('speaker_labels', 'true');
    return new WebSocket(`${AAI_WS}?${q}`);
  }

  onAssemblyAI(msg) {
    if (msg.type === 'Begin' && msg.configuration?.speech_model && msg.configuration.speech_model !== this.stt.model) {
      console.warn('AssemblyAI is using', msg.configuration.speech_model);
    }
    if (msg.type === 'Error' || msg.error) this.onError?.(new Error(`AssemblyAI: ${msg.error || msg.message}`));
    if (msg.type !== 'Turn') return;
    if (msg.speaker_label) this.lastSpeaker = `Speaker ${msg.speaker_label}`;
    const id = `s${this.seq}-${msg.turn_order}`;
    const done = msg.end_of_turn && (!this.formatTurns || msg.turn_is_formatted);
    this.onEntry?.({ id, speaker: this.lastSpeaker || 'Audio', text: (msg.transcript || '').trim(), final: done });
  }

  // ---------- shared ----------

  emit(text, final) {
    if (!text && !final) return;
    this.onEntry?.({ id: `s${this.seq}-${this.turn}`, speaker: this.lastSpeaker || 'Audio', text, final });
  }

  flushTurn() {
    if (!this.committed) return;
    this.emit(this.committed, true);
    this.committed = '';
    this.turn++;
  }

  async stop() {
    const ws = this.ws;
    this.running = false;
    this.tabStream?.getTracks().forEach((t) => t.stop());
    this.micStream?.getTracks().forEach((t) => t.stop());
    await this.ctx?.close().catch(() => {});
    await this.playCtx?.close().catch(() => {});
    if (ws?.readyState === WebSocket.OPEN) {
      // Ask for the last words, then give the server a moment to send them.
      ws.send(JSON.stringify(this.stt.provider === 'assemblyai' ? { type: 'Terminate' } : { type: 'CloseStream' }));
      await new Promise((r) => {
        const t = setTimeout(r, 1500);
        ws.addEventListener('close', () => (clearTimeout(t), r()), { once: true });
      });
      if (ws.readyState === WebSocket.OPEN) ws.close(1000);
    }
    this.flushTurn();
  }
}
