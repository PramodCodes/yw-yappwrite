// Gets a tab's audio for AI transcription.
//
// The quiet way is chrome.tabCapture, but Chrome only allows it after you "invoke" the extension on
// that tab: clicking its toolbar icon or pressing its shortcut there. A side panel opened earlier, or
// the pop-out window, often doesn't count. Then this falls back to Chrome's own "Share a tab" picker,
// which works from any extension page as long as you tick "Also share tab audio".

import * as dlog from './log.js';

/**
 * Returns { stream, muted, via }:
 *  - stream: a MediaStream with the tab's audio track
 *  - muted: true when Chrome muted the tab for capture (tabCapture), so the caller must play it back
 *  - via: 'tabCapture' | 'picker'
 */
export async function captureTabAudio(tabId, onStatus) {
  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
      video: false,
    });
    dlog.info('capture', 'tab audio via tabCapture');
    return { stream, muted: true, via: 'tabCapture' };
  } catch (e) {
    dlog.warn('capture', 'tabCapture not allowed here, asking with the Share-a-tab picker', { reason: e.message });
  }

  onStatus?.('picker');
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser' },
      audio: { suppressLocalAudioPlayback: false },
      preferCurrentTab: false,
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
      systemAudio: 'exclude',
      monitorTypeSurfaces: 'exclude',
    });
  } catch (e) {
    const cancelled = e.name === 'NotAllowedError' || e.name === 'AbortError';
    throw new Error(
      cancelled
        ? 'Tab sharing was cancelled. Press Start again and pick the tab to listen to, with "Also share tab audio" on. Or click the extension icon while on that tab first, then no picker is needed.'
        : `Chrome could not share the tab (${e.message}). Click the extension icon while on that tab, then press Start again.`
    );
  }
  // Only the sound is needed.
  stream.getVideoTracks().forEach((t) => t.stop());
  if (!stream.getAudioTracks().length) {
    throw new Error('That tab was shared without its sound. Press Start again and turn on "Also share tab audio" in Chrome\'s picker.');
  }
  dlog.info('capture', 'tab audio via the Share-a-tab picker', { track: stream.getAudioTracks()[0].label });
  return { stream: new MediaStream(stream.getAudioTracks()), muted: false, via: 'picker' };
}

/** Calls onEnd once when the shared audio stops (for example Chrome's "Stop sharing" button). */
export function watchEnd(stream, onEnd) {
  let done = false;
  for (const t of stream.getAudioTracks()) {
    t.addEventListener('ended', () => {
      if (done) return;
      done = true;
      onEnd();
    });
  }
}
