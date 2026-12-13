// Plex Media Server API, scoped to the features this client uses.
import { request, withQuery, identity } from './client.js';

const SUPPORTED_HUB_TYPES = { movie: 1, show: 1, episode: 1, season: 1, mixed: 1, clip: 1 };

export class Server {
  constructor({ uri, token, name, id }) {
    this.uri = uri;
    this.token = token;
    this.name = name;
    this.id = id;
    this.cache = new Map();
  }

  async get(path, params, { maxAge = 0 } = {}) {
    const key = withQuery(path, params);
    if (maxAge) {
      const hit = this.cache.get(key);
      if (hit && Date.now() - hit.t < maxAge) return hit.data;
    }
    const json = await request(this.uri + path, { token: this.token, params });
    const data = json.MediaContainer || json;
    if (maxAge) this.cache.set(key, { t: Date.now(), data });
    return data;
  }

  invalidate() {
    this.cache.clear();
  }

  // Posters/backdrops resized (and optionally blurred) by the server, so the TV
  // only ever downloads and decodes pixels it actually shows.
  image(path, width, height, { blur = 0, quality = 85, format = 'jpeg' } = {}) {
    if (!path) return '';
    return withQuery(this.uri + '/photo/:/transcode', {
      width, height, minSize: 1, upscale: 1, blur: blur || undefined,
      quality, format, url: path, 'X-Plex-Token': this.token,
    });
  }

  url(path, params) {
    return withQuery(this.uri + path, Object.assign({ 'X-Plex-Token': this.token }, params));
  }

  async sections() {
    const mc = await this.get('/library/sections', null, { maxAge: 300000 });
    return (mc.Directory || []).filter(d => d.type === 'movie' || d.type === 'show');
  }

  // Every library as the server reports it right now (never cached): `refreshing` is true
  // while a scan runs, and `scannedAt` moves when one ends.
  async sectionStates() {
    const mc = await this.get('/library/sections');
    return mc.Directory || [];
  }

  // Start "Scan Library Files" for one library. The request returns at once; the scan
  // runs on the server.
  scanSection(sectionId) {
    return request(this.uri + '/library/sections/' + sectionId + '/refresh', { token: this.token, raw: true });
  }

  async hubs() {
    // Home shows attributes, Image (clear logos) and UltraBlurColors only. The child elements
    // left out here were three quarters of the response (84 KB down to 21 KB). The player and
    // the detail screen load the item's own metadata; a detail page opened from Home fills
    // its genre/cast and file lines from that, a moment after the rest.
    const mc = await this.get('/hubs', {
      count: 24, includeExternalMedia: 0,
      excludeElements: 'Media,Role,Director,Writer,Genre,Country,Collection',
    });
    return (mc.Hub || []).filter(h => h.size > 0 && SUPPORTED_HUB_TYPES[h.type] && h.Metadata);
  }

  async sectionHubs(sectionId) {
    const mc = await this.get('/hubs/sections/' + sectionId, { count: 24 });
    return (mc.Hub || []).filter(h => h.size > 0 && SUPPORTED_HUB_TYPES[h.type] && h.Metadata);
  }

  // filters: extra Plex filter params, e.g. { unwatched: 1 } or { actor: 123 }.
  async items(sectionId, start, size, { sort = 'titleSort', type, filters } = {}) {
    const mc = await this.get('/library/sections/' + sectionId + '/all', Object.assign({
      sort, type,
      'X-Plex-Container-Start': start,
      'X-Plex-Container-Size': size,
      excludeFields: 'summary,tagline',
    }, filters));
    return { total: mc.totalSize != null ? mc.totalSize : mc.size, items: mc.Metadata || [] };
  }

  async metadata(ratingKey) {
    const mc = await this.get('/library/metadata/' + ratingKey, { includeOnDeck: 1, includeExtras: 0, includeMarkers: 1 });
    const item = (mc.Metadata || [])[0];
    if (item && mc.OnDeck && mc.OnDeck.Metadata) item.onDeck = mc.OnDeck.Metadata[0];
    return item;
  }

  // maxAge (ms): reuse an answer this recent instead of asking again; 0 always asks.
  async children(ratingKey, { maxAge = 0 } = {}) {
    const mc = await this.get('/library/metadata/' + ratingKey + '/children', { excludeAllLeaves: 1 }, { maxAge });
    // A copy: with maxAge every caller would otherwise get the one cached list, and a caller
    // that pops from or sorts its list would change it for the next.
    return (mc.Metadata || []).slice();
  }

  // "More like this" and similar rows for a movie or show.
  async related(ratingKey) {
    const mc = await this.get('/hubs/metadata/' + ratingKey + '/related', { count: 16 }, { maxAge: 300000 });
    return (mc.Hub || []).filter(h => h.size > 0 && SUPPORTED_HUB_TYPES[h.type] && h.Metadata);
  }

  // Ask the server's subtitle agent (OpenSubtitles) what it can find for this item.
  // language is ISO 639-1 ("en"). Results are Stream objects with a key to download.
  async searchSubtitles(ratingKey, { language = 'en', hearingImpaired = 0, forced = 0 } = {}) {
    const json = await request(this.uri + '/library/metadata/' + ratingKey + '/subtitles', {
      token: this.token, params: { language, hearingImpaired, forced }, timeout: 30000,
    });
    return (json.MediaContainer || json).Stream || [];
  }

  // Have the server download one search result. It is saved with the item's metadata and
  // shows up as an external subtitle stream a moment later (the request returns first).
  downloadSubtitle(ratingKey, result, language) {
    return request(this.uri + '/library/metadata/' + ratingKey + '/subtitles', {
      method: 'PUT', token: this.token, timeout: 30000, raw: true,
      params: {
        key: result.key, codec: result.codec,
        language: result.languageCode || language,
        hearingImpaired: result.hearingImpaired ? 1 : 0,
        forced: result.forced ? 1 : 0,
        providerTitle: result.providerTitle,
      },
    });
  }

  async search(q) {
    const mc = await this.get('/hubs/search', { query: q, limit: 30, includeCollections: 0 });
    return (mc.Hub || []).filter(h => h.size > 0 && SUPPORTED_HUB_TYPES[h.type] && h.Metadata);
  }

  timeline(params) {
    return request(this.uri + '/:/timeline', { token: this.token, params, timeout: 8000 }).catch(() => {});
  }

  scrobble(ratingKey) {
    return request(this.uri + '/:/scrobble', {
      token: this.token, params: { identifier: 'com.plexapp.plugins.library', key: ratingKey },
    });
  }

  unscrobble(ratingKey) {
    return request(this.uri + '/:/unscrobble', {
      token: this.token, params: { identifier: 'com.plexapp.plugins.library', key: ratingKey },
    });
  }

  // HLS URL for content the TV can't direct play. Video is passed through when
  // possible; only the audio (e.g. DTS) or container gets converted.
  // maxBitrate: a cap below the file's peak makes PMS re-encode the video to fit, which a
  // remux-only server refuses (4K remuxes peak well above 100 Mbps), so on the LAN keep it out of the way.
  // protocol 'dash' is for the Media Source Extensions player (playback speed): fragmented
  // MP4 with the video copied and the audio as stereo AAC, the combination the YouTube app
  // feeds the same pipeline. The Samsung profile has no DASH target, so one is added.
  transcodeUrl(item, { session, protocol = 'hls', offsetMs = 0, mediaIndex = 0, maxBitrate = 1000000, resolution = '3840x2160', audioStreamID, subtitleStreamID } = {}) {
    const dash = protocol === 'dash';
    const extra = (dash ? [
      'add-transcode-target(type=videoProfile&context=streaming&protocol=dash&container=mp4&videoCodec=h264,hevc&audioCodec=aac)',
      'add-limitation(scope=videoAudioCodec&scopeName=aac&type=upperBound&name=audio.channels&value=2)',
    ] : [
      // The generic profile already has an HLS target, so add-transcode-target is rejected
      // ("video transcode target already exists") and HEVC could never be remuxed. Append instead.
      'append-transcode-target-codec(type=videoProfile&context=streaming&protocol=hls&videoCodec=hevc)',
      'add-direct-play-profile(type=videoProfile&container=mp4,mkv&videoCodec=h264,hevc&audioCodec=aac,ac3,eac3)',
    ]).join('+');
    return withQuery(this.uri + '/video/:/transcode/universal/start.' + (dash ? 'mpd' : 'm3u8'), Object.assign({}, identity(), {
      path: '/library/metadata/' + item.ratingKey,
      mediaIndex, partIndex: 0,
      protocol, fastSeek: 1,
      directPlay: 0, directStream: 1, directStreamAudio: 1,
      offset: Math.floor(offsetMs / 1000),
      videoQuality: 100, videoResolution: resolution, maxVideoBitrate: maxBitrate,
      subtitles: subtitleStreamID ? 'burn' : 'none', subtitleSize: 100,
      // The mix down to stereo is scaled so that it can never clip, which makes it clearly
      // quieter than the 5.1 track. 150 lets the server keep 5 dB more of the level (read from
      // the converter's arguments on the real server: 100 -> 0 dB, 200 -> 10 dB).
      audioBoost: dash ? 150 : 100, location: 'lan', copyts: 1,
      session, 'X-Plex-Session-Identifier': session,
      'X-Plex-Client-Profile-Extra': extra,
      'X-Plex-Token': this.token,
    }));
  }

  // Selected audio/subtitle streams are stored per part on the server.
  selectStreams(partId, { audioStreamID, subtitleStreamID }) {
    return request(this.uri + '/library/parts/' + partId, {
      method: 'PUT', token: this.token,
      params: { audioStreamID, subtitleStreamID, allParts: 1 },
    }).catch(() => {});
  }

  stopTranscode(session) {
    return request(this.uri + '/video/:/transcode/universal/stop', {
      token: this.token, params: { session }, timeout: 5000,
    }).catch(() => {});
  }
}
