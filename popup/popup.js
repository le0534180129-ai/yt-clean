const $ = (id) => document.getElementById(id);
const toggle = $('enabled');
const YT_URL = /^https?:\/\/([^/]+\.)?(youtube\.com|youtube-nocookie\.com)\//;

const WEB_URL = /^https?:\/\//;

let tab = null;
let pageKey = null;   // "video:..." / "page:..." on YouTube, "site:<domain>" elsewhere
let isYouTube = false;
let state = { enabled: true, blocked: 0, excluded: [] };

const fmt = (n) => Number(n || 0).toLocaleString('he-IL');

function siteKey(url) {
  try { return 'site:' + new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; }
}

// A readable name for the page, shown in the popup and in the excluded list.
function pageLabel() {
  if (!tab) return '';
  if (pageKey && pageKey.startsWith('site:')) return pageKey.slice(5);
  if (pageKey && pageKey.startsWith('video:')) {
    const t = (tab.title || '').replace(/\s*-\s*YouTube\s*$/, '').trim();
    return t || pageKey.slice(6);
  }
  return pageKey ? pageKey.slice(5) : '';
}

function render() {
  const { enabled = true, blocked = 0, excluded = [] } = state;
  toggle.checked = enabled;
  $('status').textContent = enabled ? 'פעיל' : 'כבוי';
  $('status').classList.toggle('on', enabled);
  $('count').textContent = fmt(blocked);

  // This page
  const onYT = !!pageKey;
  const isExcluded = onYT && excluded.some((e) => e.key === pageKey);
  $('pageCard').hidden = !onYT;
  if (onYT) {
    $('pageTitle').textContent = pageLabel();
    $('pageTitle').title = pageLabel();
    const btn = $('excludeBtn');
    btn.textContent = isExcluded ? 'בטל החרגה' : isYouTube ? 'החרג כתובת זו' : 'החרג אתר זה';
    btn.classList.toggle('active', isExcluded);
    btn.disabled = !enabled;
  }
  if (!onYT) $('pageLabel').textContent = 'אין חסימה בעמוד מסוג זה';
  else if (isExcluded) $('pageLabel').textContent = isYouTube ? 'העמוד מוחרג – אין חסימה' : 'האתר מוחרג – אין חסימה';
  else $('pageLabel').textContent = 'נחסמו בעמוד זה';

  // Excluded list
  $('excludedCard').hidden = excluded.length === 0;
  $('excludedCount').textContent = excluded.length;
  const ul = $('excludedList');
  ul.replaceChildren(
    ...excluded.map((e) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = e.label || e.key;
      name.title = e.key;
      const rm = document.createElement('button');
      rm.textContent = '✕';
      rm.title = 'הסר מהרשימה';
      rm.setAttribute('aria-label', 'הסר את ' + (e.label || e.key) + ' מהרשימה');
      rm.addEventListener('click', () => removeExcluded(e.key));
      li.append(name, rm);
      return li;
    })
  );
}

async function refreshPageCount() {
  if (!tab || !pageKey) { $('pageCount').textContent = '–'; return; }
  if (!isYouTube) {
    // Ad requests the network rules blocked in this tab since its page loaded.
    try {
      const { rulesInfo } = await chrome.declarativeNetRequest.getMatchedRules({ tabId: tab.id });
      $('pageCount').textContent = fmt(rulesInfo.filter((r) => r.rulesetId === 'general').length);
    } catch {
      $('pageCount').textContent = '–';
    }
    return;
  }
  try {
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'getPage' }, { frameId: 0 });
    $('pageCount').textContent = r ? fmt(r.count) : '–';
  } catch {
    // No content script in this tab yet (opened before the extension was installed or turned on).
    $('pageCount').textContent = '–';
  }
}

async function loadState() {
  state = await chrome.storage.local.get(['enabled', 'blocked', 'excluded']);
  if (!Array.isArray(state.excluded)) state.excluded = [];
  render();
}

function showReloadNotice() {
  if (tab && pageKey) $('notice').hidden = false;
}

async function removeExcluded(key) {
  const { excluded = [] } = await chrome.storage.local.get('excluded');
  await chrome.storage.local.set({ excluded: excluded.filter((e) => e.key !== key) });
  if (key === pageKey) showReloadNotice();
}

$('excludeBtn').addEventListener('click', async () => {
  if (!pageKey) return;
  const { excluded = [] } = await chrome.storage.local.get('excluded');
  if (excluded.some((e) => e.key === pageKey)) {
    await chrome.storage.local.set({ excluded: excluded.filter((e) => e.key !== pageKey) });
  } else {
    await chrome.storage.local.set({ excluded: [...excluded, { key: pageKey, label: pageLabel() }] });
  }
  showReloadNotice();
});

toggle.addEventListener('change', async () => {
  await chrome.storage.local.set({ enabled: toggle.checked });
  showReloadNotice();
});

$('reload').addEventListener('click', () => {
  if (tab) chrome.tabs.reload(tab.id);
  window.close();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local') loadState();
});

(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = (tab && tab.url) || '';
  isYouTube = YT_URL.test(url);
  pageKey = isYouTube ? ytCleanPageKey(url) : WEB_URL.test(url) ? siteKey(url) : null;
  // Bring the all-time counter up to date with what was blocked since the last check.
  chrome.runtime.sendMessage({ type: 'poll' }).catch(() => {});
  await loadState();
  await refreshPageCount();
  // Keep the per-page number live while the popup is open.
  setInterval(refreshPageCount, 1000);
})();
