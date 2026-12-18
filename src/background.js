// Service worker: keeps content scripts and network rules in step with the on/off switch and
// the exclusions, keeps the "blocked" counter, and shows the per-page count on the icon.
//
// Exclusion keys (storage.local "excluded": [{ key, label }]):
//   "video:<id>" / "page:<path>"  a YouTube page (handled by content.js / inject.js)
//   "site:<domain>"               a whole site, subdomains included

const YT_MATCHES = ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*'];
const SITE_ALLOW_RULE_ID = 1;   // dynamic rule that lets excluded sites load everything
const BADGE_COLOR = '#cc0029';

const ytScripts = () => [
  {
    // Runs inside the page itself, before YouTube's own code, to strip ad data from responses.
    id: 'ytab-main',
    matches: YT_MATCHES,
    js: ['src/inject.js'],
    runAt: 'document_start',
    world: 'MAIN',
    allFrames: true,
  },
  {
    // Isolated world: YouTube CSS, skipping ads that slip through, anti-adblock popup, counters.
    id: 'ytab-content',
    matches: YT_MATCHES,
    js: ['src/pagekey.js', 'src/content.js'],
    css: ['src/styles.css'],
    runAt: 'document_start',
    allFrames: true,
  },
];

const generalScript = (sites) => ({
  // Every other site: hide the empty boxes ads leave behind. Excluded sites are left out.
  id: 'ytab-general',
  matches: ['<all_urls>'],
  excludeMatches: [...YT_MATCHES, ...sites.flatMap((d) => [`*://${d}/*`, `*://*.${d}/*`])],
  css: ['src/general.css'],
  runAt: 'document_start',
  allFrames: true,
});

// Sites with their own ad boxes, and the stylesheet that hides them.
const SITE_RULES = [
  { id: 'ytab-il', domains: ['ynet.co.il', 'calcalist.co.il', 'walla.co.il'], css: 'src/sites-il.css' },
];

const domainPatterns = (domains) => domains.flatMap((d) => [`*://${d}/*`, `*://*.${d}/*`]);

const siteScripts = (sites) =>
  SITE_RULES.map((s) => ({
    id: s.id,
    matches: domainPatterns(s.domains),
    excludeMatches: domainPatterns(sites),
    css: [s.css],
    runAt: 'document_start',
    allFrames: false,
  }));

const excludedSites = (excluded = []) =>
  excluded
    .map((e) => e && e.key)
    .filter((k) => typeof k === 'string' && k.startsWith('site:'))
    .map((k) => k.slice(5))
    .filter((d) => /^[a-z0-9.-]+$/.test(d));

// Serialize every state change so two syncs or two counter writes never interleave.
let queue = Promise.resolve();
const enqueue = (fn) => (queue = queue.then(fn).catch((e) => console.error('[YT Clean]', e)));

async function sync() {
  const { enabled = true, excluded = [] } = await chrome.storage.local.get(['enabled', 'excluded']);
  const sites = excludedSites(excluded);

  const registered = await chrome.scripting.getRegisteredContentScripts();
  const ids = registered.map((s) => s.id).filter((id) => id.startsWith('ytab-'));
  if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
  if (enabled) {
    await chrome.scripting.registerContentScripts([...ytScripts(), generalScript(sites), ...siteScripts(sites)]);
  }

  await chrome.declarativeNetRequest.updateEnabledRulesets(
    enabled
      ? { enableRulesetIds: ['ads', 'general'] }
      : { disableRulesetIds: ['ads', 'general'] }
  );

  // Excluded sites: allow every request in tabs (and frames) showing them.
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [SITE_ALLOW_RULE_ID],
    addRules: sites.length
      ? [{
          id: SITE_ALLOW_RULE_ID,
          priority: 1000,
          action: { type: 'allowAllRequests' },
          condition: { requestDomains: sites, resourceTypes: ['main_frame', 'sub_frame'] },
        }]
      : [],
  });

  // On ordinary sites the icon shows how many requests were blocked on the page.
  await chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: enabled });
  await chrome.action.setBadgeBackgroundColor({ color: enabled ? BADGE_COLOR : '#6b6b6b' });
  await chrome.action.setBadgeText({ text: enabled ? '' : 'OFF' });
  const ytTabs = await chrome.tabs.query({ url: YT_MATCHES });
  for (const t of ytTabs) {
    await chrome.action.setBadgeText({ tabId: t.id, text: enabled ? '' : 'OFF' }).catch(() => {});
  }
}

// Adds ad requests blocked on ordinary sites to the all-time counter.
// (YouTube ads are counted by content.js; YouTube's own ruleset only stops tracking pings.)
async function pollMatched() {
  const { lastPoll = Date.now() - 60_000 } = await chrome.storage.local.get('lastPoll');
  const { rulesInfo } = await chrome.declarativeNetRequest.getMatchedRules({ minTimeStamp: lastPoll + 1 });
  const hits = rulesInfo.filter((r) => r.rulesetId === 'general');
  const newest = rulesInfo.reduce((m, r) => Math.max(m, r.timeStamp), lastPoll);
  const { blocked = 0 } = await chrome.storage.local.get('blocked');
  await chrome.storage.local.set({ blocked: blocked + hits.length, lastPoll: newest });
}

// While a tab shows an excluded YouTube page, a session rule lets that tab's requests through.
async function setTabAllowed(tabId, allowed) {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [tabId],
    addRules: allowed
      ? [{ id: tabId, priority: 100, action: { type: 'allow' }, condition: { tabIds: [tabId] } }]
      : [],
  });
}

chrome.runtime.onInstalled.addListener(() => {
  enqueue(async () => {
    const { enabled } = await chrome.storage.local.get('enabled');
    if (enabled === undefined) {
      await chrome.storage.local.set({ enabled: true, blocked: 0, excluded: [], lastPoll: Date.now() });
    }
  });
  enqueue(sync);
  chrome.alarms.create('poll', { periodInMinutes: 0.5 });
});

chrome.runtime.onStartup.addListener(() => {
  enqueue(sync);
  chrome.alarms.create('poll', { periodInMinutes: 0.5 });
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'poll') enqueue(pollMatched);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && ('enabled' in changes || 'excluded' in changes)) enqueue(sync);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  enqueue(() => setTabAllowed(tabId, false));
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg) return;

  if (msg.type === 'poll') {
    enqueue(pollMatched).then(() => reply(true));
    return true;
  }

  if (msg.type === 'blocked' && Number.isFinite(msg.count) && msg.count > 0) {
    enqueue(async () => {
      const { blocked = 0 } = await chrome.storage.local.get('blocked');
      await chrome.storage.local.set({ blocked: blocked + msg.count });
    });
  }

  if (msg.type === 'page' && sender.tab && sender.frameId === 0) {
    const tabId = sender.tab.id;
    const text = msg.excluded ? '—' : msg.count > 0 ? String(Math.min(msg.count, 999)) : '';
    enqueue(async () => {
      await chrome.action.setBadgeText({ tabId, text });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: msg.excluded ? '#6b6b6b' : BADGE_COLOR });
      await setTabAllowed(tabId, !!msg.excluded);
    });
  }
});
