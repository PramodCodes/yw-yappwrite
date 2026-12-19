// Reads YouTube's on-screen captions (CC) and streams them to the side panel, using the same
// messages as the Meet reader. YouTube shows captions as a rolling window of one or two lines,
// so new words are found by overlapping what is on screen with the end of what was already sent.
(() => {
  if (window.__mvnYtLoaded) return;
  window.__mvnYtLoaded = true;

  const PAUSE_MS = 2500; // a gap this long starts a new transcript line
  const MAX_LINE = 280; // ...as does a line this long, at the next sentence end or word

  let capturing = false;
  let pollTimer = null;
  let observer = null;
  let observedEl = null;
  let lastStatus = '';
  let lastShown = ''; // caption text last seen on screen
  let tailWords = []; // the last words sent, to overlap with the next screen
  let line = null; // { id, text, at }
  let nextId = 1;
  let lastEnableTry = 0;
  let enableTries = 0;

  const send = (msg) => {
    try {
      chrome.runtime.sendMessage(msg).catch(() => {});
    } catch {
      stop(); // extension was reloaded; this script is orphaned
    }
  };

  const status = (s) => {
    if (s === lastStatus) return;
    console.log('[notes] youtube: ' + s);
    lastStatus = s;
    send({ type: 'mvn-caption-status', status: s });
  };

  const player = () => document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
  const words = (s) => s.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

  function shownText() {
    const segs = [...document.querySelectorAll('.ytp-caption-window-container .ytp-caption-segment')];
    return segs.map((s) => s.textContent).join(' ').replace(/\s+/g, ' ').trim();
  }

  /**
   * Words on screen that were not sent yet: the screen minus its longest overlap with the sent tail.
   * Auto-captions can reveal a word in pieces ("eigen" then "eigenvalues"), so the last overlapping
   * word may have grown; `grew` is then the longer word, to replace the shorter one already sent.
   */
  function newWords(screen) {
    const a = tailWords.map(norm);
    const b = screen.map(norm);
    for (let k = Math.min(a.length, b.length); k > 0; k--) {
      let same = true;
      for (let i = 0; i < k - 1 && same; i++) same = a[a.length - k + i] === b[i];
      if (!same) continue;
      const last = a[a.length - 1];
      const scr = b[k - 1];
      if (last === scr) return { add: screen.slice(k) };
      if (last && scr.startsWith(last)) return { add: screen.slice(k), grew: screen[k - 1] };
    }
    // The screen may also be entirely inside the tail (e.g. the top line scrolled away).
    const joinedTail = ' ' + a.join(' ') + ' ';
    if (b.length && joinedTail.includes(' ' + b.join(' ') + ' ')) return { add: [] };
    return { add: screen };
  }

  function emit(final) {
    if (!line?.text) return;
    send({ type: 'mvn-caption', id: line.id, speaker: 'Video', text: line.text, final });
  }

  function scan() {
    if (!capturing) return;
    const p = player();
    if (!p) return status('no-captions');
    if (p.classList.contains('ad-showing')) return; // skip ads
    const text = shownText();
    if (!text) {
      if (Date.now() - (line?.at || 0) > 8000) {
        status('no-captions');
        tryEnableCaptions();
      }
      if (line && Date.now() - line.at > PAUSE_MS) {
        emit(true);
        line = null;
      }
      return;
    }
    status('listening');
    enableTries = 0; // captions are on again; if they go off later (an ad, a new video), turn them back on
    if (text === lastShown) return;
    lastShown = text;
    const { add, grew } = newWords(words(text));
    if (grew && line) {
      tailWords[tailWords.length - 1] = grew;
      line.text = line.text.replace(/\S+$/, grew);
      line.at = Date.now();
    }
    if (!add.length) {
      if (grew) emit(false);
      return;
    }
    tailWords = tailWords.concat(add).slice(-80);

    const now = Date.now();
    const chunk = add.join(' ');
    const breakLine = !line || now - line.at > PAUSE_MS || (line.text.length > MAX_LINE && /[.?!]$/.test(line.text)) || line.text.length > MAX_LINE * 1.6;
    if (breakLine) {
      emit(true);
      line = { id: 'y' + nextId++ + '-' + now.toString(36), text: chunk, at: now };
    } else {
      line.text += ' ' + chunk;
      line.at = now;
    }
    emit(false);
  }

  function watchCaptions() {
    const box = document.querySelector('.ytp-caption-window-container') || player();
    if (!box || box === observedEl) return;
    observer?.disconnect();
    observer = new MutationObserver(scheduleScan);
    observer.observe(box, { childList: true, subtree: true, characterData: true });
    observedEl = box;
  }

  let scanQueued = false;
  function scheduleScan() {
    if (scanQueued) return;
    scanQueued = true;
    setTimeout(() => {
      scanQueued = false;
      scan();
    }, 150);
  }

  // Turns on CC once or twice if it is off. Never turns it off.
  function tryEnableCaptions() {
    if (enableTries >= 2 || Date.now() - lastEnableTry < 5000) return;
    const btn = document.querySelector('.ytp-subtitles-button');
    if (!btn || btn.getAttribute('aria-pressed') === 'true' || btn.style.display === 'none') return;
    lastEnableTry = Date.now();
    enableTries++;
    btn.click();
  }

  function start() {
    if (capturing) return;
    console.log('[notes] youtube: reading captions');
    capturing = true;
    lastStatus = '';
    lastShown = '';
    tailWords = [];
    enableTries = 0;
    line = null;
    tryEnableCaptions();
    watchCaptions();
    scan();
    pollTimer = setInterval(() => {
      watchCaptions();
      scan();
    }, 700);
  }

  function stop() {
    capturing = false;
    clearInterval(pollTimer);
    observer?.disconnect();
    observer = null;
    observedEl = null;
    emit(true);
    line = null;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'mvn-start') {
      start();
      sendResponse({ ok: true });
    } else if (msg?.type === 'mvn-stop') {
      stop();
      sendResponse({ ok: true });
    } else if (msg?.type === 'mvn-ping') {
      sendResponse({ ok: true, capturing });
    }
  });
})();
