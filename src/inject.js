// Runs in the page's own JavaScript world at document_start, before any YouTube code.
// YouTube delivers its video ads as data inside the player response (adPlacements, playerAds,
// adSlots...). Removing those fields before the player reads them means the ad never starts.
(() => {
  'use strict';
  if (window.__ytCleanInstalled) return;
  window.__ytCleanInstalled = true;

  const AD_KEYS = ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams'];

  const report = (count) => {
    try {
      window.dispatchEvent(new CustomEvent('ytclean:pruned', { detail: count }));
    } catch {}
  };

  // Remove ad fields from one player-response-like object; returns how many ad breaks were removed.
  function pruneOne(obj) {
    if (!obj || typeof obj !== 'object') return 0;
    let found = false;
    let count = Array.isArray(obj.adPlacements) ? obj.adPlacements.length : 0;
    for (const key of AD_KEYS) {
      if (key in obj) {
        found = true;
        try { delete obj[key]; } catch { try { obj[key] = undefined; } catch {} }
      }
    }
    return found ? Math.max(count, 1) : 0;
  }

  // ---- exclusions ----------------------------------------------------------------------------
  // content.js mirrors the excluded-page list into the site's localStorage, which this world can
  // read synchronously, even before the first inline script runs.
  const LS_KEY = '__ytclean_excluded';
  let cachedRaw = null;
  let cachedList = [];
  function excludedList() {
    let raw = null;
    try { raw = localStorage.getItem(LS_KEY); } catch {}
    if (raw !== cachedRaw) {
      cachedRaw = raw;
      try { cachedList = JSON.parse(raw || '[]'); } catch { cachedList = []; }
      if (!Array.isArray(cachedList)) cachedList = [];
    }
    return cachedList;
  }

  // Same rules as src/pagekey.js.
  function pageKey(href) {
    let u;
    try { u = new URL(href); } catch { return null; }
    const v = u.searchParams.get('v');
    if (u.pathname === '/watch' && v) return 'video:' + v;
    const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/);
    if (m) return 'video:' + m[1];
    return 'page:' + u.hostname.replace(/^(www|m)\./, '') + u.pathname.replace(/\/+$/, '');
  }

  // A response that names its video is judged by that video (during in-site navigation the
  // address bar may still show the previous one); anything else by the current address.
  function isExcluded(playerResponse) {
    const list = excludedList();
    if (!list.length) return false;
    const id = playerResponse && playerResponse.videoDetails && playerResponse.videoDetails.videoId;
    if (id) return list.includes('video:' + id);
    return list.includes(pageKey(location.href));
  }

  // Handles the shapes YouTube uses: a bare player response, { playerResponse }, or an array of those.
  function prune(data) {
    if (!data || typeof data !== 'object') return data;
    let removed = 0;
    const one = (p) => { if (p && typeof p === 'object' && !isExcluded(p)) removed += pruneOne(p); };
    const visit = (o) => {
      if (!o || typeof o !== 'object') return;
      one(o);
      one(o.playerResponse);
      if (o.response) one(o.response.playerResponse);
    };
    if (Array.isArray(data)) data.forEach(visit);
    else visit(data);
    if (removed) report(removed);
    return data;
  }

  // 1) The first page load: YouTube writes `var ytInitialPlayerResponse = {...}` in an inline script.
  let initialPlayerResponse;
  try {
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      get: () => initialPlayerResponse,
      set: (value) => { initialPlayerResponse = prune(value); },
    });
  } catch {}

  // 2) Navigation inside the site: player responses arrive through fetch/XHR and are parsed
  //    with JSON.parse or Response.json. A Proxy keeps the functions looking native to the page.
  const looksRelevant = (r) =>
    r && typeof r === 'object' &&
    (Array.isArray(r) || 'adPlacements' in r || 'playerAds' in r || 'adSlots' in r ||
     'playerResponse' in r || 'response' in r);

  JSON.parse = new Proxy(JSON.parse, {
    apply(target, thisArg, args) {
      const result = Reflect.apply(target, thisArg, args);
      try { if (looksRelevant(result)) prune(result); } catch {}
      return result;
    },
  });

  if (window.Response && Response.prototype.json) {
    Response.prototype.json = new Proxy(Response.prototype.json, {
      apply(target, thisArg, args) {
        return Reflect.apply(target, thisArg, args).then((result) => {
          try { if (looksRelevant(result)) prune(result); } catch {}
          return result;
        });
      },
    });
  }
})();
