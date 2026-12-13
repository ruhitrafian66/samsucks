// Video backend: Samsung AVPlay (hardware decode, plays straight to the video
// plane under the web layer) on the TV, <video> in a desktop browser.
//
// listener: { onTime(ms), onBuffering(bool), onEnd(), onError(msg), onSubtitle(text, durationMs) }

function avplayBackend(container, listener) {
  const av = webapis.avplay;
  const obj = document.createElement('object');
  obj.type = 'application/avplayer';
  obj.className = 'av-object';
  container.appendChild(obj);
  let opened = false;
  let buffered = null;   // percent from the last buffering callback; null when not buffering

  const api = {
    // startMs: where playback should begin. Returns whether AVPlay accepted it.
    open(url, { uhd = false, startMs = 0 } = {}) {
      api.close();
      av.open(url);
      opened = true;
      av.setDisplayRect(0, 0, 1920, 1080);
      av.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX');
      if (uhd) {
        try { av.setStreamingProperty('SET_MODE_4K', 'TRUE'); } catch (e) { /* not a UHD panel */ }
      }
      av.setListener({
        onbufferingstart: () => { buffered = 0; listener.onBuffering(true); },
        onbufferingprogress: percent => { buffered = Number(percent); },
        onbufferingcomplete: () => { buffered = null; listener.onBuffering(false); },
        oncurrentplaytime: ms => listener.onTime(ms),
        onstreamcompleted: () => listener.onEnd(),
        onerror: e => listener.onError(String(e)),
        onevent: () => {},
        onsubtitlechange: (duration, text) => listener.onSubtitle(text, Number(duration)),
        ondrmevent: () => {},
      });
      // A seekTo() in IDLE sets AVPlay's start position, so prepare fills the buffer once,
      // there, instead of at 0:00 and again after a seek. It comes last: Samsung allows no
      // other call until a seekTo() is over, and its guide follows this one with prepare only.
      // No callbacks are passed, because in IDLE none may come.
      if (startMs > 0) {
        try { av.seekTo(Math.floor(startMs)); return true; } catch (e) { /* the caller seeks after prepare instead */ }
      }
      return false;
    },
    prepare() {
      return new Promise((resolve, reject) => av.prepareAsync(resolve, e => reject(new Error(String(e && e.name || e)))));
    },
    play() { av.play(); },
    pause() { av.pause(); },
    seek(ms) {
      return new Promise((resolve, reject) => av.seekTo(Math.max(0, Math.floor(ms)), resolve, e => reject(new Error(String(e && e.name || e)))));
    },
    time() {
      try { return av.getCurrentTime(); } catch (e) { return 0; }
    },
    state() {
      try { return av.getState(); } catch (e) { return 'NONE'; }
    },
    // AVPlay can't list its tracks in every state (after prepareAsync, not before it is
    // playing), so `ready` says whether this is the real list or just nothing yet.
    tracks() {
      let info = [];
      try { info = av.getTotalTrackInfo() || []; } catch (e) {}
      return {
        ready: info.length > 0,
        audio: info.filter(t => t.type === 'AUDIO').map(t => t.index),
        text: info.filter(t => t.type === 'TEXT').map(t => t.index),
      };
    },
    // Index of the audio track playing now, or null when AVPlay won't say.
    currentAudio() {
      try {
        const cur = (av.getCurrentStreamInfo() || []).filter(s => s.type === 'AUDIO')[0];
        return cur && cur.index >= 0 ? cur.index : null;
      } catch (e) { return null; }
    },
    // Only works while playing: in READY, AVPlay switches tracks for Smooth Streaming only.
    selectAudio(avIndex) {
      try { av.setSelectTrack('AUDIO', avIndex); return true; } catch (e) { return false; }
    },
    selectText(avIndex) {
      try {
        if (avIndex == null) { av.setSilentSubtitle(true); return true; }
        av.setSelectTrack('TEXT', avIndex);
        av.setSilentSubtitle(false);
        return true;
      } catch (e) { return false; }
    },
    // What AVPlay itself reports about the stream it is decoding, for the stats overlay.
    // Every part is optional: AVPlay answers these only in some states and for some streams.
    stats() {
      const out = { backend: 'AVPlay', state: api.state(), buffering: buffered };
      try {
        (av.getCurrentStreamInfo() || []).forEach(s => {
          if (s.type !== 'VIDEO' && s.type !== 'AUDIO') return;
          let info = null;
          try { info = JSON.parse(s.extra_info); } catch (e) {}
          if (info) out[s.type === 'VIDEO' ? 'video' : 'audio'] = info;
        });
      } catch (e) {}
      try { out.bandwidth = av.getStreamingProperty('CURRENT_BANDWIDTH'); } catch (e) {}
      return out;
    },
    canRate() { return false; },
    setRate(r) { return r === 1; },
    suspend() { try { av.suspend(); } catch (e) {} },
    restore() { try { av.restore(); } catch (e) {} },
    close() {
      if (!opened) return;
      opened = false;
      try { av.stop(); } catch (e) {}
      try { av.close(); } catch (e) {}
    },
    destroy() {
      api.close();
      if (obj.parentNode) obj.parentNode.removeChild(obj);
    },
  };
  return api;
}

function videoBackend(container, listener) {
  const v = document.createElement('video');
  v.className = 'av-object';
  container.appendChild(v);
  v.addEventListener('timeupdate', () => listener.onTime(v.currentTime * 1000));
  v.addEventListener('waiting', () => listener.onBuffering(true));
  v.addEventListener('playing', () => listener.onBuffering(false));
  v.addEventListener('ended', () => listener.onEnd());
  v.addEventListener('error', () => listener.onError('video error ' + (v.error && v.error.code)));
  return {
    open(url) { v.src = url; return false; },   // no start position here: the caller seeks after prepare
    prepare() {
      return new Promise((resolve, reject) => {
        v.addEventListener('loadedmetadata', resolve, { once: true });
        v.addEventListener('error', () => reject(new Error('load failed')), { once: true });
        v.load();
      });
    },
    play() { v.play(); },
    pause() { v.pause(); },
    seek(ms) { v.currentTime = ms / 1000; return Promise.resolve(); },
    time() { return v.currentTime * 1000; },
    state() { return v.paused ? 'PAUSED' : 'PLAYING'; },
    tracks() { return { ready: true, audio: [], text: [] }; },
    currentAudio() { return null; },
    selectAudio() { return false; },
    selectText(avIndex) { return avIndex == null; },   // nothing to silence; no tracks to pick
    stats() {
      const out = { backend: '<video>', state: v.paused ? 'PAUSED' : 'PLAYING', buffering: null };
      if (v.videoWidth) out.video = { Width: v.videoWidth, Height: v.videoHeight };
      for (let i = 0; i < v.buffered.length; i++) {
        if (v.buffered.start(i) <= v.currentTime && v.buffered.end(i) >= v.currentTime) out.aheadMs = (v.buffered.end(i) - v.currentTime) * 1000;
      }
      if (v.getVideoPlaybackQuality) {
        const q = v.getVideoPlaybackQuality();
        out.frames = { dropped: q.droppedVideoFrames, total: q.totalVideoFrames };
      }
      return out;
    },
    canRate() { return false; },   // with a URL as its source, the TV plays any other speed without sound
    setRate(r) { return r === 1; },
    suspend() {},
    restore() {},
    close() { v.removeAttribute('src'); v.load(); },
    destroy() { v.removeAttribute('src'); if (v.parentNode) v.parentNode.removeChild(v); },
  };
}

// Media Source Extensions backend: the route the YouTube TV app takes, and the only one on
// this TV where a playback speed other than 1 is expected to keep its sound. The app fetches
// the segments of a Plex DASH stream itself (fragmented MP4, video copied, audio AAC), hands
// them to a <video> through SourceBuffers and sets playbackRate. A <video> that is given a
// URL goes through another pipeline of the TV, and that one is silent at any speed but 1.
//
// What the Plex server sends (read from the real server, PMS 1.43.5): a static manifest for
// the whole file, one video and one audio representation, segments numbered from 0 at 5 s
// each, timestamps in file time. A request for a segment away from where the server's
// converter is makes it start again there, so a seek is just another segment number.
const MSE_AHEAD_S = 20;     // stop fetching when this much lies ahead of the picture
// Removing video also removes every later frame up to the next key frame, so the cut must
// stay further behind the picture than a group of pictures is long (about 10 s at most).
const MSE_BEHIND_S = 30;    // keep this much behind the picture; older data is removed
const MSE_BEHIND_FULL_S = 12;   // the same, when the buffer is full
const MSE_EMPTY_TRIES = 20; // an empty answer means the converter is not there yet

function isoSeconds(text) {
  const m = /^PT(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?$/.exec(text || '');
  return m ? (Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0) : 0;
}

// The parts of a Plex DASH manifest this backend uses. Throws when it has another shape.
export function parseManifest(text, manifestUrl) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const mpd = doc.getElementsByTagName('MPD')[0];
  if (!mpd) throw new Error('the server sent no DASH manifest');
  const token = (/[?&]X-Plex-Token=([^&]+)/.exec(manifestUrl) || [])[1];
  const period = doc.getElementsByTagName('Period')[0];
  const out = {
    duration: isoSeconds(mpd.getAttribute('mediaPresentationDuration') || (period && period.getAttribute('duration'))),
    tracks: [],
  };
  const sets = doc.getElementsByTagName('AdaptationSet');
  for (let i = 0; i < sets.length; i++) {
    const tpl = sets[i].getElementsByTagName('SegmentTemplate')[0];
    const rep = sets[i].getElementsByTagName('Representation')[0];
    if (!tpl || !rep) continue;
    const address = pattern => {
      const u = new URL(pattern.replace('$RepresentationID$', rep.getAttribute('id')), manifestUrl).href;
      return token ? u + (u.indexOf('?') < 0 ? '?' : '&') + 'X-Plex-Token=' + token : u;
    };
    out.tracks.push({
      type: rep.getAttribute('mimeType') + '; codecs="' + rep.getAttribute('codecs') + '"',
      init: address(tpl.getAttribute('initialization')),
      media: address(tpl.getAttribute('media')),
      first: Number(tpl.getAttribute('startNumber')) || 0,
      segment: Number(tpl.getAttribute('duration')) / (Number(tpl.getAttribute('timescale')) || 1),
    });
  }
  if (!out.tracks.length || !out.tracks[0].segment) throw new Error('the DASH manifest has no segment list');
  return out;
}

function mseBackend(container, listener) {
  const v = document.createElement('video');
  v.className = 'av-object';
  container.appendChild(v);
  let live = false;       // false once closed: a dying <video> still fires events
  let source = null;
  let objectUrl = '';
  let manifestUrl = '';
  let startS = 0;
  let info = null;        // the parsed manifest
  let tracks = [];        // info.tracks, each with its SourceBuffer
  let gen = 0;            // raised by every seek and close; a loader of an older one stops
  let next = 0;           // number of the segment to fetch next
  let fetching = null;    // AbortController of the requests in flight
  let rate = 1;
  let quotaHits = 0;

  const on = (name, fn) => v.addEventListener(name, () => { if (live) fn(); });
  on('timeupdate', () => listener.onTime(v.currentTime * 1000));
  on('waiting', () => listener.onBuffering(true));
  on('playing', () => { keepRate(); listener.onBuffering(false); });
  on('seeked', keepRate);
  on('ended', () => listener.onEnd());
  on('error', () => listener.onError('video error ' + (v.error && (v.error.code + ' ' + (v.error.message || '')))));

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  // Some pipelines fall back to speed 1 after a seek or a stall; ask again.
  function keepRate() {
    if (v.playbackRate !== rate) v.playbackRate = rate;
  }

  function rangeAt(t) {
    const b = v.buffered;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.05 && b.end(i) > t) return [b.start(i), b.end(i)];
    return null;
  }

  function aheadS() {
    const r = rangeAt(v.currentTime);
    return r ? r[1] - v.currentTime : 0;
  }

  // Segments begin on a key frame, not on the second asked for. When the picture stands
  // just before the data, move it onto the data.
  function closeGap() {
    if (rangeAt(v.currentTime)) return;
    const b = v.buffered;
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) > v.currentTime && b.start(i) - v.currentTime < 30) { v.currentTime = b.start(i) + 0.01; return; }
    }
  }

  function idle(sb) {
    return sb.updating ? new Promise(resolve => sb.addEventListener('updateend', resolve, { once: true })) : Promise.resolve();
  }

  async function remove(sb, from, to) {
    await idle(sb);
    if (to <= from) return;
    sb.remove(from, to);
    await idle(sb);
  }

  async function trim(behind) {
    const upTo = v.currentTime - behind;
    for (const t of tracks) {
      const b = t.sb.buffered;
      if (b.length && b.start(0) < upTo - 5) await remove(t.sb, 0, upTo);
    }
  }

  // Append one segment. A full buffer is not an error: drop what is behind the picture,
  // wait for playback to use some up, and try again.
  async function append(sb, data, g) {
    for (;;) {
      await idle(sb);
      if (g !== gen) return;
      try {
        sb.appendBuffer(data);
        await idle(sb);
        return;
      } catch (e) {
        if (e.name !== 'QuotaExceededError') throw e;
        quotaHits++;
        await trim(MSE_BEHIND_FULL_S);
        await sleep(1000);
      }
    }
  }

  async function fetchSegment(t, n, g) {
    const url = t.media.replace('$Number$', n);
    for (let attempt = 0; attempt < MSE_EMPTY_TRIES; attempt++) {
      const res = await fetch(url, { signal: fetching.signal });
      if (res.status === 404 && n >= count() - 2) return null;   // the file was a little shorter than the manifest said
      if (!res.ok) throw new Error('segment ' + n + ': HTTP ' + res.status);
      const data = await res.arrayBuffer();
      if (data.byteLength || g !== gen) return data;
      await sleep(500);
    }
    if (n >= count() - 2) return null;
    throw new Error('segment ' + n + ' stayed empty');
  }

  function count() {
    return Math.ceil(info.duration / info.tracks[0].segment);
  }

  function finish() {
    try { if (source.readyState === 'open') source.endOfStream(); } catch (e) {}
  }

  // The loader: keeps MSE_AHEAD_S of data in front of the picture until the file ends,
  // a seek or a close replaces it. onFirst runs once the first segment is in.
  async function pump(g, onFirst) {
    try {
      while (g === gen) {
        if (next >= count()) { await Promise.all(tracks.map(t => idle(t.sb))); if (g === gen) finish(); break; }
        if (!onFirst && aheadS() > MSE_AHEAD_S) { await sleep(500); continue; }
        const n = next;
        const parts = await Promise.all(tracks.map(t => fetchSegment(t, n, g)));
        if (g !== gen) return;
        if (parts.some(p => !p)) { next = count(); continue; }
        for (let i = 0; i < tracks.length; i++) {
          await append(tracks[i].sb, parts[i], g);
          if (g !== gen) return;
        }
        next = n + 1;
        closeGap();
        if (onFirst) { onFirst(); onFirst = null; }
        await trim(MSE_BEHIND_S);
      }
    } catch (e) {
      if (g !== gen || e.name === 'AbortError') return;
      if (onFirst) onFirst(e); else if (live) listener.onError(e.message || String(e));
    }
  }

  // Start loading at t seconds; resolves when the first segment there is in the buffer.
  function loadFrom(t, g) {
    next = Math.max(0, Math.min(count() - 1, Math.floor(t / info.tracks[0].segment)));
    fetching = typeof AbortController !== 'undefined' ? new AbortController() : { signal: undefined, abort() {} };
    return new Promise((resolve, reject) => pump(g, e => (e ? reject(e) : resolve())));
  }

  const api = {
    // The stream is opened in prepare(); it starts at startMs by itself.
    open(url, { startMs = 0 } = {}) {
      api.close();
      live = true;
      manifestUrl = url;
      startS = startMs / 1000;
      return false;
    },
    async prepare() {
      const g = ++gen;
      if (typeof MediaSource === 'undefined') throw new Error('this device has no Media Source Extensions');
      const res = await fetch(manifestUrl);
      if (!res.ok) throw new Error('DASH manifest: HTTP ' + res.status);
      info = parseManifest(await res.text(), manifestUrl);
      if (g !== gen) return;
      info.tracks.forEach(t => {
        if (!MediaSource.isTypeSupported(t.type)) throw new Error('this device cannot play ' + t.type + ' through Media Source Extensions');
      });
      source = new MediaSource();
      objectUrl = URL.createObjectURL(source);
      v.src = objectUrl;
      await new Promise((resolve, reject) => {
        source.addEventListener('sourceopen', resolve, { once: true });
        v.addEventListener('error', () => reject(new Error('the video element refused the media source')), { once: true });
      });
      if (g !== gen) return;
      if (info.duration) source.duration = info.duration;
      tracks = info.tracks.map(t => Object.assign({ sb: source.addSourceBuffer(t.type) }, t));
      v.currentTime = startS;
      await loadFrom(startS, g);
    },
    play() {
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
      keepRate();
    },
    pause() { v.pause(); },
    // Inside the buffer the <video> seeks by itself. Outside it, everything loaded is
    // dropped and loading starts again at the segment that holds the target.
    async seek(ms) {
      const t = ms / 1000;
      if (rangeAt(t)) { v.currentTime = t; return; }
      const g = ++gen;
      if (fetching) fetching.abort();
      for (const tr of tracks) {
        await idle(tr.sb);
        if (g !== gen) return;
        try { if (source.readyState === 'open') tr.sb.abort(); } catch (e) {}
        await remove(tr.sb, 0, info.duration || 1e9);
        if (g !== gen) return;
      }
      v.currentTime = t;
      await loadFrom(t, g);
    },
    time() { return v.currentTime * 1000; },
    state() { return v.paused ? 'PAUSED' : 'PLAYING'; },
    tracks() { return { ready: true, audio: [], text: [] }; },
    currentAudio() { return null; },
    selectAudio() { return false; },
    selectText(avIndex) { return avIndex == null; },
    canRate() { return true; },
    setRate(r) {
      rate = r;
      // Pitch correction is the default; the prefixed name is the one Chromium 76 knows.
      try { v.preservesPitch = true; v.webkitPreservesPitch = true; } catch (e) {}
      v.playbackRate = r;
      return v.playbackRate === r;
    },
    stats() {
      const out = { backend: 'MSE', state: v.paused ? 'PAUSED' : 'PLAYING', buffering: null, rate: v.playbackRate };
      if (v.videoWidth) out.video = { Width: v.videoWidth, Height: v.videoHeight };
      if (rangeAt(v.currentTime)) out.aheadMs = aheadS() * 1000;
      if (v.getVideoPlaybackQuality) {
        const q = v.getVideoPlaybackQuality();
        out.frames = { dropped: q.droppedVideoFrames, total: q.totalVideoFrames };
      }
      if (quotaHits) out.quotaHits = quotaHits;
      return out;
    },
    suspend() {},
    restore() {},
    close() {
      gen++;
      if (fetching) fetching.abort();
      if (!live) return;
      live = false;
      tracks = [];
      try { v.pause(); } catch (e) {}
      v.removeAttribute('src');
      v.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = '';
      source = null;
    },
    destroy() {
      api.close();
      if (v.parentNode) v.parentNode.removeChild(v);
    },
  };
  return api;
}

// kind 'mse' is the backend for a playback speed other than 1; anything else gives the
// device's normal player.
export function createPlayer(container, listener, kind) {
  if (kind === 'mse') return mseBackend(container, listener);
  if (typeof webapis !== 'undefined' && webapis.avplay) return avplayBackend(container, listener);
  return videoBackend(container, listener);
}
