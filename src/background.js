/*
 * AIYBBloc — page d'arrière-plan (Firefox : event page ; Chrome : service worker).
 * - interroge InnerTube (/next) pour lire le label IA officiel de YouTube ;
 * - met à jour le manifeste de filtres depuis notre dépôt ;
 * - tient les caches (labels, chaînes apprises, statistiques).
 *
 * Firefox charge d'abord src/lib/rules.js (manifest background.scripts).
 * Chrome ne charge que ce fichier en service worker : on importe rules.js ici.
 */
if (typeof importScripts === 'function' && !(globalThis.AIYB && globalThis.AIYB.evaluateItem)) {
  try {
    importScripts('/src/lib/rules.js');
  } catch (_) {
    /* Firefox a déjà chargé rules.js via background.scripts */
  }
}

const AIYB = globalThis.AIYB;
const STORE = chrome.storage.local;

const ALARM_FILTERS = 'aiyb-refresh-filters';
const ALARM_MAINT = 'aiyb-maintenance';
const MAX_LABEL_ENTRIES = 8000;
const FALLBACK_INNERTUBE = { key: 'AIzaSyAO_FJ2', clientVersion: '2.20261222.00.00' };

let innertubeMem = null;
let compiledCache = { version: null, compiled: AIYB.EMPTY_FILTERS };
const pendingLookups = new Map();
let pumping = false;
let storageChain = Promise.resolve();
let badgeStyleReady = false;

function actionApi() {
  try {
    if (globalThis.browser && globalThis.browser.action) return globalThis.browser.action;
    if (typeof chrome !== 'undefined' && chrome.action) return chrome.action;
  } catch (_) {
    /* ignore */
  }
  return null;
}

function ensureBadgeStyle() {
  const api = actionApi();
  if (!api || badgeStyleReady) return;
  badgeStyleReady = true;
  try {
    if (api.setBadgeBackgroundColor) api.setBadgeBackgroundColor({ color: '#c62828' });
    if (api.setBadgeTextColor) api.setBadgeTextColor({ color: '#ffffff' });
  } catch (_) {
    /* ignore */
  }
}

function updateBadge(tabId, count) {
  const api = actionApi();
  if (!api || typeof tabId !== 'number') return;
  ensureBadgeStyle();
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const text = n > 0 ? (n > 999 ? '999+' : String(n)) : '';
  try {
    api.setBadgeText({ tabId, text });
    if (n > 0 && api.setBadgeBackgroundColor) api.setBadgeBackgroundColor({ tabId, color: '#c62828' });
    const title = n > 0
      ? 'AIYBBloc — ' + n + ' contenu' + (n > 1 ? 's' : '') + ' IA masqué' + (n > 1 ? 's' : '') + ' sur cette page'
      : 'AIYBBloc — Filtre IA pour YouTube';
    if (api.setTitle) api.setTitle({ tabId, title });
  } catch (_) {
    /* ignore */
  }
}

function clearTabBadge(tabId) {
  updateBadge(tabId, 0);
}

// Sérialise les lectures/écritures de storage.local : deux lookups simultanés
// ne doivent pas s'écraser mutuellement dans les caches labels/appris.
function serializedStorage(fn) {
  const run = storageChain.then(fn, fn);
  storageChain = run.then(() => {}, () => {});
  return run;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getStorage(keys) {
  return STORE.get(keys);
}

async function setStorage(obj) {
  return STORE.set(obj);
}

function loadCompiled(filtersManifest) {
  const version = filtersManifest && filtersManifest.version ? filtersManifest.version : null;
  if (!version) return AIYB.EMPTY_FILTERS;
  if (compiledCache.version !== version) {
    compiledCache = { version, compiled: AIYB.compileFilters(filtersManifest) };
  }
  return compiledCache.compiled;
}

async function loadBundledFilters() {
  try {
    const res = await fetch(chrome.runtime.getURL('filters/manifest.json'), { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (isValidManifest(data)) return data;
  } catch (_) {
    /* ignore */
  }
  return null;
}

function isValidManifest(manifest) {
  return AIYB.validateManifest(manifest) === null;
}

async function ensureDefaults() {
  const cur = await getStorage([
    'settings', 'filters', 'filtersMeta', 'labels', 'learned', 'stats', 'userBlock', 'userAllow'
  ]);
  const patch = {};
  const settings = Object.assign({}, AIYB.DEFAULT_SETTINGS, cur.settings || {});
  if (JSON.stringify(settings) !== JSON.stringify(cur.settings || {})) patch.settings = settings;
  if (!Array.isArray(cur.userBlock)) patch.userBlock = [];
  if (!Array.isArray(cur.userAllow)) patch.userAllow = [];
  if (!cur.labels || typeof cur.labels !== 'object') patch.labels = {};
  if (!cur.learned || typeof cur.learned !== 'object') patch.learned = {};
  if (!cur.stats || typeof cur.stats !== 'object') patch.stats = { hidden: 0, shown: 0, lookups: 0, byDay: {} };
  if (!cur.filters || !isValidManifest(cur.filters)) {
    const bundled = await loadBundledFilters();
    if (bundled) {
      patch.filters = bundled;
      patch.filtersMeta = {
        source: 'bundled',
        version: bundled.version,
        updated: bundled.updated || null,
        fetchedAt: Date.now(),
        error: null
      };
    }
  }
  if (Object.keys(patch).length) await setStorage(patch);
}

async function ensureAlarms() {
  try {
    const existing = await chrome.alarms.get(ALARM_FILTERS);
    if (!existing) chrome.alarms.create(ALARM_FILTERS, { periodInMinutes: 360, delayInMinutes: 2 });
    const maint = await chrome.alarms.get(ALARM_MAINT);
    if (!maint) chrome.alarms.create(ALARM_MAINT, { periodInMinutes: 1440, delayInMinutes: 5 });
  } catch (_) {
    /* ignore */
  }
}

async function refreshFilters(force) {
  const { settings = {}, filtersMeta = {} } = await getStorage(['settings', 'filtersMeta']);
  const ttlMs = Math.max(0.25, Number(settings.filterTtlHours) || 6) * 3600 * 1000;
  if (!force && filtersMeta.source && filtersMeta.source !== 'bundled' && filtersMeta.fetchedAt && Date.now() - filtersMeta.fetchedAt < ttlMs) {
    return { ok: true, skipped: true, meta: filtersMeta };
  }
  const url = settings.updateUrl || AIYB.DEFAULT_SETTINGS.updateUrl;
  if (!url) return { ok: false, error: 'URL de mise à jour absente', meta: filtersMeta };
  try {
    const res = await fetchWithTimeout(url + (url.includes('?') ? '&' : '?') + '_=' + Date.now(), { cache: 'no-store', credentials: 'omit' }, 20000);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    if (text.length > 8000000) throw new Error('manifeste trop volumineux');
    const data = JSON.parse(text);
    const invalid = AIYB.validateManifest(data);
    if (invalid) throw new Error('manifeste invalide : ' + invalid);
    const meta = {
      source: url,
      version: data.version,
      updated: data.updated || null,
      fetchedAt: Date.now(),
      error: null
    };
    await serializedStorage(async () => {
      await setStorage({ filters: data, filtersMeta: meta });
    });
    compiledCache = { version: null, compiled: AIYB.EMPTY_FILTERS };
    return { ok: true, meta };
  } catch (err) {
    const meta = Object.assign({}, filtersMeta, {
      lastAttemptAt: Date.now(),
      error: String((err && err.message) || err)
    });
    await serializedStorage(async () => {
      await setStorage({ filtersMeta: meta });
    });
    return { ok: false, error: meta.error, meta };
  }
}

async function fetchWithTimeout(url, options, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms || 20000);
  try {
    return await fetch(url, Object.assign({}, options, { signal: ctrl.signal }));
  } finally {
    clearTimeout(timer);
  }
}

async function ensureInnertube(force) {
  const maxAge = 12 * 3600 * 1000;
  if (!force && innertubeMem && Date.now() - innertubeMem.ts < maxAge) return innertubeMem;
  const { innertube } = await getStorage(['innertube']);
  if (!force && innertube && innertube.key && innertube.clientVersion && Date.now() - innertube.ts < maxAge) {
    innertubeMem = innertube;
    return innertube;
  }
  const info = {
    key: (innertube && innertube.key) || FALLBACK_INNERTUBE.key,
    clientVersion: (innertube && innertube.clientVersion) || FALLBACK_INNERTUBE.clientVersion,
    visitorData: (innertube && innertube.visitorData) || '',
    ts: Date.now()
  };
  try {
    const res = await fetchWithTimeout('https://www.youtube.com/', { credentials: 'include' }, 15000);
    if (res.ok) {
      const html = await res.text();
      const cfg = AIYB.extractInnertubeConfig(html);
      if (cfg.key) info.key = cfg.key;
      if (cfg.clientVersion) info.clientVersion = cfg.clientVersion;
      if (cfg.visitorData) info.visitorData = cfg.visitorData;
    }
  } catch (_) {
    /* on garde les valeurs de repli */
  }
  innertubeMem = info;
  await setStorage({ innertube: info });
  return info;
}

function innertubeContext(settings, it) {
  const client = {
    clientName: 'WEB',
    clientVersion: it.clientVersion,
    hl: settings.locale || 'fr',
    gl: settings.gl || 'FR'
  };
  if (it.visitorData) client.visitorData = it.visitorData;
  return { client };
}

async function fetchNextWatch(videoId, settings, it, labelRules) {
  const url = 'https://www.youtube.com/youtubei/v1/next?prettyPrint=false&key=' + encodeURIComponent(it.key);
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ context: innertubeContext(settings, it), videoId })
  }, 15000);
  if (!res.ok) throw new Error('innertube HTTP ' + res.status);
  const data = await res.json();
  return AIYB.parseNext(data, labelRules);
}

async function fetchWatchHtml(videoId, settings, labelRules) {
  const res = await fetchWithTimeout('https://www.youtube.com/watch?v=' + encodeURIComponent(videoId), {
    credentials: 'include',
    headers: { 'Accept-Language': (settings.locale || 'fr') + ',en;q=0.6' }
  }, 20000);
  if (!res.ok) throw new Error('watch HTTP ' + res.status);
  const html = await res.text();
  const data = AIYB.extractInitialData(html);
  if (!data) return null;
  return AIYB.parseNext(data, labelRules);
}

async function fetchVideoInfo(videoId) {
  const { settings = {}, filters = null } = await getStorage(['settings', 'filters']);
  const merged = Object.assign({}, AIYB.DEFAULT_SETTINGS, settings);
  const compiled = filters ? loadCompiled(filters) : AIYB.EMPTY_FILTERS;
  const labelRules = compiled.label;
  const it = await ensureInnertube();
  let info = null;
  try {
    info = await fetchNextWatch(videoId, merged, it, labelRules);
  } catch (err) {
    info = null;
  }
  if (!info || info.disclosure === null) {
    try {
      const viaHtml = await fetchWatchHtml(videoId, merged, labelRules);
      if (viaHtml) info = Object.assign({}, info || {}, viaHtml);
    } catch (_) {
      /* ignore */
    }
  }
  return info;
}

function enqueueLookups(items) {
  if (!Array.isArray(items)) return;
  for (const it of items) {
    if (!it || typeof it.videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(it.videoId)) continue;
    const prev = pendingLookups.get(it.videoId);
    if (prev) {
      if (it.priority) prev.priority = true;
      if (!prev.channelKeys && it.channelKeys) prev.channelKeys = it.channelKeys;
      if (!prev.channelId && it.channelId) prev.channelId = it.channelId;
      if (!prev.handle && it.handle) prev.handle = it.handle;
      if (!prev.channelName && it.channelName) prev.channelName = it.channelName;
    } else {
      pendingLookups.set(it.videoId, {
        videoId: it.videoId,
        priority: it.priority === true,
        channelKeys: Array.isArray(it.channelKeys) ? it.channelKeys.slice(0, 4) : [],
        channelId: it.channelId || '',
        handle: it.handle || '',
        channelName: it.channelName || ''
      });
    }
  }
  pumpLookups();
}

async function pumpLookups() {
  if (pumping) return;
  pumping = true;
  try {
    while (pendingLookups.size > 0) {
      const all = Array.from(pendingLookups.values());
      all.sort((a, b) => Number(Boolean(b.priority)) - Number(Boolean(a.priority)));
      const batch = all.slice(0, 2);
      for (const it of batch) pendingLookups.delete(it.videoId);
      await Promise.all(batch.map((it) => processLookup(it).catch(() => null)));
      await sleep(180);
    }
  } finally {
    pumping = false;
  }
}

async function processLookup(item) {
  const { settings = {} } = await getStorage(['settings']);
  if (settings.useLabels === false) return;
  const ttlMs = Math.max(1, Number(settings.labelTtlDays) || 7) * 86400 * 1000;
  const now = Date.now();
  const cur = await getStorage(['labels']);
  const labels = cur.labels || {};
  const existing = labels[item.videoId];
  if (existing && now - existing.ts < ttlMs) return;

  const info = await fetchVideoInfo(item.videoId);
  if (!info || info.disclosure === null) return;
  const ai = info.disclosure === true;

  await serializedStorage(async () => {
    const fresh = await getStorage(['labels', 'learned', 'stats']);
    const allLabels = fresh.labels || {};
    const learned = fresh.learned || {};
    const channelId = info.channelId || item.channelId || '';
    const handle = AIYB.normalizeHandle(info.handle || item.handle || '');
    const channelName = info.channelName || item.channelName || '';
    allLabels[item.videoId] = {
      ai,
      ts: now,
      channelId,
      handle,
      channelName,
      title: info.title || ''
    };
    if (Object.keys(allLabels).length > MAX_LABEL_ENTRIES) {
      const entries = Object.entries(allLabels).sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0)).slice(0, MAX_LABEL_ENTRIES);
      for (const k of Object.keys(allLabels)) delete allLabels[k];
      for (const [k, v] of entries) allLabels[k] = v;
    }
    if (ai) {
      const keys = new Set(item.channelKeys || []);
      if (channelId) keys.add('id:' + channelId);
      if (handle) keys.add('h:' + handle);
      for (const k of keys) {
        if (!k || k.startsWith('n:')) continue;
        const arr = Array.isArray(learned[k]) ? learned[k] : [];
        if (!arr.includes(item.videoId)) arr.push(item.videoId);
        learned[k] = arr.slice(-200);
      }
    }
    const statsCur = fresh.stats || { hidden: 0, shown: 0, lookups: 0, byDay: {} };
    statsCur.lookups = (statsCur.lookups || 0) + 1;
    await setStorage({ labels: allLabels, learned, stats: statsCur });
  });
}

async function pruneLabels() {
  return serializedStorage(async () => {
    const { labels = {}, settings = {}, stats = {} } = await getStorage(['labels', 'settings', 'stats']);
    const ttlMs = Math.max(1, Number(settings.labelTtlDays) || 7) * 86400 * 1000;
    const now = Date.now();
    const out = {};
    let removed = 0;
    for (const [vid, entry] of Object.entries(labels)) {
      if (!entry || now - (entry.ts || 0) > ttlMs) { removed++; continue; }
      out[vid] = entry;
    }
    const byDay = stats.byDay || {};
    const keepDays = 90;
    const days = Object.keys(byDay).sort();
    while (days.length > keepDays) {
      const d = days.shift();
      delete byDay[d];
    }
    await setStorage({ labels: out, stats: Object.assign({}, stats, { byDay }) });
    return { removed, remaining: Object.keys(out).length };
  });
}

async function recordStat(field, amount) {
  if (field !== 'hidden' && field !== 'shown') return;
  await serializedStorage(async () => {
    const { stats = {} } = await getStorage(['stats']);
    const next = Object.assign({ hidden: 0, shown: 0, lookups: 0, byDay: {} }, stats);
    const n = Number(amount) || 1;
    next[field] = (next[field] || 0) + n;
    const day = AIYB.dayKey(Date.now());
    next.byDay = next.byDay || {};
    next.byDay[day] = (next.byDay[day] || 0) + n;
    await setStorage({ stats: next });
  });
}

async function modifyUserList(listName, action, keys) {
  if (listName !== 'userBlock' && listName !== 'userAllow') return { ok: false, error: 'liste inconnue' };
  const clean = (Array.isArray(keys) ? keys : []).filter((k) => typeof k === 'string' && k.length < 200);
  return serializedStorage(async () => {
    const cur = await getStorage([listName, listName === 'userBlock' ? 'userAllow' : 'userBlock']);
    const list = new Set(cur[listName] || []);
    const other = new Set(cur[listName === 'userBlock' ? 'userAllow' : 'userBlock'] || []);
    if (action === 'remove') {
      for (const k of clean) list.delete(k);
    } else {
      for (const k of clean) {
        list.add(k);
        other.delete(k);
      }
    }
    const patch = { [listName]: Array.from(list) };
    patch[listName === 'userBlock' ? 'userAllow' : 'userBlock'] = Array.from(other);
    await setStorage(patch);
    return { ok: true, [listName]: patch[listName] };
  });
}

async function handleMessage(msg) {
  switch (msg.type) {
    case 'lookup':
      enqueueLookups(msg.items);
      return { ok: true, queued: Array.isArray(msg.items) ? msg.items.length : 0 };
    case 'refreshFilters': {
      const out = await refreshFilters(true);
      return out;
    }
    case 'clearLabels': {
      await serializedStorage(async () => { await setStorage({ labels: {} }); });
      return { ok: true };
    }
    case 'pruneLabels':
      return Object.assign({ ok: true }, await pruneLabels());
    case 'stat': {
      await recordStat(msg.field, msg.amount);
      return { ok: true };
    }
    case 'saveSettings': {
      return serializedStorage(async () => {
        const { settings = {} } = await getStorage(['settings']);
        const merged = Object.assign({}, AIYB.DEFAULT_SETTINGS, settings, msg.patch || {});
        merged.threshold = Math.min(1, Math.max(0.1, Number(merged.threshold) || 0.8));
        await setStorage({ settings: merged });
        return { ok: true, settings: merged };
      });
    }
    case 'markChannel':
      return modifyUserList(msg.list, msg.action, msg.keys);
    case 'getState': {
      const cur = await getStorage(['settings', 'filters', 'filtersMeta', 'stats', 'labels', 'userBlock', 'userAllow']);
      const filters = cur.filters || null;
      const compiled = filters ? loadCompiled(filters) : AIYB.EMPTY_FILTERS;
      return {
        ok: true,
        settings: Object.assign({}, AIYB.DEFAULT_SETTINGS, cur.settings || {}),
        filtersMeta: cur.filtersMeta || null,
        filterStats: {
          version: compiled.version,
          updated: compiled.updated,
          channels: compiled.channels.size,
          keywords: compiled.titleRules.length + compiled.channelNameRules.length
        },
        stats: cur.stats || { hidden: 0, shown: 0, lookups: 0, byDay: {} },
        labelsCount: Object.keys(cur.labels || {}).length,
        userBlock: cur.userBlock || [],
        userAllow: cur.userAllow || []
      };
    }
    default:
      return { ok: false, error: 'message inconnu' };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;
  if (msg.type === 'pageCount') {
    const tabId = sender && sender.tab && sender.tab.id;
    if (typeof tabId === 'number') updateBadge(tabId, msg.count);
    try { sendResponse({ ok: true }); } catch (_) {}
    return false;
  }
  ready
    .then(() => handleMessage(msg))
    .then((res) => { try { sendResponse(res); } catch (_) {} })
    .catch((err) => { try { sendResponse({ ok: false, error: String((err && err.message) || err) }); } catch (_) {} });
  return true;
});

try {
  if (chrome.tabs && chrome.tabs.onUpdated) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (changeInfo && (changeInfo.status === 'loading' || changeInfo.url)) clearTabBadge(tabId);
    });
  }
  if (chrome.tabs && chrome.tabs.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => clearTabBadge(tabId));
  }
} catch (_) {
  /* ignore */
}

chrome.runtime.onInstalled.addListener(() => {
  ensureBadgeStyle();
  ready.then(async () => {
    await ensureAlarms();
    await refreshFilters(false);
    enqueueMaintenance();
  });
});

chrome.runtime.onStartup.addListener(() => {
  ready.then(async () => {
    await ensureAlarms();
    await refreshFilters(false);
    enqueueMaintenance();
  });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm) return;
  if (alarm.name === ALARM_FILTERS) {
    ready.then(() => refreshFilters(true));
  } else if (alarm.name === ALARM_MAINT) {
    ready.then(() => pruneLabels());
  }
});

function enqueueMaintenance() {
  ready.then(() => pruneLabels()).catch(() => null);
}

const ready = ensureDefaults();
