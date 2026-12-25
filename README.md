# AIYBBloc — Filtre IA pour YouTube

Extension de navigateur (Firefox et Chromium) qui retire de YouTube les
contenus **générés ou modifiés par IA** (musiques, faux documentaires, films,
histoires, voix, images, ASMR synthétiques…). Elle ne masque **pas** les vidéos
pour apprendre à utiliser l'IA : tutoriels, guides, formations, tests d'outils,
actualités, innovations et avancées sur l'IA restent visibles, car ce sont des
contenus utiles et non du contenu synthétique. Tout fonctionne localement dans
votre navigateur, sans compte tiers ni service externe.

## Captures d'écran

![Avant / Après AIYBBloc](docs/screenshots/01-avant-apres.png)

![Interface YouTube naturelle sans les faux contenus IA](docs/screenshots/02-youtube-propre.png)

![Popup de réglages AIYBBloc](docs/screenshots/03-popup-controle.png)

![Tutoriels et actualités IA préservés](docs/screenshots/04-tutoriels-preserves.png)

## Pourquoi AIYBBloc ?

- **Cible le faux contenu, pas l'IA utile** : faux documentaires animaliers,
  reconstructions historiques IA, films et drames générés, musiques
  synthétiques, voix clonées, dessins et images artificielles sont retirés ;
  les tutoriels et actualités IA restent visibles.
- **Interface totalement invisible** : aucune popup, aucun bandeau, aucune
  ligne « filtrée » dans YouTube. Les cartes concernées sont simplement
  retirées et la page garde son aspect naturel.
- **Compteur sur l'icône** : comme uBlock Origin, l'icône AIYBBloc affiche le
  nombre de contenus IA masqués sur la page YouTube en cours, avec une infobulle
  détaillée ; le compteur s'efface quand la page ne contient rien à filtrer.
- **Détection multi-signaux** : label officiel YouTube, liste de chaînes
  vérifiées, mots-clés pondérés et chaînes apprises automatiquement.
- **Filtres dynamiques** : les listes de chaînes et les règles sont mises à
  jour depuis GitHub sans réinstaller l'extension.
- **Respect de la vie privée** : aucune télémétrie, aucune donnée collectée,
  aucun serveur tiers ; tout reste dans le stockage local du navigateur.
- **Open source** : licence MIT, code lisible et outils de vérification des
  chaînes inclus dans le dépôt.

## Ce que fait l'extension

AIYBBloc combine quatre signaux, du plus fiable au plus indicatif :

1. **Label officiel YouTube** — lecture du bloc « Comment cette vidéo a été
   réalisée » via InnerTube (`/next`). Le label IA est reconnu par l'article
   d'aide `15447836` (« Des sons ou des images ont été modifiés ou entièrement
   générés ») ou ses formulations équivalentes. L'article `15569972` (doublage
   automatique) est explicitement exclu, et seul le bloc dédié est lu afin
   qu'un simple lien vers l'article dans une description ne déclenche rien.
2. **Liste de chaînes vérifiées** — chaînes dont plusieurs vidéos récentes
   portent réellement le label officiel (voir `filters/manifest.json`).
3. **Mots-clés pondérés** — règles sur le titre et le nom de chaîne
   (« généré par IA », « AI music », « film/documentaire/dessin IA », hashtags…),
   avec un score combiné et un seuil de sensibilité.
4. **Chaînes apprises** — dès que deux vidéos d'une même chaîne sont vues avec
   le label IA, ses autres vidéos sont filtrées localement.

### Ce qui n'est jamais masqué automatiquement

Pour éviter de supprimer les contenus pédagogiques, le manifeste contient une
section `education` :

- des motifs de titre (tutoriel, guide, formation, test, avis, comparatif,
  actualité, nouveauté, lancement, outil IA, « comment créer… », etc.) ;
- des motifs de nom de chaîne (academy, school, news, tips, automation…) ;
- une liste de chaînes pédagogiques / d'actualité IA vérifiées.

Une vidéo qui correspond à ces critères reste visible, **même si YouTube lui a
apposé le label IA** (les démos et tests d'outils sont souvent étiquetés). Un
blocage manuel de chaîne reste prioritaire. Les contenus générés ordinaires
(musique, films, histoires, ASMR IA…) ne correspondent pas à ces motifs et
restent filtrés normalement.

Tout se règle dans le popup de l'extension (activation, sensibilité, signaux
de détection, mise à jour des filtres et statistiques d'activité).

### Interface invisible

L'extension n'injecte **aucun élément visible** dans YouTube : pas d'encart,
pas de bandeau, pas de badge, pas de bouton et pas de ligne « vidéo filtrée ».
Une vidéo filtrée est simplement retirée de la liste ; les autres cartes
restent naturelles et la page garde son apparence habituelle, comme si rien ne
s'était passé. L'utilisateur ne voit le fonctionnement de l'extension que
s'il ouvre volontairement son popup.

## Installation

### Firefox (version recommandée)

#### Installation permanente (recommandée)

Télécharger le paquet **signé par Mozilla** depuis les
[versions publiées](https://github.com/afrikteck/AIYBBloc/releases/latest) :
`AIYBBloc-<version>-firefox-signed.xpi`, puis l'ouvrir dans Firefox
(ou `about:addons` → roue dentée → **Installer depuis un fichier**).

L'extension reste ensuite active après fermeture de Firefox et redémarrage de
la machine. Elle est signée pour Firefox sans être répertoriée sur AMO.

#### Installation depuis les sources (développement)

1. Construire l'extension :

   ```bash
   python3 tools/build.py
   ```

2. Ouvrir `about:debugging#/runtime/this-firefox`.
3. Cliquer sur **Charger un module temporaire…** et choisir :
   `dist/firefox/manifest.json`.
4. Épingler l'icône AIYBBloc dans la barre d'outils.

Cette méthode temporaire disparaît à la fermeture complète de Firefox.
Le dossier `dist/firefox/` utilise une page d'arrière-plan événementielle
(`background.scripts`), adaptée à Firefox. L'archive
`dist/AIYBBloc-<version>-firefox.zip` sert de base pour une soumission sur
addons.mozilla.org (signature obligatoire pour une installation permanente).

### Mises à jour

Les mises à jour de **code** nécessitent une nouvelle version (ex. `0.1.1`),
un nouvel envoi sur le Pôle développeur AMO avec les mêmes identifiants, puis
la publication du nouveau `.xpi` signé dans une release GitHub. Les mises à
jour des **filtres** (chaînes, mots-clés, règles IA) sont automatiques via
`filters/manifest.json`, sans nouvelle version de l'extension.

### Chromium / Chrome

1. Ouvrir `chrome://extensions`, activer le **Mode développeur**.
2. Cliquer sur **Charger l'extension non empaquetée** et choisir
   `dist/chrome/`.
3. L'archive `dist/AIYBBloc-<version>-chrome.zip` peut être publiée sur le
   Chrome Web Store.

## Filtres dynamiques

Le fichier `filters/manifest.json` est embarqué dans l'extension et sert de
source par défaut. L'extension tente ensuite de le rafraîchir toutes les 6
heures (et via le bouton **Mettre à jour** du popup) depuis :

```
https://raw.githubusercontent.com/afrikteck/AIYBBloc/main/filters/manifest.json
```

Le manifeste est validé avant d'être appliqué ; en cas d'échec réseau ou de
format invalide, les filtres précédents restent actifs et le popup affiche
l'erreur.

### Schéma du manifeste

```jsonc
{
  "schema": 1,
  "version": "2026.12.25.120000",
  "updated": "2026-12-25",
  "youtubeLabel": {
    "articleIds": ["15447836"],
    "excludeArticleIds": ["15569972"],
    "phrases": ["Altered or synthetic content", "..."]
  },
  "education": {
    "exclude": "regex des titres pédagogiques / actualités IA",
    "channelExclude": "regex des noms de chaînes pédagogiques",
    "channels": [{ "id": "UC…", "handle": "@exemple", "name": "Exemple" }]
  },
  "channels": [
    { "id": "UC...", "handle": "@exemple", "name": "Exemple", "reason": "Label IA YouTube (10/10 vidéos récentes)", "added": "2026-12-25" }
  ],
  "allow": { "channels": [] },
  "keywords": {
    "title": [{ "pattern": "regex", "flags": "iu", "weight": 0.9, "reason": "..." }],
    "channelName": [{ "pattern": "regex", "weight": 0.85, "reason": "..." }]
  }
}
```

- `channels` accepte un identifiant `UC…`, un handle `@…` et/ou un nom.
- `education` protège les tutoriels, tests, actualités et innovations IA (voir
  ci-dessus) ; `education.channels` est prioritaire sur les autres signaux
  automatiques, sauf blocage manuel.
- `allow.channels` a priorité absolue : une chaîne autorisée n'est jamais
  filtrée, même avec un label IA.
- Les poids des mots-clés sont combinés (`1 - Π(1 - poids)`) et comparés au
  seuil choisi dans le popup (0,6 strict / 0,8 standard / 0,95 prudent).

### Mettre à jour les filtres avec de vraies données YouTube

Les outils de `tools/` interrogent YouTube directement (InnerTube + pages
publiques). Les cookies sont **optionnels** et restent strictement locaux :

```bash
# 1. Découverte : recherches YouTube -> lecture du label officiel sur chaque vidéo
python3 tools/discover.py --limit 20 --workers 4 \
  --out tools/out/candidates.json --write-manifest filters/manifest.json

# 2. Vérification : dernières vidéos de chaque chaîne et ratio de label réel
python3 tools/verify_channels.py --source candidates --min-search-labeled 1 \
  --max-videos 8 --workers 4 --out tools/out/verify_candidates.json \
  --write-manifest --prune

# 3. Calibration : requêtes ambiguës (tutoriels, actualités IA, contenus non-IA)
#    pour repérer les faux positifs des mots-clés et de la liste de chaînes
python3 tools/calibrate.py --limit 10 --workers 4
node tools/calibrate_eval.mjs
```

Options utiles :

- `tools/yt_client.py "<url ou id>"` affiche le label et les métadonnées lues
  pour une vidéo.
- `tools/yt_client.py search "requête"` liste les résultats d'une recherche.
- `--queries-file` (une requête par ligne) pour cibler des niches.
- Les cookies, s'ils sont utilisés, sont lus depuis `$YT_COOKIES` ou
  `~/.config/aiybbloc/cookies.txt` (format Netscape). Ils ne sont jamais
  copiés dans le dépôt.

Avant chaque commit :

```bash
python3 tools/check_repo.py
node --test tests/rules.test.mjs
```

`tools/check_repo.py` refuse les cookies, jetons et chemins locaux sensibles.

## Confidentialité

- Aucune télémétrie, aucun serveur intermédiaire : l'extension parle
  directement à `www.youtube.com` (comme un onglet YouTube) et à
  `raw.githubusercontent.com` pour le manifeste.
- Les caches (labels, chaînes apprises, statistiques, réglages) restent dans
  `storage.local` du navigateur.
- Les seuls cookies utilisés sont ceux de votre session YouTube, envoyés
  uniquement à YouTube par le navigateur.
- Les statistiques sont agrégées localement (vidéos masquées/affichées par
  jour, 90 jours glissants) et le cache des labels est effaçable depuis le
  popup.

## Développement

```
manifest.json              manifeste source (commun Firefox/Chromium)
filters/manifest.json      filtres dynamiques embarqués
src/lib/rules.js           règles, scoring et lecture des réponses YouTube
src/background.js          page d'arrière-plan : label InnerTube, cache, manifeste
src/content.js             injection dans YouTube (cartes, watch, navigation SPA)
src/content.css            styles injectés
src/popup.*                interface du popup
tools/yt_client.py         client InnerTube minimal (outils de développement)
tools/discover.py          découverte de chaînes par recherches + label
tools/verify_channels.py   vérification des chaînes sur leurs vidéos récentes
tools/calibrate.py         échantillon de requêtes ambiguës pour la calibration
tools/calibrate_eval.mjs   évaluation des faux positifs sur cet échantillon
tools/build.py             génération des paquets Firefox et Chromium
tools/check_repo.py        garde-fou anti-secrets avant commit
tests/rules.test.mjs       tests unitaires (node --test)
```

Tests : Node.js 18+ suffit, aucune dépendance npm.

```bash
node --test tests/rules.test.mjs
python3 tools/build.py
python3 tools/check_repo.py
```

## Limites connues

- La détection privilégie la précision : un contenu généré sans label dont le
  titre ressemble à un tutoriel ou une actualité IA reste visible. Le bouton
  « Bloquer cette chaîne » permet de corriger un cas isolé.
- Le label officiel n'est pas présent dans le HTML des tuiles : l'extension
  interroge InnerTube en arrière-plan avec un cache de 7 jours. Un délai
  d'une à quelques secondes est donc possible avant qu'une carte soit filtrée.
- Les vidéos sans label IA officiel ne sont détectées que par les autres
  signaux (chaînes vérifiées, chaînes apprises, mots-clés).
- YouTube peut modifier ses réponses InnerTube ; le manifeste
  `youtubeLabel` permet d'ajuster les identifiants d'article et les phrases
  sans publier une nouvelle version de l'extension.
- Le filtrage des publicités et des contenus non-vidéo (playlists, mixes)
  n'est pas pris en charge.

## Licence

MIT — © 2026 AfrikTeck. Voir `LICENSE`.
