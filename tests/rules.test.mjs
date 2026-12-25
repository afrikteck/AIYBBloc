import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
require('../src/lib/rules.js');
const AIYB = globalThis.AIYB;

const manifest = JSON.parse(readFileSync(join(here, '..', 'filters', 'manifest.json'), 'utf8'));
const aiFixture = JSON.parse(readFileSync(join(here, 'fixtures', 'next_ai_label.json'), 'utf8'));

function filtersWith(overrides) {
  return AIYB.compileFilters(Object.assign({}, manifest, overrides));
}

test('parseVideoId reconnaît les formats YouTube', () => {
  assert.equal(AIYB.parseVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10'), 'dQw4w9WgXcQ');
  assert.equal(AIYB.parseVideoId('/watch?v=z8Dz-IFFFY4'), 'z8Dz-IFFFY4');
  assert.equal(AIYB.parseVideoId('/shorts/abcdefghijk?feature=share'), 'abcdefghijk');
  assert.equal(AIYB.parseVideoId('https://youtu.be/z8Dz-IFFFY4'), 'z8Dz-IFFFY4');
  assert.equal(AIYB.parseVideoId('/@handle'), null);
  assert.equal(AIYB.parseVideoId(''), null);
});

test('normalisation des handles et clés de chaîne', () => {
  assert.equal(AIYB.normalizeHandle('/@QajarJazz'), '@qajarjazz');
  assert.equal(AIYB.normalizeHandle('https://www.youtube.com/@MaChaine'), '@machaine');
  assert.equal(AIYB.normalizeHandle('/channel/UC6Xw8Jrwf009nHTV165UuQw'), '');
  const keys = AIYB.channelKeys({ channelId: 'UC6Xw8Jrwf009nHTV165UuQw', handle: '/@QajarJazz', channelName: 'Qajar  Jazz' }, true);
  assert.deepEqual(keys, ['id:UC6Xw8Jrwf009nHTV165UuQw', 'h:@qajarjazz', 'n:qajar jazz']);
});

test('manifeste embarqué valide et règles compilées', () => {
  assert.equal(AIYB.validateManifest(manifest), null);
  assert.equal(AIYB.validateManifest({}), 'schema doit valoir 1');
  const compiled = AIYB.compileFilters(manifest);
  assert.ok(compiled.channels instanceof Map === false);
  assert.ok(compiled.titleRules.length >= 5);
  assert.ok(compiled.channelNameRules.length >= 1);
  assert.ok(compiled.label.articleIds.includes('15447836'));
  assert.ok(manifest.education && Array.isArray(manifest.education.channels));
  assert.ok(compiled.educationChannels.size >= 10);
  assert.ok(compiled.educationRe instanceof RegExp);
  assert.ok(compiled.channelEducationRe instanceof RegExp);
});

test('label officiel : bloque même sans autre signal', () => {
  const res = AIYB.evaluateItem(
    { videoId: 'z8Dz-IFFFY4', title: 'Iranian Jazz', channelId: 'UC6Xw8Jrwf009nHTV165UuQw', handle: '@qajarjazz' },
    { settings: AIYB.DEFAULT_SETTINGS, filters: filtersWith({}), labels: { 'z8Dz-IFFFY4': { ai: true, ts: Date.now() } } }
  );
  assert.equal(res.verdict, 'block');
  assert.equal(res.reasons[0].source, 'label');
});

test('label absent ou false ne bloque pas', () => {
  const res = AIYB.evaluateItem(
    { videoId: 'v1wjMpVRyzE', title: 'Une vidéo normale', channelId: 'UCxyz', handle: '@normal' },
    { settings: AIYB.DEFAULT_SETTINGS, filters: filtersWith({}), labels: { v1wjMpVRyzE: { ai: false, ts: Date.now() } } }
  );
  assert.equal(res.verdict, 'none');
});

test('liste de chaînes : id, handle et allowlist', () => {
  const fx = filtersWith({
    channels: [
      { id: 'UC09OjGkeQzJqo9TePo6xMWw', handle: '@charlesaiart', name: 'Charles AI Art', reason: 'test' }
    ],
    allow: { channels: [{ id: 'UC0000000000000000000AAA' }] }
  });
  const ctx = { settings: AIYB.DEFAULT_SETTINGS, filters: fx, labels: {} };
  assert.equal(AIYB.evaluateItem({ videoId: 'aaaaaaaaaaa', title: 'x', channelId: 'UC09OjGkeQzJqo9TePo6xMWw' }, ctx).verdict, 'block');
  assert.equal(AIYB.evaluateItem({ videoId: 'aaaaaaaaaaa', title: 'x', handle: '@CharlesAIArt' }, ctx).verdict, 'block');
  assert.equal(AIYB.evaluateItem({ videoId: 'aaaaaaaaaaa', title: 'x', channelName: 'charles ai art' }, ctx).verdict, 'block');
  const allowed = AIYB.evaluateItem(
    { videoId: 'bbbbbbbbbbb', title: 'x', channelId: 'UC0000000000000000000AAA' },
    Object.assign({}, ctx, { labels: { bbbbbbbbbbb: { ai: true, ts: Date.now() } } })
  );
  assert.equal(allowed.verdict, 'allow');
  assert.equal(allowed.blocked, false);
});

test('mots-clés de titre : vrais positifs et faux positifs', () => {
  const fx = filtersWith({ channels: [] });
  const ctx = { settings: AIYB.DEFAULT_SETTINGS, filters: fx, labels: {} };
  const blocked = [
    'TIMBER | African Makossa x Amapiano | AI Music Video 2026',
    'Musique générée par IA pour dormir',
    'Top AI Songs 2027',
    'Ma chanson créée par IA',
    'Best of Suno AI tracks',
    'Une histoire #aiart',
    'Film fantastique IA — Le Royaume oublié',
    'Documentaire animalier généré par IA',
    'Dessin IA : portrait de village',
    'AI documentary: the hidden city',
    'AI drawing timelapse',
    'AI anime episode 1'
  ];
  for (const title of blocked) {
    const r = AIYB.evaluateItem({ videoId: 'aaaaaaaaaaa', title, channelId: 'UCx' }, ctx);
    assert.equal(r.verdict, 'block', 'devrait bloquer : ' + title);
  }
  const notBlocked = [
    'Iranian Jazz • Like Tears In Rain | 1 Hour Lofi Jazz Fusion',
    'How to Create Songs with AI (Tutorial)',
    'AI news: the latest models explained',
    'AI Music Tutorial for Beginners',
    'Suno AI tutorial : créer une chanson étape par étape',
    'Comment créer une musique avec l’IA ?',
    'Midjourney review 2026',
    'Tutoriel Suno AI pour débutants (2026)',
    '18 astuces pour Midjourney V9',
    'Actus IA : encore une semaine complète de nouveautés',
    'Comment j’ai gagné avec la musique générée par IA',
    'Suno v6 + Seedance 2.5 is NUTS at Making AI Music Videos',
    'Dessin IA : tutoriel pour débutants',
    'AI drawing tutorial for beginners',
    'Documentaire IA : décryptage d’un film généré par IA',
    'Film sur l’IA : les enjeux',
    'Documentaire sur l’intelligence artificielle',
    'Histoire de France : la Révolution',
    'ASMR pluie et orage'
  ];
  for (const title of notBlocked) {
    const r = AIYB.evaluateItem({ videoId: 'aaaaaaaaaaa', title, channelId: 'UCx' }, ctx);
    assert.notEqual(r.verdict, 'block', 'ne doit pas bloquer : ' + title);
  }
});

test('mots-clés : exceptions tutorial / how to', () => {
  const fx = filtersWith({
    channels: [],
    keywords: {
      title: [{ pattern: '\\bai\\s+music\\b', exclude: '\\b(?:tutorial|how\\s+to|guide|review)\\b', weight: 0.9, reason: 'test' }]
    }
  });
  const ctx = { settings: AIYB.DEFAULT_SETTINGS, filters: fx, labels: {} };
  assert.equal(AIYB.evaluateItem({ videoId: 'aaaaaaaaaaa', title: 'AI Music Video 2026', channelId: 'UCx' }, ctx).verdict, 'block');
  assert.notEqual(AIYB.evaluateItem({ videoId: 'aaaaaaaaaaa', title: 'AI Music Tutorial for Beginners', channelId: 'UCx' }, ctx).verdict, 'block');
  assert.notEqual(AIYB.evaluateItem({ videoId: 'aaaaaaaaaaa', title: 'How to make AI music with Suno', channelId: 'UCx' }, ctx).verdict, 'block');
});

test('contenus pédagogiques et actualités IA : jamais filtrés, même avec label', () => {
  const fx = filtersWith({});
  assert.ok(fx.educationRe instanceof RegExp);
  assert.ok(fx.educationChannels.size > 0);
  const eduChan = manifest.education.channels[0];
  const ctx = {
    settings: AIYB.DEFAULT_SETTINGS,
    filters: fx,
    labels: {
      edu00000001: { ai: true, ts: Date.now() },
      tut00000001: { ai: true, ts: Date.now() },
      gen00000001: { ai: true, ts: Date.now() }
    },
    learned: { 'id:UCedu': ['a', 'b'] }
  };
  const eduVideo = AIYB.evaluateItem(
    { videoId: 'edu00000001', title: 'Suno v6.1 est arrivé !', channelId: eduChan.id, handle: eduChan.handle, channelName: eduChan.name },
    ctx
  );
  assert.equal(eduVideo.blocked, false);
  assert.equal(eduVideo.educational, true);
  const tutorial = AIYB.evaluateItem(
    { videoId: 'tut00000001', title: 'Tutoriel Suno AI pour débutants (2026)', channelId: 'UC09OjGkeQzJqo9TePo6xMWw' },
    ctx
  );
  assert.equal(tutorial.blocked, false);
  const generated = AIYB.evaluateItem(
    { videoId: 'gen00000001', title: 'TIMBER | African Makossa x Amapiano | AI Music Video 2026', channelId: 'UC09OjGkeQzJqo9TePo6xMWw' },
    ctx
  );
  assert.equal(generated.blocked, true);
  for (const title of [
    'COURS (2026) – Un thriller de survie',
    'HE’S A BILLIONAIRE DISGUISED AS A JANITOR TO TEST HER LOVE!',
    'Naruto vs Boruto | Full Fight (Fan AI Animation)'
  ]) {
    const r = AIYB.evaluateItem({ videoId: 'gen00000001', title, channelId: 'UCzzz' }, ctx);
    assert.equal(r.blocked, true, 'ne doit pas être exempté : ' + title);
  }
  const manual = AIYB.evaluateItem(
    { videoId: 'edu00000001', title: 'Tutoriel Suno', channelId: eduChan.id },
    Object.assign({}, ctx, { userBlock: ['id:' + eduChan.id] })
  );
  assert.equal(manual.blocked, true);
});

test('chaînes apprises : seuil et exclusion du nom seul', () => {
  const fx = filtersWith({ channels: [] });
  const ctx = {
    settings: AIYB.DEFAULT_SETTINGS,
    filters: fx,
    labels: {},
    learned: { 'id:UCx': ['vid1', 'vid2'], 'h:@y': ['v1'], 'n:nom': ['a', 'b', 'c', 'd'] }
  };
  assert.equal(AIYB.evaluateItem({ videoId: 'ccccccccccc', title: 'x', channelId: 'UCx' }, ctx).verdict, 'block');
  assert.notEqual(AIYB.evaluateItem({ videoId: 'ccccccccccc', title: 'x', handle: '@y' }, ctx).verdict, 'block');
  assert.notEqual(AIYB.evaluateItem({ videoId: 'ccccccccccc', title: 'x', channelName: 'nom' }, ctx).verdict, 'block');
  const strict = Object.assign({}, ctx, { settings: Object.assign({}, AIYB.DEFAULT_SETTINGS, { learnedThreshold: 3 }) });
  assert.notEqual(AIYB.evaluateItem({ videoId: 'ccccccccccc', title: 'x', channelId: 'UCx' }, strict).verdict, 'block');
});

test('blocage manuel utilisateur et priorité des réglages', () => {
  const fx = filtersWith({ channels: [] });
  const ctx = { settings: AIYB.DEFAULT_SETTINGS, filters: fx, labels: {}, userBlock: ['id:UCx', 'h:@z'] };
  assert.equal(AIYB.evaluateItem({ videoId: 'aaaaaaaaaaa', title: 'x', channelId: 'UCx' }, ctx).verdict, 'block');
  assert.equal(AIYB.evaluateItem({ videoId: 'aaaaaaaaaaa', title: 'x', handle: '@z' }, ctx).verdict, 'block');
  const off = Object.assign({}, ctx, { settings: Object.assign({}, AIYB.DEFAULT_SETTINGS, { enabled: false }) });
  assert.equal(AIYB.evaluateItem({ videoId: 'aaaaaaaaaaa', title: 'x', channelId: 'UCx' }, off).blocked, false);
  const noKw = Object.assign({}, ctx, {
    settings: Object.assign({}, AIYB.DEFAULT_SETTINGS, { useKeywords: false }),
    labels: {}
  });
  assert.equal(AIYB.evaluateItem({ videoId: 'aaaaaaaaaaa', title: 'AI Music Video', channelId: 'UCother' }, noKw).verdict, 'none');
});

test('parseNext : label IA, métadonnées et portée', () => {
  const info = AIYB.parseNext(aiFixture);
  assert.equal(info.disclosure, true);
  assert.equal(info.channelId, 'UC6Xw8Jrwf009nHTV165UuQw');
  assert.equal(info.handle, '@qajarjazz');
  assert.equal(info.channelName, 'Qajar Jazz');
  assert.match(info.title, /Iranian Jazz/);
});

test('parseNext : auto-dub (15569972) et sidebar (secondaryResults) ignorés', () => {
  const autodub = {
    contents: { twoColumnWatchNextResults: { results: { results: { contents: [] } }, secondaryResults: { secondaryResults: { results: [] } } } },
    engagementPanels: [
      { engagementPanelSectionListRenderer: { content: { structuredDescriptionContentRenderer: { items: [
        { howThisWasMadeSectionViewModel: { bodyText: { runs: [{ text: 'Certaines pistes audio ont été générées automatiquement' }], commandRuns: [{ onTap: { innertubeCommand: { urlEndpoint: { url: '//support.google.com/youtube/answer/15569972' } } } }] } } }
      ] } } } }
    ]
  };
  assert.equal(AIYB.parseNext(autodub).disclosure, false);

  const sidebarOnly = {
    contents: {
      twoColumnWatchNextResults: {
        results: { results: { contents: [] } },
        secondaryResults: {
          secondaryResults: {
            results: [
              { structuredDescriptionContentRenderer: { items: [
                { howThisWasMadeSectionViewModel: { bodyUrl: '//support.google.com/youtube/answer/15447836' } }
              ] } }
            ]
          }
        }
      }
    }
  };
  assert.equal(AIYB.parseNext(sidebarOnly).disclosure, null);
});

test('parseNext : un lien vers l’article dans la description ne déclenche pas le label', () => {
  const descOnly = {
    engagementPanels: [
      { engagementPanelSectionListRenderer: { content: { structuredDescriptionContentRenderer: { items: [
        { expandableVideoDescriptionBodyRenderer: { descriptionBodyText: { runs: [
          { text: 'Tutoriel : comprendre le label IA https://support.google.com/youtube/answer/15447836' }
        ] } } }
      ] } } } }
    ]
  };
  assert.equal(AIYB.parseNext(descOnly).disclosure, false);
});

test('parseNext : libellé résiduel listItemViewModel.trailingLabel reconnu', () => {
  const trailing = {
    engagementPanels: [
      { engagementPanelSectionListRenderer: { content: { structuredDescriptionContentRenderer: { items: [
        { listItemViewModel: {
          title: { content: 'Comment cette vidéo a été réalisée' },
          trailingLabel: { content: 'Des sons ou des images ont été modifiés ou entièrement générés', commandRuns: [
            { onTap: { innertubeCommand: { urlEndpoint: { url: '//support.google.com/youtube/answer/15447836?hl=fr' } } } }
          ] }
        } }
      ] } } } }
    ]
  };
  assert.equal(AIYB.parseNext(trailing).disclosure, true);
});

test('parseNext : howThisWasMade sans article IA (auto-dub) reste neutre', () => {
  const autodub = {
    engagementPanels: [
      { engagementPanelSectionListRenderer: { content: { structuredDescriptionContentRenderer: { items: [
        { howThisWasMadeSectionViewModel: { bodyText: { commandRuns: [
          { onTap: { innertubeCommand: { urlEndpoint: { url: '//support.google.com/youtube/answer/15569972' } } } }
        ] } } }
      ] } } } }
    ]
  };
  assert.equal(AIYB.parseNext(autodub).disclosure, false);
});

test('manifeste : chaînes uniques, identifiants valides et mots-clés compilables', () => {
  const seenIds = new Set();
  const seenHandles = new Set();
  for (const c of manifest.channels) {
    if (typeof c === 'string') { seenIds.add(c); continue; }
    assert.ok(c && typeof c === 'object');
    assert.ok(c.id || c.handle || c.name, 'entrée de chaîne vide');
    if (c.id) {
      assert.match(c.id, /^UC[A-Za-z0-9_-]{22}$/, 'identifiant de chaîne invalide : ' + c.id);
      assert.ok(!seenIds.has(c.id), 'chaîne dupliquée : ' + c.id);
      seenIds.add(c.id);
    }
    if (c.handle) {
      assert.ok(c.handle.startsWith('@') && c.handle.length > 1, 'handle invalide : ' + c.handle);
      const key = c.handle.toLowerCase();
      assert.ok(!seenHandles.has(key), 'handle dupliqué : ' + c.handle);
      seenHandles.add(key);
    }
  }
  const fx = AIYB.compileFilters(manifest);
  assert.ok(fx.titleRules.length >= 5);
  for (const rule of fx.titleRules.concat(fx.channelNameRules)) {
    assert.ok(rule.weight >= 0.1 && rule.weight <= 1);
    assert.ok(rule.re instanceof RegExp);
  }
});

test('manifeste : entrées malformées rejetées ou ignorées sans casser', () => {
  assert.equal(AIYB.validateManifest({ schema: 1, version: 'x', channels: 'oops' }), 'channels doit être une liste');
  assert.equal(AIYB.validateManifest({ schema: 1, version: 'x', keywords: { title: 'oops' } }), 'keywords.title invalide');
  assert.equal(AIYB.validateManifest({ schema: 1, version: 'x', education: 'oops' }), 'education invalide');
  assert.equal(AIYB.validateManifest({ schema: 1, version: 'x', education: { exclude: 42 } }), 'education.exclude invalide');
  assert.equal(AIYB.validateManifest({ schema: 1, version: 'x', education: { channels: 'oops' } }), 'education.channels invalide');
  const fx = AIYB.compileFilters({
    schema: 1, version: 'bad', channels: [null, 42, { id: 'trop-court' }, { handle: '@ok' }],
    keywords: { title: [{ pattern: '(((' }, { pattern: 'ok', weight: 9, reason: 'test' }] }
  });
  assert.equal(fx.channels.size, 1);
  assert.equal(fx.titleRules.length, 1);
  assert.equal(fx.titleRules[0].weight, 1);
});

test('extractInitialData et extractInnertubeConfig', () => {
  const html = 'x<script>var ytInitialData = {"a":{"b":"} \\" {"}};</script>'
    + '{"INNERTUBE_API_KEY":"KEY123","INNERTUBE_CLIENT_VERSION":"2.2026","VISITOR_DATA":"VIS"}';
  const data = AIYB.extractInitialData(html);
  assert.deepEqual(data, { a: { b: '} " {' } });
  const cfg = AIYB.extractInnertubeConfig(html);
  assert.equal(cfg.key, 'KEY123');
  assert.equal(cfg.clientVersion, '2.2026');
  assert.equal(cfg.visitorData, 'VIS');
});
