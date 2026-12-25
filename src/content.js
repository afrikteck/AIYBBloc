/*
 * AIYBBloc — content script YouTube.
 * Applique les règles locales immédiatement puis demande au background la
 * vérification du label IA officiel (InnerTube /next), avec cache.
 */
(function () {
  'use strict';
  const AIYB = globalThis.AIYB;
  if (!AIYB || globalThis.__aiybLoaded) return;
  globalThis.__aiybLoaded = true;

  const CARD_SELECTORS = [
    'ytd-rich-item-renderer',
    'ytd-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-playlist-video-renderer',
    'ytd-reel-item-renderer',
    'yt-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
    'ytm-shorts-lockup-view-model'
  ];

  const state = {
    settings: Object.assign({}, AIYB.DEFAULT_SETTINGS),
    filters: AIYB.EMPTY_FILTERS,
    labels: {},
    learned: {},
    userBlock: new Set(),
    userAllow: new Set(),
    shown: loadShown()
  };

  const cardState = new WeakMap();
  const cardsByVid = new Map();
  const lookupRequested = new Map();
  const LOOKUP_RETRY_MS = 60000;
  let lookupBatch = new Map();
  let lookupTimer = null;
  let scanTimer = null;
  let statsQueue = { hidden: 0, shown: 0 };
  let statsTimer = null;
  let started = false;
  let lastHref = location.href;
  let watchRendered = { videoId: null, sig: '' };

  function loadShown() {
    try {
      const raw = sessionStorage.getItem('aiyb:shown');
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr : []);
    } catch (_) {
      return new Set();
    }
  }

  function saveShown() {
    try {
      if (state.shown.size > 500) {
        state.shown = new Set(Array.from(state.shown).slice(-500));
      }
      sessionStorage.setItem('aiyb:shown', JSON.stringify(Array.from(state.shown)));
    } catch (_) {
      /* ignore */
    }
  }

  function cleanText(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function sendMessage(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => resolve(res || { ok: false }));
      } catch (_) {
        resolve({ ok: false });
      }
    });
  }

  function queueStat(field, amount) {
    statsQueue[field] = (statsQueue[field] || 0) + (amount || 1);
    if (statsTimer) return;
    statsTimer = setTimeout(() => {
      statsTimer = null;
      const snap = statsQueue;
      statsQueue = { hidden: 0, shown: 0 };
      for (const [f, n] of Object.entries(snap)) {
        if (n > 0) sendMessage({ type: 'stat', field: f, amount: n });
      }
    }, 1200);
  }

  function refreshStateFromStorage() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(
          ['settings', 'filters', 'labels', 'learned', 'userBlock', 'userAllow'],
          (cur) => {
            if (!chrome.runtime.lastError && cur) applyStorage(cur);
            resolve();
          }
        );
      } catch (_) {
        resolve();
      }
    });
  }

  function applyStorage(cur) {
    if (cur.settings) state.settings = Object.assign({}, AIYB.DEFAULT_SETTINGS, cur.settings);
    if (cur.filters) state.filters = AIYB.compileFilters(cur.filters);
    if (cur.labels && typeof cur.labels === 'object') state.labels = cur.labels;
    if (cur.learned && typeof cur.learned === 'object') state.learned = cur.learned;
    if (Array.isArray(cur.userBlock)) state.userBlock = new Set(cur.userBlock);
    if (Array.isArray(cur.userAllow)) state.userAllow = new Set(cur.userAllow);
  }

  function onStorageChanged(changes, area) {
    if (area !== 'local') return;
    let changed = false;
    if (changes.settings) { state.settings = Object.assign({}, AIYB.DEFAULT_SETTINGS, changes.settings.newValue || {}); changed = true; }
    if (changes.filters) { state.filters = AIYB.compileFilters(changes.filters.newValue); changed = true; }
    if (changes.labels) { state.labels = changes.labels.newValue || {}; changed = true; }
    if (changes.learned) { state.learned = changes.learned.newValue || {}; changed = true; }
    if (changes.userBlock) { state.userBlock = new Set(changes.userBlock.newValue || []); changed = true; }
    if (changes.userAllow) { state.userAllow = new Set(changes.userAllow.newValue || []); changed = true; }
    if (changed) scheduleScan(60);
  }

  /* ----------------------------- extraction ----------------------------- */

  function pageContext() {
    const p = location.pathname;
    const m = p.match(/^\/channel\/(UC[A-Za-z0-9_-]{20,})/);
    if (m) return { channelId: m[1], handle: '' };
    const h = p.match(/^\/(@[^/?#]+)/);
    if (h) return { channelId: '', handle: AIYB.normalizeHandle(h[1]) };
    return { channelId: '', handle: '' };
  }

  function extractTitle(el) {
    const selectors = [
      '#video-title',
      '#video-title-link',
      'a.ytLockupMetadataViewModelTitle',
      'h3 a',
      'h3',
      '.yt-lockup-metadata-view-model-wiz__title',
      '#title h3',
      '[class*="shortsLockupViewModelHostMetadataTitle"]'
    ];
    for (const sel of selectors) {
      const node = el.querySelector(sel);
      if (!node) continue;
      const txt = cleanText(node.innerText || node.textContent || node.getAttribute('title') || '');
      if (txt && txt.length > 1) return txt.slice(0, 240);
    }
    const links = el.querySelectorAll('a[href*="/watch?v="], a[href*="/shorts/"]');
    for (const a of links) {
      const txt = cleanText(a.getAttribute('title') || a.getAttribute('aria-label') || a.innerText || '');
      if (txt && txt.length > 1) return txt.slice(0, 240);
    }
    return '';
  }

  function extractChannel(el) {
    const out = { channelId: '', handle: '', channelName: '' };
    const links = el.querySelectorAll('a[href^="/@"], a[href*="/channel/UC"]');
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      if (!href || href.includes('/watch') || href.includes('/shorts') || href.includes('/playlist')) continue;
      const hm = href.match(/\/channel\/(UC[A-Za-z0-9_-]{20,})/);
      if (hm && !out.channelId) out.channelId = hm[1];
      const hh = href.match(/\/@([^/?#]+)/);
      if (hh && !out.handle) out.handle = '@' + hh[1].toLowerCase();
      const txt = cleanText(a.innerText || a.textContent || '');
      if (txt && txt.length < 80 && !out.channelName && !/^acc[ée]der/i.test(txt)) out.channelName = txt;
    }
    if (!out.channelName) {
      const n = el.querySelector('ytd-channel-name #text, ytd-channel-name a, #channel-name #text, #owner-text a');
      if (n) {
        const txt = cleanText(n.innerText || n.textContent || '');
        if (txt && txt.length < 80) out.channelName = txt;
      }
    }
    return out;
  }

  function extractCard(el) {
    const links = el.querySelectorAll('a[href*="/watch?v="], a[href*="/shorts/"]');
    if (!links.length) return null;
    const vids = new Set();
    for (const a of links) {
      const id = AIYB.parseVideoId(a.getAttribute('href') || '');
      if (id) vids.add(id);
    }
    if (!vids.size) return null;
    // Carte de playlist / collection : plusieurs vidéos différentes, on ne touche pas.
    if (vids.size > 1 || el.querySelector('a[href*="/playlist?list="]')) return null;
    const videoId = Array.from(vids)[0];
    const ctx = pageContext();
    const channel = extractChannel(el);
    if (!channel.channelId && ctx.channelId) channel.channelId = ctx.channelId;
    if (!channel.handle && ctx.handle) channel.handle = ctx.handle;
    const item = {
      videoId,
      title: extractTitle(el),
      channelId: channel.channelId,
      handle: channel.handle,
      channelName: channel.channelName
    };
    applyCachedMeta(item);
    return item;
  }

  function applyCachedMeta(item) {
    if (!item || !item.videoId) return item;
    const cached = state.labels[item.videoId];
    if (cached) {
      if (!item.channelId && cached.channelId) item.channelId = cached.channelId;
      if (!item.handle && cached.handle) item.handle = cached.handle;
      if (!item.channelName && cached.channelName) item.channelName = cached.channelName;
      if (!item.title && cached.title) item.title = cached.title;
    }
    return item;
  }

  function collectCards() {
    const found = [];
    const seen = new Set();
    for (const sel of CARD_SELECTORS) {
      let nodes;
      try {
        nodes = document.querySelectorAll(sel);
      } catch (_) {
        continue;
      }
      for (const el of nodes) {
        if (seen.has(el)) continue;
        seen.add(el);
        found.push(el);
      }
    }
    // Ne garder que les cartes externes (évite les doublons rich-item > lockup).
    const set = new Set(found);
    return found.filter((el) => {
      let p = el.parentElement;
      while (p) {
        if (set.has(p)) return false;
        p = p.parentElement;
      }
      return true;
    });
  }

  /* ----------------------------- rendu cartes ----------------------------- */

  function removeCardDecor(st) {
    const el = st.el;
    if (st.gate && st.gate.parentElement) st.gate.parentElement.removeChild(st.gate);
    if (st.badge && st.badge.parentElement) st.badge.parentElement.removeChild(st.badge);
    if (st.dimBar && st.dimBar.parentElement) st.dimBar.parentElement.removeChild(st.dimBar);
    el.classList.remove('aiyb-hidden', 'aiyb-dim', 'aiyb-has-badge', 'aiyb-shown');
    st.gate = null;
    st.badge = null;
    st.dimBar = null;
  }

  function makeButton(label, act, attrs) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'aiyb-btn aiyb-btn-' + act;
    b.textContent = label;
    b.setAttribute('data-aiyb-act', act);
    if (attrs) for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
    return b;
  }

  function buildReasons(reasons) {
    const ul = document.createElement('ul');
    ul.className = 'aiyb-reasons';
    for (const r of reasons.slice(0, 3)) {
      const li = document.createElement('li');
      li.textContent = r.label;
      ul.appendChild(li);
    }
    return ul;
  }

  function channelAttrs(st) {
    return {
      'data-aiyb-keys': AIYB.channelKeys(st.item, true).join(','),
      'data-aiyb-vid': st.item.videoId
    };
  }

  function renderGate(st, res) {
    const gate = document.createElement('div');
    gate.className = 'aiyb-gate';
    const head = document.createElement('div');
    head.className = 'aiyb-gate-head';
    const tag = document.createElement('span');
    tag.className = 'aiyb-tag';
    tag.textContent = 'IA';
    const title = document.createElement('span');
    title.className = 'aiyb-gate-title';
    title.textContent = 'Vidéo filtrée par AIYBBloc';
    head.appendChild(tag);
    head.appendChild(title);
    gate.appendChild(head);
    gate.appendChild(buildReasons(res.reasons));
    const actions = document.createElement('div');
    actions.className = 'aiyb-actions';
    const attrs = channelAttrs(st);
    actions.appendChild(makeButton('Afficher', 'show', { 'data-aiyb-vid': st.item.videoId }));
    if (attrs['data-aiyb-keys']) actions.appendChild(makeButton('Ne plus filtrer cette chaîne', 'allow', attrs));
    gate.appendChild(actions);
    return gate;
  }

  function renderDimBar(st, res) {
    const bar = document.createElement('div');
    bar.className = 'aiyb-dimbadge';
    const text = document.createElement('span');
    text.className = 'aiyb-dimbadge-text';
    text.textContent = res.reasons.length ? res.reasons[0].label : 'Filtré par AIYBBloc';
    bar.appendChild(text);
    bar.appendChild(makeButton('Afficher', 'show', { 'data-aiyb-vid': st.item.videoId }));
    const attrs = channelAttrs(st);
    if (attrs['data-aiyb-keys']) bar.appendChild(makeButton('Chaîne OK', 'allow', attrs));
    return bar;
  }

  function renderBadge(st, res) {
    const badge = document.createElement('div');
    badge.className = 'aiyb-badge';
    badge.title = res.reasons.map((r) => r.label).join(' · ');
    badge.textContent = 'IA';
    return badge;
  }

  function applyVerdict(st, res) {
    const el = st.el;
    const settings = state.settings;
    const blocked = res.blocked && !state.shown.has(st.item.videoId);
    const sig = [
      res.verdict,
      blocked ? 'b' : 'n',
      settings.mode,
      settings.enabled ? '1' : '0',
      res.reasons.map((r) => r.source + '|' + r.label).join(';')
    ].join('#');
    if (st.sig === sig) return false;
    st.sig = sig;
    st.res = res;
    removeCardDecor(st);
    if (!settings.enabled || !res.blocked) {
      el.classList.toggle('aiyb-shown', res.blocked && state.shown.has(st.item.videoId));
      return true;
    }
    el.classList.toggle('aiyb-shown', !blocked);
    if (!blocked) return true;
    if (settings.mode === 'badge') {
      el.classList.add('aiyb-has-badge');
      st.badge = renderBadge(st, res);
      el.appendChild(st.badge);
    } else if (settings.mode === 'dim') {
      el.classList.add('aiyb-dim');
      st.dimBar = renderDimBar(st, res);
      el.appendChild(st.dimBar);
    } else {
      el.classList.add('aiyb-hidden');
      st.gate = renderGate(st, res);
      el.insertAdjacentElement('afterend', st.gate);
    }
    return true;
  }

  function processCard(el) {
    if (!el.isConnected) return;
    let st = cardState.get(el);
    if (st) {
      // YouTube peut recycler le contenu d'une carte : si notre décor a été
      // retiré par le site, on force un nouveau rendu.
      if ((st.gate && !st.gate.isConnected) || (st.dimBar && !st.dimBar.isConnected) || (st.badge && !st.badge.isConnected)) {
        st.gate = null;
        st.dimBar = null;
        st.badge = null;
        st.sig = '';
      }
    }
    const firstLink = el.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
    const quickVid = firstLink ? AIYB.parseVideoId(firstLink.getAttribute('href') || '') : null;
    if (!quickVid) {
      if (st) { removeCardDecor(st); cardState.delete(el); }
      return;
    }
    if (!st || st.videoId !== quickVid) {
      if (st) removeCardDecor(st);
      const item = extractCard(el);
      if (!item) return;
      st = {
        el,
        videoId: item.videoId,
        item,
        sig: '',
        gate: null,
        badge: null,
        dimBar: null,
        counted: false
      };
      cardState.set(el, st);
      indexCard(st);
    } else {
      // La carte peut avoir été recyclée : on rafraîchit les infos manquantes.
      const fresh = extractCard(el);
      if (fresh) {
        st.item.title = fresh.title || st.item.title;
        if (fresh.channelId) st.item.channelId = fresh.channelId;
        if (fresh.handle) st.item.handle = fresh.handle;
        if (fresh.channelName) st.item.channelName = fresh.channelName;
      }
      applyCachedMeta(st.item);
    }

    const res = AIYB.evaluateItem(st.item, {
      settings: state.settings,
      filters: state.filters,
      labels: state.labels,
      learned: state.learned,
      userBlock: state.userBlock,
      userAllow: state.userAllow
    });
    const changed = applyVerdict(st, res);
    if (changed && res.blocked && !state.shown.has(st.item.videoId) && !st.counted) {
      st.counted = true;
      queueStat('hidden', 1);
    }
    // Inutile d'interroger InnerTube pour une carte déjà bloquée (ou autorisée) :
    // le label officiel ne changerait pas le verdict et cela économise le réseau.
    if (!res.blocked && !res.allowlisted && fieldNeeded(st.item) && state.settings.useLabels) {
      queueLookup(st.item);
    }
  }

  function indexCard(st) {
    let set = cardsByVid.get(st.videoId);
    if (!set) {
      set = new Set();
      cardsByVid.set(st.videoId, set);
    }
    set.add(st.el);
  }

  function fieldNeeded(item) {
    return !state.labels[item.videoId];
  }

  function queueLookup(item, priority) {
    if (!item || !item.videoId) return;
    if (lookupBatch.has(item.videoId)) return;
    const last = lookupRequested.get(item.videoId);
    if (last && Date.now() - last < LOOKUP_RETRY_MS) return;
    lookupRequested.set(item.videoId, Date.now());
    lookupBatch.set(item.videoId, {
      videoId: item.videoId,
      priority: priority === true,
      channelKeys: AIYB.channelKeys(item, false),
      channelId: item.channelId || '',
      handle: item.handle || '',
      channelName: item.channelName || ''
    });
    if (lookupTimer) return;
    lookupTimer = setTimeout(flushLookups, priority ? 60 : 220);
  }

  function flushLookups() {
    lookupTimer = null;
    const items = Array.from(lookupBatch.values()).slice(0, 10);
    if (!items.length) return;
    for (const it of items) lookupBatch.delete(it.videoId);
    sendMessage({ type: 'lookup', items });
    if (lookupBatch.size) lookupTimer = setTimeout(flushLookups, 400);
  }

  /* ----------------------------- page watch ----------------------------- */

  function currentWatchVideoId() {
    if (location.pathname === '/watch') {
      return new URLSearchParams(location.search).get('v');
    }
    const m = location.pathname.match(/^\/shorts\/([A-Za-z0-9_-]{11})/);
    if (m) return m[1];
    return null;
  }

  function watchItem(videoId) {
    const item = {
      videoId,
      title: '',
      channelId: '',
      handle: '',
      channelName: ''
    };
    const titleEl = document.querySelector('ytd-watch-metadata h1 yt-formatted-string, ytd-watch-metadata h1, #title h1 yt-formatted-string');
    if (titleEl) item.title = cleanText(titleEl.innerText || titleEl.textContent || '').slice(0, 240);
    if (!item.title) item.title = cleanText(document.title.replace(/\s*-\s*YouTube\s*$/, '')).slice(0, 240);
    const owner = document.querySelector('ytd-watch-metadata #owner ytd-channel-name a, ytd-video-owner-renderer ytd-channel-name a, #owner ytd-channel-name a');
    if (owner) {
      const href = owner.getAttribute('href') || '';
      const hm = href.match(/\/channel\/(UC[A-Za-z0-9_-]{20,})/);
      if (hm) item.channelId = hm[1];
      const hh = href.match(/\/@([^/?#]+)/);
      if (hh) item.handle = '@' + hh[1].toLowerCase();
      const name = cleanText(owner.innerText || owner.textContent || '');
      if (name) item.channelName = name.slice(0, 80);
    }
    applyCachedMeta(item);
    return item;
  }

  function renderWatchBanner(item, res) {
    let banner = document.getElementById('aiyb-watch-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'aiyb-watch-banner';
      banner.className = 'aiyb-banner';
    }
    banner.textContent = '';
    const head = document.createElement('div');
    head.className = 'aiyb-banner-head';
    const tag = document.createElement('span');
    tag.className = 'aiyb-tag';
    tag.textContent = 'IA';
    const title = document.createElement('strong');
    title.textContent = 'AIYBBloc — cette vidéo est signalée comme générée ou modifiée par IA';
    head.appendChild(tag);
    head.appendChild(title);
    banner.appendChild(head);
    banner.appendChild(buildReasons(res.reasons));
    const actions = document.createElement('div');
    actions.className = 'aiyb-actions';
    actions.appendChild(makeButton('Voir quand même', 'show', { 'data-aiyb-vid': item.videoId }));
    const attrs = channelAttrs({ item });
    if (attrs['data-aiyb-keys']) actions.appendChild(makeButton('Ne plus filtrer cette chaîne', 'allow', attrs));
    banner.appendChild(actions);

    const anchor = document.querySelector('ytd-watch-metadata');
    if (anchor && anchor.parentElement) {
      banner.classList.remove('aiyb-banner-floating');
      if (banner.previousElementSibling !== anchor && banner.parentElement !== anchor.parentElement) {
        anchor.parentElement.insertBefore(banner, anchor);
      }
    } else if (!banner.isConnected) {
      banner.classList.add('aiyb-banner-floating');
      document.body.appendChild(banner);
    }
  }

  function removeWatchBanner() {
    const b = document.getElementById('aiyb-watch-banner');
    if (b && b.parentElement) b.parentElement.removeChild(b);
  }

  function updateWatchPage() {
    if (!state.settings.enabled || !state.settings.showWatchBanner) {
      removeWatchBanner();
      watchRendered = { videoId: null, sig: '' };
      return;
    }
    const videoId = currentWatchVideoId();
    if (!videoId) {
      removeWatchBanner();
      watchRendered = { videoId: null, sig: '' };
      return;
    }
    const item = watchItem(videoId);
    const res = AIYB.evaluateItem(item, {
      settings: state.settings,
      filters: state.filters,
      labels: state.labels,
      learned: state.learned,
      userBlock: state.userBlock,
      userAllow: state.userAllow
    });
    const show = res.blocked && !state.shown.has(videoId);
    const sig = [videoId, show ? '1' : '0', res.reasons.map((r) => r.source + '|' + r.label).join(';')].join('#');
    if (show) {
      if (watchRendered.sig !== sig || !document.getElementById('aiyb-watch-banner')) {
        renderWatchBanner(item, res);
        watchRendered = { videoId, sig };
      }
      if (fieldNeeded(item) && state.settings.useLabels) queueLookup(item, true);
    } else {
      removeWatchBanner();
      watchRendered = { videoId, sig };
      if (fieldNeeded(item) && state.settings.useLabels) queueLookup(item, true);
    }
  }

  /* ----------------------------- boucle ----------------------------- */

  function scan() {
    scanTimer = null;
    if (!started) return;
    // Nettoyage des cartes retirées par YouTube (virtualisation / navigation SPA) :
    // on retire aussi nos encarts pour ne pas laisser d'éléments orphelins.
    for (const [vid, set] of cardsByVid) {
      for (const el of set) {
        if (el.isConnected) continue;
        const st = cardState.get(el);
        if (st) {
          removeCardDecor(st);
          cardState.delete(el);
        }
        set.delete(el);
      }
      if (!set.size) cardsByVid.delete(vid);
    }
    if (!state.settings.enabled) {
      for (const set of cardsByVid.values()) {
        for (const el of set) {
          const st = cardState.get(el);
          if (st) applyVerdict(st, { blocked: false, verdict: 'off', reasons: [], score: 0 });
        }
      }
      removeWatchBanner();
      return;
    }
    const cards = collectCards();
    for (const el of cards) processCard(el);
    updateWatchPage();
  }

  function scheduleScan(delay) {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scan();
    }, typeof delay === 'number' ? delay : 160);
  }

  function findCardsForVid(vid) {
    const set = cardsByVid.get(vid);
    if (!set) return [];
    const out = [];
    for (const el of set) {
      if (el.isConnected) out.push(el);
      else set.delete(el);
    }
    return out;
  }

  function onDocumentClick(ev) {
    const target = ev.target && ev.target.closest ? ev.target.closest('[data-aiyb-act]') : null;
    if (!target) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = target.getAttribute('data-aiyb-act');
    const vid = target.getAttribute('data-aiyb-vid') || '';
    if (act === 'show' && vid) {
      state.shown.add(vid);
      saveShown();
      queueStat('shown', 1);
      for (const el of findCardsForVid(vid)) {
        const st = cardState.get(el);
        if (st) { st.sig = ''; processCard(el); }
      }
      if (currentWatchVideoId() === vid) {
        removeWatchBanner();
        watchRendered = { videoId: vid, sig: '' };
      }
      scheduleScan(30);
    } else if (act === 'allow') {
      const keys = (target.getAttribute('data-aiyb-keys') || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!keys.length) return;
      for (const k of keys) { state.userAllow.add(k); state.userBlock.delete(k); }
      sendMessage({ type: 'markChannel', list: 'userAllow', action: 'add', keys });
      scheduleScan(30);
    }
  }

  function patchHistory() {
    for (const method of ['pushState', 'replaceState']) {
      const orig = history[method];
      if (typeof orig !== 'function' || orig.__aiyb) continue;
      const wrapped = function () {
        const ret = orig.apply(this, arguments);
        onUrlMaybeChanged();
        return ret;
      };
      wrapped.__aiyb = true;
      history[method] = wrapped;
    }
  }

  function onUrlMaybeChanged() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    watchRendered = { videoId: null, sig: '', counted: false };
    scheduleScan(180);
  }

  function start() {
    if (started) return;
    started = true;
    patchHistory();
    window.addEventListener('yt-navigate-finish', onUrlMaybeChanged);
    window.addEventListener('popstate', onUrlMaybeChanged);
    document.addEventListener('click', onDocumentClick, true);
    const mo = new MutationObserver(() => scheduleScan(220));
    try {
      mo.observe(document.documentElement, { childList: true, subtree: true });
    } catch (_) {
      /* ignore */
    }
    setInterval(() => {
      onUrlMaybeChanged();
      scan();
    }, 2500);
    scheduleScan(100);
  }

  document.addEventListener('DOMContentLoaded', () => { refreshStateFromStorage().then(start); }, { once: true });
  try {
    chrome.storage.onChanged.addListener(onStorageChanged);
  } catch (_) {
    /* ignore */
  }
  refreshStateFromStorage().then(() => {
    if (document.readyState !== 'loading') start();
  });
})();
