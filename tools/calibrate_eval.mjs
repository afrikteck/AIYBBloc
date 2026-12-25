#!/usr/bin/env node
// Évalue les filtres (hors label officiel) sur tools/out/calibration.json et
// liste les faux positifs : vidéos non labellisées IA mais bloquées par les
// mots-clés, la liste de chaînes ou les chaînes apprises.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const require = createRequire(import.meta.url);
require(join(root, 'src/lib/rules.js'));
const AIYB = globalThis.AIYB;

const manifest = JSON.parse(readFileSync(join(root, 'filters/manifest.json'), 'utf8'));
const inputPath = process.argv[2] || join(root, 'tools/out/calibration.json');
const calibration = JSON.parse(readFileSync(inputPath, 'utf8'));
const filters = AIYB.compileFilters(manifest);
const settings = Object.assign({}, AIYB.DEFAULT_SETTINGS, { useLabels: false });

let blockedUnlabeled = 0;
let blockedTotal = 0;
let unlabeled = 0;
let labeled = 0;
const falsePositives = [];
const missedLabeled = [];

for (const v of calibration.videos) {
  if (!v.video_id) continue;
  const item = {
    videoId: v.video_id,
    title: v.title || '',
    channelId: v.channel_id || '',
    handle: v.handle || '',
    channelName: v.channel_name || ''
  };
  const res = AIYB.evaluateItem(item, { settings, filters, labels: {}, learned: {} });
  const isLabeled = v.disclosure === true;
  if (isLabeled) {
    labeled++;
    if (!res.blocked) missedLabeled.push({ ...item, query: v.query, score: res.score });
  } else {
    unlabeled++;
    if (res.blocked) {
      blockedUnlabeled++;
      falsePositives.push({ ...item, query: v.query, score: res.score, reasons: res.reasons.map((r) => r.source + ': ' + r.label) });
    }
  }
  if (res.blocked) blockedTotal++;
}

console.log(`Vidéos évaluées : ${calibration.videos.length} | labellisées IA : ${labeled} | non labellisées : ${unlabeled}`);
console.log(`Sans le label : ${blockedTotal} bloquées dont ${blockedUnlabeled} faux positifs probables`);
if (falsePositives.length) {
  console.log('\nFaux positifs (non labellisées IA mais bloquées) :');
  for (const fp of falsePositives.slice(0, 40)) {
    console.log(`- [${fp.query}] ${fp.channelName} | ${fp.title.slice(0, 90)}`);
    console.log(`    score ${fp.score.toFixed(2)} — ${fp.reasons.join(' ; ')}`);
  }
}
if (missedLabeled.length) {
  console.log('\nLabellisées IA non détectées sans le label (couvertes par le label officiel) :');
  for (const m of missedLabeled.slice(0, 20)) console.log(`- [${m.query}] ${m.channelName} | ${m.title.slice(0, 90)}`);
}
