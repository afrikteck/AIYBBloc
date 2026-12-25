/*
 * AIYBBloc — logique partagée (règles, évaluation, lecture des réponses YouTube).
 * Fichier volontairement autonome : chargé dans le service worker (importScripts)
 * et dans les content scripts avant content.js.
 */
(function (root) {
  'use strict';

  const AIYB = root.AIYB || (root.AIYB = {});

  const DISCLOSURE_ARTICLE = '15447836';
  const AUTODUB_ARTICLE = '15569972';

  AIYB.DEFAULT_SETTINGS = {
    enabled: true,
    mode: 'hide',
    threshold: 0.8,
    useLabels: true,
    useChannels: true,
    useKeywords: true,
    useLearned: true,
    learnedThreshold: 2,
    labelTtlDays: 7,
    filterTtlHours: 6,
    showWatchBanner: true,
    locale: 'fr',
    gl: 'FR',
    updateUrl: 'https://raw.githubusercontent.com/afrikteck/AIYBBloc/main/filters/manifest.json'
  };

  AIYB.DEFAULT_LABEL_RULES = {
    articleIds: [DISCLOSURE_ARTICLE],
    excludeArticleIds: [AUTODUB_ARTICLE],
    phrases: [
      'Altered or synthetic content',
      'Sound or visuals were significantly edited or digitally generated',
      'Des sons ou des images ont été modifiés ou entièrement générés'
    ]
  };

  AIYB.EMPTY_FILTERS = Object.freeze({
    version: 'aucune',
    updated: null,
    channels: { byId: new Map(), byHandle: new Map(), byName: new Map(), size: 0 },
    allow: { byId: new Map(), byHandle: new Map(), byName: new Map(), size: 0 },
    educationChannels: { byId: new Map(), byHandle: new Map(), byName: new Map(), size: 0 },
    educationRe: null,
    channelEducationRe: null,
    titleRules: [],
    channelNameRules: [],
    label: AIYB.DEFAULT_LABEL_RULES,
    raw: null
  });

  function parseVideoId(value) {
    if (!value || typeof value !== 'string') return null;
    const s = value.trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
    let m = s.match(/[?&]v=([A-Za-z0-9_-]{11})/);
    if (m) return m[1];
    m = s.match(/\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
    if (m) return m[1];
    m = s.match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
    if (m) return m[1];
    return null;
  }

  function normalizeHandle(value) {
    if (!value || typeof value !== 'string') return '';
    let s = value.trim().toLowerCase();
    if (!s) return '';
    const slash = s.indexOf('/@');
    if (slash >= 0) s = s.slice(slash + 1);
    if (s.startsWith('/channel/')) return '';
    if (s.startsWith('@')) return s;
    if (/^[a-z0-9._-]+$/.test(s)) return '@' + s;
    return '';
  }

  function normalizeName(value) {
    return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function channelKeys(item, includeName) {
    const keys = [];
    if (!item) return keys;
    if (item.channelId) keys.push('id:' + String(item.channelId).trim());
    const h = normalizeHandle(item.handle);
    if (h) keys.push('h:' + h);
    if (includeName && item.channelName) {
      const n = normalizeName(item.channelName);
      if (n) keys.push('n:' + n);
    }
    return keys;
  }

  function emptyChannelSet() {
    return { byId: new Map(), byHandle: new Map(), byName: new Map(), size: 0 };
  }

  function addChannelEntries(set, entries) {
    if (!Array.isArray(entries)) return;
    for (const raw of entries) {
      let entry;
      if (typeof raw === 'string') entry = { id: raw };
      else if (raw && typeof raw === 'object') entry = raw;
      else continue;
      const clean = {
        reason: typeof entry.reason === 'string' ? entry.reason.slice(0, 160) : '',
        added: typeof entry.added === 'string' ? entry.added.slice(0, 10) : ''
      };
      let added = false;
      if (entry.id) {
        const id = String(entry.id).trim();
        if (/^UC[A-Za-z0-9_-]{20,}$/.test(id)) { set.byId.set(id, clean); added = true; }
      }
      const h = normalizeHandle(entry.handle);
      if (h) { set.byHandle.set(h, clean); added = true; }
      if (entry.name) {
        const n = normalizeName(entry.name);
        if (n) { set.byName.set(n, clean); added = true; }
      }
      if (added) set.size += 1;
    }
  }

  function compileKeywordRules(list) {
    const rules = [];
    if (!Array.isArray(list)) return rules;
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      if (typeof raw.pattern !== 'string' || !raw.pattern) continue;
      if (raw.pattern.length > 400) continue;
      const flags = typeof raw.flags === 'string' ? raw.flags.replace(/[^imsu]/g, '') || 'iu' : 'iu';
      let re;
      try {
        re = new RegExp(raw.pattern, flags);
      } catch (_) {
        continue;
      }
      // Exceptions optionnelles : « AI Music Tutorial » ou « comment créer un
      // son avec l'IA » ne sont pas des contenus générés par IA.
      let notRe = null;
      if (typeof raw.exclude === 'string' && raw.exclude && raw.exclude.length <= 2000) {
        try {
          notRe = new RegExp(raw.exclude, flags);
        } catch (_) {
          notRe = null;
        }
      }
      const w = Number(raw.weight);
      rules.push({
        re,
        notRe,
        source: raw.pattern,
        reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 140) : 'Mot-clé',
        weight: Number.isFinite(w) ? Math.min(1, Math.max(0.1, w)) : 0.9
      });
    }
    return rules;
  }

  function compileFilters(manifest) {
    const m = manifest && typeof manifest === 'object' ? manifest : {};
    const channels = emptyChannelSet();
    const allow = emptyChannelSet();
    const educationChannels = emptyChannelSet();
    addChannelEntries(channels, m.channels);
    if (m.allow && Array.isArray(m.allow.channels)) addChannelEntries(allow, m.allow.channels);
    const education = m.education && typeof m.education === 'object' && !Array.isArray(m.education) ? m.education : {};
    if (Array.isArray(education.channels)) addChannelEntries(educationChannels, education.channels);
    let educationRe = null;
    if (typeof education.exclude === 'string' && education.exclude && education.exclude.length <= 4000) {
      try {
        educationRe = new RegExp(education.exclude, 'iu');
      } catch (_) {
        educationRe = null;
      }
    }
    let channelEducationRe = null;
    if (typeof education.channelExclude === 'string' && education.channelExclude && education.channelExclude.length <= 4000) {
      try {
        channelEducationRe = new RegExp(education.channelExclude, 'iu');
      } catch (_) {
        channelEducationRe = null;
      }
    }
    const kw = m.keywords && typeof m.keywords === 'object' ? m.keywords : {};
    const label = Object.assign({}, AIYB.DEFAULT_LABEL_RULES, m.youtubeLabel && typeof m.youtubeLabel === 'object' ? m.youtubeLabel : {});
    if (!Array.isArray(label.articleIds) || !label.articleIds.length) label.articleIds = [DISCLOSURE_ARTICLE];
    if (!Array.isArray(label.excludeArticleIds)) label.excludeArticleIds = [AUTODUB_ARTICLE];
    if (!Array.isArray(label.phrases)) label.phrases = AIYB.DEFAULT_LABEL_RULES.phrases;
    return {
      version: typeof m.version === 'string' ? m.version : 'sans-version',
      updated: typeof m.updated === 'string' ? m.updated : null,
      channels,
      allow,
      educationChannels,
      educationRe,
      channelEducationRe,
      titleRules: compileKeywordRules(kw.title),
      channelNameRules: compileKeywordRules(kw.channelName),
      label,
      raw: m
    };
  }

  function validateManifest(m) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return 'objet attendu';
    if (m.schema !== 1) return 'schema doit valoir 1';
    if (typeof m.version !== 'string' || !m.version) return 'version manquante';
    if (m.channels !== undefined && !Array.isArray(m.channels)) return 'channels doit être une liste';
    if (m.channels && m.channels.length > 250000) return 'channels trop volumineux';
    if (m.keywords !== undefined) {
      if (!m.keywords || typeof m.keywords !== 'object' || Array.isArray(m.keywords)) return 'keywords invalide';
      for (const k of ['title', 'channelName']) {
        if (m.keywords[k] !== undefined && !Array.isArray(m.keywords[k])) return 'keywords.' + k + ' invalide';
        if (Array.isArray(m.keywords[k]) && m.keywords[k].length > 500) return 'keywords.' + k + ' trop nombreux';
      }
    }
    if (m.allow !== undefined && (typeof m.allow !== 'object' || Array.isArray(m.allow))) return 'allow invalide';
    if (m.allow && m.allow.channels !== undefined && !Array.isArray(m.allow.channels)) return 'allow.channels invalide';
    if (m.education !== undefined) {
      if (!m.education || typeof m.education !== 'object' || Array.isArray(m.education)) return 'education invalide';
      if (m.education.channels !== undefined && !Array.isArray(m.education.channels)) return 'education.channels invalide';
      if (m.education.exclude !== undefined && typeof m.education.exclude !== 'string') return 'education.exclude invalide';
      if (typeof m.education.exclude === 'string' && m.education.exclude.length > 4000) return 'education.exclude trop long';
      if (m.education.channelExclude !== undefined && typeof m.education.channelExclude !== 'string') return 'education.channelExclude invalide';
      if (typeof m.education.channelExclude === 'string' && m.education.channelExclude.length > 4000) return 'education.channelExclude trop long';
    }
    return null;
  }

  function lookupChannelEntry(set, keys) {
    if (!set || !keys || !keys.length) return null;
    for (const k of keys) {
      if (k.startsWith('id:')) {
        const hit = set.byId.get(k.slice(3));
        if (hit) return hit;
      } else if (k.startsWith('h:')) {
        const hit = set.byHandle.get(k.slice(2));
        if (hit) return hit;
      } else if (k.startsWith('n:')) {
        const hit = set.byName.get(k.slice(2));
        if (hit) return hit;
      }
    }
    return null;
  }

  function toKeySet(value) {
    if (!value) return new Set();
    if (value instanceof Set) return value;
    if (Array.isArray(value)) return new Set(value);
    if (typeof value === 'object') {
      const s = new Set();
      for (const [k, v] of Object.entries(value)) if (v) s.add(k);
      return s;
    }
    return new Set();
  }

  function learnedCount(learned, key) {
    if (!learned) return 0;
    const v = learned[key];
    if (Array.isArray(v)) return v.length;
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  function evaluateItem(item, ctx) {
    const settings = Object.assign({}, AIYB.DEFAULT_SETTINGS, (ctx && ctx.settings) || {});
    const filters = (ctx && ctx.filters) || AIYB.EMPTY_FILTERS;
    const labels = (ctx && ctx.labels) || {};
    const learned = (ctx && ctx.learned) || {};
    const userBlock = toKeySet(ctx && ctx.userBlock);
    const userAllow = toKeySet(ctx && ctx.userAllow);
    const fullKeys = channelKeys(item, true);

    if (fullKeys.some((k) => userAllow.has(k)) || lookupChannelEntry(filters.allow, fullKeys)) {
      return { verdict: 'allow', blocked: false, allowlisted: true, score: 0, reasons: [] };
    }
    if (!settings.enabled) {
      return { verdict: 'off', blocked: false, allowlisted: false, score: 0, reasons: [] };
    }

    const title = String((item && item.title) || '');
    const chanName = String((item && item.channelName) || '');
    const manualBlock = fullKeys.some((k) => userBlock.has(k));

    // Contenus pédagogiques / actualités et innovations IA : on ne masque pas
    // les tutoriels, tests, présentations d'outils ou annonces, même si YouTube
    // a apposé le label IA (les démos y sont souvent étiquetées). Un blocage
    // manuel de chaîne reste prioritaire.
    if (!manualBlock) {
      let educational = !!lookupChannelEntry(filters.educationChannels, fullKeys);
      if (!educational && title && filters.educationRe) {
        filters.educationRe.lastIndex = 0;
        if (filters.educationRe.test(title)) educational = true;
      }
      const chanEduRe = filters.channelEducationRe || filters.educationRe;
      if (!educational && chanName && chanEduRe) {
        chanEduRe.lastIndex = 0;
        if (chanEduRe.test(chanName)) educational = true;
      }
      if (educational) {
        return { verdict: 'allow', blocked: false, allowlisted: true, educational: true, score: 0, reasons: [] };
      }
    }

    const reasons = [];
    const labelEntry = item && item.videoId ? labels[item.videoId] : null;
    if (settings.useLabels && labelEntry && labelEntry.ai === true) {
      reasons.push({ source: 'label', weight: 1, label: 'Label YouTube : sons ou images modifiés ou générés par IA' });
    }
    if (manualBlock) {
      reasons.push({ source: 'user-channel', weight: 1, label: 'Chaîne bloquée manuellement' });
    }
    if (settings.useChannels) {
      const hit = lookupChannelEntry(filters.channels, fullKeys);
      if (hit) {
        reasons.push({
          source: 'channel-list',
          weight: 0.95,
          label: 'Chaîne sur liste IA' + (hit.reason ? ' — ' + hit.reason : '')
        });
      }
    }
    if (settings.useLearned) {
      const need = Math.max(1, Number(settings.learnedThreshold) || 2);
      for (const k of fullKeys) {
        if (k.startsWith('n:')) continue;
        const n = learnedCount(learned, k);
        if (n >= need) {
          reasons.push({ source: 'learned', weight: 0.85, label: 'Chaîne apprise automatiquement (' + n + ' vidéos étiquetées)' });
          break;
        }
      }
    }
    if (settings.useKeywords) {
      if (title) {
        for (const rule of filters.titleRules) {
          rule.re.lastIndex = 0;
          if (!rule.re.test(title)) continue;
          if (rule.notRe) {
            rule.notRe.lastIndex = 0;
            if (rule.notRe.test(title)) continue;
          }
          reasons.push({ source: 'keyword-title', weight: rule.weight, label: 'Titre : ' + rule.reason });
        }
      }
      if (chanName) {
        for (const rule of filters.channelNameRules) {
          rule.re.lastIndex = 0;
          if (!rule.re.test(chanName)) continue;
          if (rule.notRe) {
            rule.notRe.lastIndex = 0;
            if (rule.notRe.test(chanName)) continue;
          }
          reasons.push({ source: 'keyword-channel', weight: rule.weight, label: 'Nom de chaîne : ' + rule.reason });
        }
      }
    }

    reasons.sort((a, b) => b.weight - a.weight);
    const unique = [];
    const seen = new Set();
    for (const r of reasons) {
      const key = r.source + '|' + r.label;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(r);
    }
    let score = 0;
    if (unique.length) {
      score = 1 - unique.reduce((p, r) => p * (1 - r.weight), 1);
    }
    const threshold = Number(settings.threshold);
    const limit = Number.isFinite(threshold) ? threshold : 0.8;
    const blocked = unique.length > 0 && score >= limit - 1e-9;
    return {
      verdict: blocked ? 'block' : unique.length ? 'warn' : 'none',
      blocked,
      allowlisted: false,
      score,
      reasons: unique
    };
  }

  /* ------------------------------------------------------------------ */
  /* Lecture des données InnerTube / ytInitialData                       */
  /* ------------------------------------------------------------------ */

  function collectStructuredDescriptions(data) {
    const found = [];
    let visited = 0;
    function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 60) return;
      if (++visited > 20000) return;
      if (Array.isArray(node)) {
        for (const v of node) walk(v, depth + 1);
        return;
      }
      for (const k of Object.keys(node)) {
        if (k === 'secondaryResults') continue; // ne jamais lire la colonne « à suivre »
        const v = node[k];
        if (k === 'structuredDescriptionContentRenderer') {
          found.push(v);
          continue;
        }
        if (v && typeof v === 'object') walk(v, depth + 1);
      }
    }
    walk(data, 0);
    return found;
  }

  function labelRulesFor(rules) {
    const r = rules && typeof rules === 'object' ? rules : AIYB.DEFAULT_LABEL_RULES;
    return {
      articleIds: Array.isArray(r.articleIds) && r.articleIds.length ? r.articleIds : [DISCLOSURE_ARTICLE],
      excludeArticleIds: Array.isArray(r.excludeArticleIds) ? r.excludeArticleIds : [AUTODUB_ARTICLE],
      phrases: Array.isArray(r.phrases) && r.phrases.length ? r.phrases : AIYB.DEFAULT_LABEL_RULES.phrases
    };
  }

  function collectLabelNodes(root, out, depth) {
    if (!root || typeof root !== 'object' || depth > 60) return;
    if (Array.isArray(root)) {
      for (const v of root) collectLabelNodes(v, out, depth + 1);
      return;
    }
    for (const k of Object.keys(root)) {
      if (k === 'secondaryResults') continue;
      const v = root[k];
      if (k === 'howThisWasMadeSectionViewModel') {
        if (v && typeof v === 'object') out.push(v);
        continue;
      }
      if (k === 'listItemViewModel' && v && typeof v === 'object' && v.trailingLabel) {
        out.push(v.trailingLabel);
        continue;
      }
      if (v && typeof v === 'object') collectLabelNodes(v, out, depth + 1);
    }
  }

  function labelNodeHasDisclosure(node, rules) {
    // On ne lit que le bloc « Comment cette vidéo a été réalisée » (ou le libellé
    // résiduel d'un élément), jamais toute la description : un créateur qui
    // colle un lien vers l'article d'aide dans sa description ne doit pas être
    // signalé comme contenu IA.
    let text;
    try {
      text = JSON.stringify(node);
    } catch (_) {
      return false;
    }
    if (!text) return false;
    if (rules.articleIds.some((id) => text.includes(String(id)))) return true;
    if (rules.excludeArticleIds.some((id) => text.includes(String(id)))) return false;
    const lower = text.toLowerCase();
    return rules.phrases.some((p) => p && lower.includes(String(p).toLowerCase()));
  }

  function joinTextRuns(node) {
    if (!node) return '';
    if (typeof node.simpleText === 'string') return node.simpleText;
    if (Array.isArray(node.runs)) return node.runs.map((r) => r.text || '').join('');
    if (node.content) return String(node.content);
    return '';
  }

  function parseNextMeta(data) {
    const out = { title: '', channelId: '', handle: '', channelName: '' };
    if (!data || typeof data !== 'object') return out;
    let visited = 0;
    function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 40) return;
      if (++visited > 20000) return;
      if (Array.isArray(node)) {
        for (const v of node) walk(v, depth + 1);
      } else {
        if (!out.title && node.videoPrimaryInfoRenderer && node.videoPrimaryInfoRenderer.title) {
          out.title = joinTextRuns(node.videoPrimaryInfoRenderer.title).slice(0, 200);
        }
        if (!out.channelId && node.videoSecondaryInfoRenderer) {
          const owner = node.videoSecondaryInfoRenderer.owner && node.videoSecondaryInfoRenderer.owner.videoOwnerRenderer;
          if (owner) {
            out.channelName = joinTextRuns(owner.title).slice(0, 160);
            const be = owner.navigationEndpoint && owner.navigationEndpoint.browseEndpoint;
            if (be) {
              if (be.browseId) out.channelId = String(be.browseId);
              out.handle = normalizeHandle(be.canonicalBaseUrl || '');
            }
          }
        }
        for (const k of Object.keys(node)) {
          if (k === 'secondaryResults') continue;
          const v = node[k];
          if (v && typeof v === 'object') walk(v, depth + 1);
        }
      }
    }
    walk(data, 0);
    return out;
  }

  function parseNext(data, labelRules) {
    const rules = labelRulesFor(labelRules);
    const meta = parseNextMeta(data);
    const subtrees = collectStructuredDescriptions(data);
    let disclosure = null;
    if (subtrees.length) {
      const labelNodes = [];
      for (const s of subtrees) collectLabelNodes(s, labelNodes, 0);
      disclosure = labelNodes.some((n) => labelNodeHasDisclosure(n, rules));
    }
    return Object.assign({ disclosure }, meta);
  }

  function extractInitialData(html) {
    if (typeof html !== 'string') return null;
    const markers = ['var ytInitialData = ', 'window["ytInitialData"] = ', 'ytInitialData"] = '];
    for (const marker of markers) {
      const at = html.indexOf(marker);
      if (at < 0) continue;
      const start = html.indexOf('{', at + marker.length - 1);
      if (start < 0) continue;
      const json = extractBalanced(html, start);
      if (!json) continue;
      try {
        return JSON.parse(json);
      } catch (_) {
        /* essaie le marqueur suivant */
      }
    }
    return null;
  }

  function extractBalanced(text, start) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return text.slice(start, i + 1);
      }
    }
    return null;
  }

  function extractInnertubeConfig(html) {
    if (typeof html !== 'string') return {};
    const key = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
    const version = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/);
    const visitor = html.match(/"VISITOR_DATA":"([^"]+)"/);
    const out = {};
    if (key) out.key = key[1];
    if (version) out.clientVersion = version[1];
    if (visitor) out.visitorData = visitor[1];
    return out;
  }

  function dayKey(ts) {
    const d = new Date(ts || Date.now());
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const j = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + j;
  }

  function channelLabel(entry) {
    if (!entry) return '';
    if (entry.channelName) return entry.channelName;
    if (entry.handle) return entry.handle;
    return entry.channelId || '';
  }

  AIYB.parseVideoId = parseVideoId;
  AIYB.normalizeHandle = normalizeHandle;
  AIYB.normalizeName = normalizeName;
  AIYB.channelKeys = channelKeys;
  AIYB.compileFilters = compileFilters;
  AIYB.validateManifest = validateManifest;
  AIYB.evaluateItem = evaluateItem;
  AIYB.parseNext = parseNext;
  AIYB.parseNextMeta = parseNextMeta;
  AIYB.extractInitialData = extractInitialData;
  AIYB.extractBalanced = extractBalanced;
  AIYB.extractInnertubeConfig = extractInnertubeConfig;
  AIYB.dayKey = dayKey;
  AIYB.channelLabel = channelLabel;
  AIYB.lookupChannelEntry = lookupChannelEntry;
})(globalThis);
