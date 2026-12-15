# Design — WHISPER-ECHO

## Intention

> « Un buble onglet flottant glassmorphis qui s'ouvre uniquement si clic notif, bouton discret néon flash apparu après la notif écho — comme les sonars de sous-marin mais version ECHO AWEN, flash bleu néon. »

Le design sert le **silence visuel** : l'écran de travail reste calme, l'écho est bref, le détail attend le clic. Une seule notification à la fois est signalée (pas de pile de toasts), et un seul indicateur est visible à la fois.

## Séquence (spécification observable)

| Étape | Fichier | Effet mesurable |
| --- | --- | --- |
| 1. Notification reçue (SSE) | `public/whisper.js: handleIncoming` | `#sonar.is-active` pendant 1,45 s ; classe `data-level` positionnée |
| 2. Écho flash sonar | `whisper.css: sonar-ring / sonar-wash` | 3 anneaux (46 px, scale 1→26, délais 0 / 0,13 / 0,26 s, 1,35 s) + lavasse radiale `mix-blend-mode: screen` ; `pointer-events:none` |
| 3. Bouton néon discret | `whisper.js: syncIndicators` | `#echo-beacon` visible **après** 900 ms ; capsule 26 px, cœur pulsant, compteur ; aucun autre badge |
| 4. Ouverture | clic sur `#echo-beacon` ou `#whisper-tab` | `#whisper-panel` visible ; `aria-expanded=true` ; beacon masqué |
| 5. Détails | clic sur une ligne → `openDetail` | `#detail-view` : source, titre, corps, data JSON, lien, « Marquer lu », « Rejeter » ; `PATCH read` |
| 6. Fermeture | ×, Échap, clic à l'extérieur | panneau masqué ; focus retour sur la bulle via Échap |

**Invariant clé** : aucun chemin de code n'ouvre le panneau sans clic. Le sonar et le beacon n'ouvrent rien.

## Onglets — premium glass 60 % sans fond (1.1.1)

- Barre d'onglets sans fond (transparent), padding 8/12, gap 6 px.
- Onglet inactif : transparent, pilule `999px`, bordure transparente ; survol `rgba(20,47,66,.35)`.
- Onglet actif : verre `rgba(20,47,66,.60)` + `backdrop-filter: blur(18px) saturate(160%)`,
  liseré `rgba(165,232,255,.30)`, reflet interne `rgba(255,255,255,.08)`, halo `rgba(87,215,255,.16)`.
- « Tout lu » : même verre 60 % + blur. L'ancien trait néon sous l'onglet actif est retiré.

## Palette et verre

| Jeton | Valeur | Usage |
| --- | --- | --- |
| Fond | `#03070c` + dégradés radiaux `#0d2f46` | ambiance nuit/mer |
| Néon | `#57d7ff` / `#9beeff` | sonar, accents, badge |
| Encre | `#eaf6fb` / `#d2e5ef` | titres, texte |
| Secondaire | `#a3bdd0` / `#86a3b9` | métadonnées, aides |
| Verre | dégradé 152° `rgba(20,47,66,.72)` → `rgba(4,11,18,.70)` | panneau, bulle, beacon |
| Flou | `backdrop-filter: blur(24–30px) saturate(165–175%)` | verre dépoli |
| Liseré | `1px solid rgba(165,232,255,.30)` + reflet interne haut | tranche de verre |
| Ombres | `0 34px 90px rgba(0,0,0,.62)` + halo `0 0 54px rgba(48,168,255,.13)` | profondeur |

Niveaux : `info` bleu `87,215,255` · `success` menthe `109,255,214` · `warning` ambre `255,198,107` · `critical` rouge `255,122,138`.

## Mouvement

- Anneaux : `cubic-bezier(.16,.62,.28,1)`, 1,35 s, opacité max 0,92.
- Lavasse : 1,05 s, pic à 10 %, mix-blend screen.
- Bulle : respiration lente 6,5 s sur un anneau externe (`::after`).
- Beacon : pulsation du cœur 2,4 s ; apparition `scale(.82) → 1` et `translateY(8px) → 0`.
- Panneau : `panel-in` 0,30 s, origine en bas à droite (près du bouton).
- `prefers-reduced-motion: reduce` : anneaux remplacés par un halo statique (`ring-1` scale 3,4, opacité 0,55) + lavasse 0,45 s ; animations de respiration et d'orbe coupées ; panneau sans animation.

## Accessibilité

- Boutons réels `<button>` avec `aria-label`, `aria-expanded`, `aria-haspopup="dialog"`, `aria-controls`.
- Pile `aria-live="polite"` sur la liste et le chat ; rôle `dialog` non modal (`aria-modal="false"`), le panneau ne capture pas les clics extérieurs (Échap/outside ferme).
- Cibles : bulle 46 px ; beacon 26 px de haut × ≥30 px ; boutons 26–36 px (améliorable > 44 px sur tactile).
- GÉOMÉTRIE 1.1.0 : onglet 46 px (orbe 36, SVG 24), badge 16 px (9,5 px), panneau 392 px à 78 px du bas, anneaux 46 px, `.icon-btn` 26 px (croix 12 px), `.empty-orb` 42 px.
- Contraste : titres et CTA conformes ; micro-textes à surveiller (voir Limites).
- Focus visible : contour néon 2 px sur tous les contrôles.
- Le clic ouvre les détails puis marque lu ; une ligne lue reste consultable.

## Overlay (écran réel)

Le même HTML sert de surface overlay : `index.html?overlay=1` masque le fond de démonstration et rend le body transparent — à charger dans une fenêtre WebView2/WPF透明 (`WS_EX_NOREDIRECTIONBITMAP`), le `backdrop-filter` floute alors le vrai bureau derrière. En mode API normale, coller la clé `wsk_…` dans le panneau (stockée en `localStorage`).

## Échantillon et validation

- Fichier autonome : `samples/whisper-design-sample.html` (généré par `npm run sample`, 54 Ko, aucune ressource externe).
- États : `?state=idle|flash|beacon|open|chat`.
- Captures 1440×900 : `samples/screenshots/`.
- Contrôle DOM effectué : clic beacon → panneau ouvert, `aria-expanded=true` ; avant clic : panneau `hidden` ; état flash : anneaux `sonar-ring` actifs (paused à 0,46 s pour la capture).
- **Décision attendue de Kevin** : valider le design final (ou demander des ajustements : intensité du sonar, teinte, taille du panneau, position). Toute retouche = modifier `public/whisper.css|js|html` puis `npm run sample`.

## Limites de design connues (issues de la revue d'image)

- Les micro-textes (heure, `‹ Retour`, `Tout lu`, pied de panneau) restent petits ; augmenter d'un cran si l'usage se confirme sur écran éloigné.
- L'effet de flou dépend de ce qui est derrière la fenêtre ; sur le fond uni de l'échantillon il est discret (un `glow-c` a été ajouté pour le rendre perceptible).
- Cibles tactiles < 44 px pour la croix, « Tout lu » et « Retour ».
- Pas de purge/animations de sortie sophistiquées : le panneau disparaît instantanément (page d'usage).
