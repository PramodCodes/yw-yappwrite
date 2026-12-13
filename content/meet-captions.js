// Reads Google Meet's built-in live captions and streams them to the side panel.
// Meet's DOM changes often, so we try semantic selectors first, then known class
// names, then a generic fallback.
(() => {
  if (window.__mvnLoaded) return;
  window.__mvnLoaded = true;

  let capturing = false;
  let pollTimer = null;
  let observer = null;
  let observedRegion = null;
  let nextId = 1;
  const recByEl = new WeakMap(); // caption block element -> { id, last, speaker }
  const live = new Map(); // id -> { el, rec }
  let lastStatus = '';

  const send = (msg) => {
    try {
      chrome.runtime.sendMessage(msg).catch(() => {});
    } catch {
      // Extension was reloaded; this content script is orphaned.
      stop();
    }
  };

  const status = (s) => {
    if (s === lastStatus) return;
    lastStatus = s;
    send({ type: 'mvn-caption-status', status: s });
  };

  function findRegion() {
    return (
      document.querySelector('[role="region"][aria-label*="aption" i]') ||
      document.querySelector('.nMcdL')?.parentElement ||
      null
    );
  }

  function findItems(region) {
    let items = [...region.querySelectorAll('.nMcdL')];
    if (items.length) return items;
    // Generic: each caption block carries the speaker's avatar image.
    const imgs = [...region.querySelectorAll('img')];
    items = imgs.map((img) => {
      let el = img;
      while (
        el.parentElement &&
        el.parentElement !== region &&
        el.parentElement.querySelectorAll('img').length === 1
      ) {
        el = el.parentElement;
      }
      return el;
    });
    items = [...new Set(items)];
    return items.length ? items : [region];
  }

  function readItem(item) {
    const speakerEl = item.querySelector('.NWpY1d') || item.querySelector('span');
    const speaker = (speakerEl?.textContent || '').trim();
    let textEl = item.querySelector('.ygicle');
    if (!textEl) {
      const divs = [...item.querySelectorAll('div')].filter(
        (d) => !d.querySelector('img') && d.textContent.trim() && !d.contains(speakerEl)
      );
      textEl = divs[divs.length - 1];
    }
    let text = (textEl ? textEl.textContent : item.textContent) || '';
    if (!textEl && speaker && text.startsWith(speaker)) text = text.slice(speaker.length);
    return { speaker: speaker || 'Speaker', text: text.replace(/\s+/g, ' ').trim() };
  }

  function scan() {
    if (!capturing) return;
    const region = findRegion();
    if (!region) {
      status('no-captions');
      tryEnableCaptions();
      finalizeMissing(new Set());
      return;
    }
    status('listening');
    if (region !== observedRegion) {
      observer?.disconnect();
      observer = new MutationObserver(() => scheduleScan());
      observer.observe(region, { childList: true, subtree: true, characterData: true });
      observedRegion = region;
    }
    const present = new Set();
    for (const item of findItems(region)) {
      const { speaker, text } = readItem(item);
      if (!text) continue;
      let rec = recByEl.get(item);
      if (!rec) {
        rec = { id: 'c' + nextId++ + '-' + Date.now().toString(36), last: '' };
        recByEl.set(item, rec);
      }
      present.add(rec.id);
      live.set(rec.id, { el: item, rec });
      if (text !== rec.last || speaker !== rec.speaker) {
        rec.last = text;
        rec.speaker = speaker;
        send({ type: 'mvn-caption', id: rec.id, speaker, text, final: false });
      }
    }
    finalizeMissing(present);
  }

  function finalizeMissing(present) {
    for (const [id, { el, rec }] of live) {
      if (!present.has(id)) {
        // A removed block keeps its children, so read it one last time to catch words added just before removal.
        const { speaker, text } = readItem(el);
        if (text) rec.last = text;
        send({ type: 'mvn-caption', id, speaker: rec.speaker || speaker, text: rec.last, final: true });
        live.delete(id);
      }
    }
  }

  let scanQueued = false;
  function scheduleScan() {
    if (scanQueued) return;
    scanQueued = true;
    setTimeout(() => {
      scanQueued = false;
      scan();
    }, 250);
  }

  let lastEnableTry = 0;
  function tryEnableCaptions() {
    if (Date.now() - lastEnableTry < 5000) return;
    lastEnableTry = Date.now();
    const btn = [...document.querySelectorAll('button[aria-label]')].find((b) =>
      /turn on captions/i.test(b.getAttribute('aria-label'))
    );
    if (btn) btn.click();
  }

  function start() {
    if (capturing) return;
    capturing = true;
    lastStatus = '';
    tryEnableCaptions();
    scan();
    pollTimer = setInterval(scan, 1000);
  }

  function stop() {
    capturing = false;
    clearInterval(pollTimer);
    observer?.disconnect();
    observer = null;
    observedRegion = null;
    finalizeMissing(new Set());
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
