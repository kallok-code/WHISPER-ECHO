# Échantillon de design — WHISPER-ECHO

`whisper-design-sample.html` est un fichier **autonome** généré depuis `public/` par `npm run sample`.
Ouvre-le dans un navigateur : aucun serveur n'est nécessaire.

## États

| URL | Vue |
| --- | --- |
| `...html` ou `?state=idle` | Repos : bulle de verre en bas à droite |
| `?state=flash` | Écho flash sonar figé à mi-course (capture) |
| `?state=beacon` | Après le flash : bouton néon discret + « 1 » |
| `?state=open` | Panneau de verre avec détail (lien, lu, rejeter) |
| `?state=chat` | Onglet Chat façon Telegram |

La barre « Échantillon design » permet de rejouer : **Écho flash**, **Ouvrir**, **Chat**, **Réinitialiser**.
Rappel : le panneau ne s'ouvre **jamais** sans clic ; le sonar et le bouton néon n'ouvrent rien.

## Captures (1440×900)

1. `screenshots/01-repos.png` — bulle seule, aucun badge.
2. `screenshots/02-echo-flash-sonar.png` — 3 anneaux + lavasse (mouvement autorisé ; `prefers-reduced-motion` montrerait un halo statique).
3. `screenshots/03-bouton-neon-discret.png` — capsule néon + compteur, après le flash.
4. `screenshots/04-panneau-verre-details.png` — panneau glassmorphism, détail « Approbation requise » (lien primaire, Marquer lu, Rejeter).
5. `screenshots/05-chat-telegram.png` — onglet Chat, bulles et commande `/status`.
6. `screenshots/06-live-api-beacon.png` — preuve de bout en bout : capsule néon « 1 » après une notification créée par l'API réelle (serveur local port 8790, clé `pro`).

## Ce que Kevin valide

- Teinte du bleu néon et intensité du sonar.
- Forme et discrétion du bouton néon (capsule 30 px au-dessus de la bulle).
- Densité du panneau de verre et lisibilité des petits textes.
- Position en bas à droite (26 px / 98 px).
