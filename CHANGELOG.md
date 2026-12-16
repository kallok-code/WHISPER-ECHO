# Changelog

## 1.2.0 — 2026-12-15

**ÉCHELLES AWEN** — la progression suit la table de Kevin : ÉCHO LV 1–10 · PRIMAL LV 11–25 · AWEN LV 26–50 · TITANE-INFINITY LV 51–∞.

- `joyaux.mjs` : `ECHELLES`, `xpDeNiveau`, `niveauDe`, `echelleDe` ; `palierDe` rend `echelle`, `echelle_titre`, `xp_palier`, `xp_suivant`, `pct_palier` ; plus de borne haute (TITANE-INFINITY sans fin).
- Table XP : ÉCHO 0 + n×80 · PRIMAL 800 + n×100 · AWEN 2300 + n×200 · TITANE-INFINITY 7300 + n×400.
- Joyaux historiques 1–9 conservés (Éclat → Joyau AWEN PRIMAL) ; niveau ≥ 10 → joyau de l'échelle.
- Texte popup : `Niv.14 🦋 Primal · PRIMAL · 1165/1200 XP` (1165 XP = LV 14, situé par Kevin « env lv 14+ »).
- `docs/JOYAUX_AWEN_PRIMAL.md` réécrit ; `public/xp.json` à jour ; 20 tests `node --test` + `npm run check` = PASS.

## 1.1.2 — 2026-12-15

**Progression XP dans la bulle WHISPER** (la bulle flottante affiche son anneau).

- `public/xp.json` (pct, niveau, joyau, xp_texte) servi par le serveur (`/xp.json`).
- `.whisper-tab::before` : anneau conique `conic-gradient` piloté par `--xp` (0-100), couronne de 2,5 px.
- `whisper.js` : `chargerXp()` lit `/xp.json` au boot, pose `--xp` et met le `title` (Niv + XP).
- Tests 18/18, check PASS, échantillon régénéré.
## 1.1.1 — 2026-12-15

**Onglets WHISPER — premium glass 60 % sans fond** (Kevin).

- `.panel-tabs` : fond transparent (sans fond), padding 8/12, gap 6 px.
- `.tab` : pilule `border-radius: 999px`, bordure transparente, fond transparent ; survol `rgba(20,47,66,.35)`.
- `.tab.is-active` : verre **rgba(20,47,66,.60)** + `backdrop-filter: blur(18px) saturate(160%)` + liseré
  `rgba(165,232,255,.30)` + reflet interne ; l'ancien trait néon sous l'onglet est retiré.
- « Tout lu » (`.panel-tabs .link-btn`) : même verre 60 % + blur.
- Échantillon régénéré, 18 tests + check PASS.
## 1.1.0 — 2026-12-15

**GÉOMÉTRIE** (icônes réduites, mise en page resserrée) + **JOYAUX AWEN PRIMAL** (XP du popup).

### Ajouté
- Module FORGE AWEN `joyaux-awen-primal` (kind `surface`) : 9 paliers-joyaux (Éclat → Joyau AWEN PRIMAL), `xpDeLEtat`, `palierDe`, `resumeXp` — pur, sans dépendance. 4 tests (`test/joyaux.test.mjs`).
- Popup `awen_lock_progress.py` : ligne XP optionnelle (`"xp_texte"` dans le JSON d'état, couleur or).
- `docs/JOYAUX_AWEN_PRIMAL.md`.

### GÉOMÉTRIE (whisper.css + index.html)
- Onglet flottant 58 → 46 px ; orbe 44 → 36 px ; SVG 34 → 24 px ; badge 20 → 16 px (texte 9,5 px).
- Beacon 30 → 26 px, cœur 9 → 7 px, compteur 10,5 px ; position bottom 96 → 78 px, right 38 → 32 px.
- Anneaux du sonar 58 → 46 px (lavasse recentrée à 49 px du coin).
- Panneau : 404 → 392 px de large, bottom 98 → 78 px, max-height 640 px (104 px de marge), origine d'animation sur le centre de l'onglet (`calc(100% - 49px)`).
- `.icon-btn` 30 → 26 px, croix 16 → 12 px ; `.empty-orb` 54 → 42 px ; mobile bottom 88 → 70 px.
- Registre : 6 modules attendus (check + test).
- 18 tests `node --test` + `npm run check` = PASS ; échantillon `samples/whisper-design-sample.html` régénéré.

## 1.0.0 — 2026-12-15

Première version indépendante de WHISPER-ECHO (front de notifications + API marché premium).

### Ajouté
- Interface « écho discret » : flash sonar bleu néon (3 anneaux + lavasse), bouton néon discret après le flash, panneau de verre ouvert uniquement au clic, détails, lu/rejet, onglet Chat façon Telegram.
- Serveur Node 24 sans dépendance : HTTP, SQLite WAL, SSE par tickets, webhooks HMAC, quotas/plans, idempotence, quotas marché.
- API `/v1` : notifications, stream, stats, usage, plans, ingest, chat, webhooks, hook Telegram, admin des clés/plans.
- Modules FORGE AWEN : adaptateurs `hermes`, `cline`, `gps`, `telegram` + chatbot `telegram-chatbot`.
- Échantillon design autonome + 5 captures 1440×900.
- 14 tests intégrés, `npm run check`, CI GitHub Actions.
- Documentation : API, architecture, design, marché premium, assimilation Telegram, modules, exploitation, qualité, sécurité.

### Décisions
- Aucune dépendance npm ; SQLite natif Node.
- Zéro paiement réel (facturation manuelle, upgrade par admin).
- Le design final reste soumis à validation humaine (échantillon fourni).
