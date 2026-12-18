// Isolated world. Second line of defence: if an ad still starts (for example one stitched in
// server-side), mute it, fast-forward it, and press "Skip". Also removes YouTube's
// anti-adblock popup, keeps the counters, and applies the excluded-pages list.
// Needs src/pagekey.js loaded first.
(() => {
  'use strict';
  if (window.__ytCleanContent) return;
  window.__ytCleanContent = true;

  const isTop = window === window.top;
  const SKIP_BUTTONS = [
    '.ytp-skip-ad-button',
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-slot button',
    '.ytp-ad-overlay-close-button',
  ].join(',');

  const send = (msg) => { try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch {} };

  // ---- exclusions ----------------------------------------------------------------------------
  const LS_KEY = '__ytclean_excluded';
  let excludedKeys = [];
  try { excludedKeys = JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch {}

  function setExcluded(entries) {
    excludedKeys = (entries || []).map((e) => e.key);
    // Mirror for src/inject.js, which can only read synchronously from the page's storage.
    try { localStorage.setItem(LS_KEY, JSON.stringify(excludedKeys)); } catch {}
    applyState();
  }

  const currentKey = () => ytCleanPageKey(location.href);
  const pageExcluded = () => excludedKeys.includes(currentKey());

  // ---- counters ------------------------------------------------------------------------------
  let pageCount = 0;   // ads blocked on the page currently shown
  let pending = 0;     // not yet added to the all-time total
  let flushTimer = null;
  let lastReported = null;

  function reportPage() {
    if (!isTop) return;
    const excluded = pageExcluded();
    const state = pageCount + '|' + excluded;
    if (state === lastReported) return;
    lastReported = state;
    send({ type: 'page', count: pageCount, excluded });
  }

  function count(n) {
    pageCount += n;
    pending += n;
    if (!isTop) {
      // An embedded player: let the top frame's counter know as well.
      try { window.top.postMessage({ ytclean: 'count', n }, '*'); } catch {}
    }
    reportPage();
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      const total = pending;
      pending = 0;
      send({ type: 'blocked', count: total });
    }, 1000);
  }

  window.addEventListener('ytclean:pruned', (e) => {
    const n = Number(e.detail);
    if (Number.isFinite(n) && n > 0) count(Math.min(n, 20));
  });

  // In-site navigation: a new page starts, so its counter starts from zero.
  document.addEventListener('yt-navigate-start', () => {
    pageCount = 0;
    reportPage();
  });

  // ---- page state --------------------------------------------------------------------------
  let lastExcluded = null;
  function applyState() {
    const excluded = pageExcluded();
    if (excluded === lastExcluded) return;
    lastExcluded = excluded;
    // styles.css hides nothing while this attribute is on the page.
    document.documentElement.toggleAttribute('data-ytclean-off', excluded);
    if (excluded) restoreVideo();
    reportPage();
  }

  // ---- ad skipper --------------------------------------------------------------------------
  let adActive = false;
  let saved = null;

  function restoreVideo() {
    const video = document.querySelector('#movie_player video, .html5-video-player video');
    if (adActive && video && saved) {
      video.muted = saved.muted;
      video.playbackRate = saved.rate > 0 && saved.rate <= 4 ? saved.rate : 1;
    }
    adActive = false;
    saved = null;
  }

  function handlePlayer() {
    if (pageExcluded()) return;
    const player = document.querySelector('#movie_player, .html5-video-player');
    if (!player) return;
    const video = player.querySelector('video');
    const isAd = player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');

    if (isAd && video) {
      if (!adActive) {
        adActive = true;
        saved = { muted: video.muted, rate: video.playbackRate };
        count(1);
      }
      video.muted = true;
      try { video.playbackRate = 16; } catch {}
      const d = video.duration;
      if (Number.isFinite(d) && d > 0 && video.currentTime < d - 0.3) {
        try { video.currentTime = d - 0.1; } catch {}
      }
      player.querySelectorAll(SKIP_BUTTONS).forEach((b) => b.click());
    } else if (!isAd && adActive) {
      restoreVideo();
    }
  }

  // ---- anti-adblock popup ------------------------------------------------------------------
  function removeEnforcement() {
    const msg = document.querySelector('ytd-enforcement-message-view-model');
    if (!msg) return;
    (msg.closest('tp-yt-paper-dialog') || msg).remove();
    document.querySelectorAll('tp-yt-iron-overlay-backdrop').forEach((el) => el.remove());
    if (document.body) document.body.style.overflow = '';
    const video = document.querySelector('#movie_player video');
    if (video && video.paused) video.play().catch(() => {});
  }

  // ---- wiring ------------------------------------------------------------------------------
  let watchedPlayer = null;
  const playerObserver = new MutationObserver(handlePlayer);

  function tick() {
    applyState();
    const player = document.querySelector('#movie_player, .html5-video-player');
    if (player && player !== watchedPlayer) {
      playerObserver.disconnect();
      playerObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
      watchedPlayer = player;
    }
    handlePlayer();
    removeEnforcement();
  }

  if (isTop) {
    window.addEventListener('message', (e) => {
      if (e.data && e.data.ytclean === 'count' && Number.isFinite(e.data.n) && e.source !== window) {
        pageCount += Math.min(e.data.n, 20);
        reportPage();
      }
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg && msg.type === 'getPage' && isTop) {
      reply({ count: pageCount, key: currentKey(), excluded: pageExcluded() });
    }
  });

  chrome.storage.local.get('excluded').then((r) => setExcluded(r.excluded));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.excluded) setExcluded(changes.excluded.newValue);
  });

  applyState();
  setInterval(tick, 300);
  document.addEventListener('yt-navigate-finish', tick);
  document.addEventListener('DOMContentLoaded', tick);
})();
