# Design de WHISPER-ECHO

Un écho reçu fait apparaître un signal visuel discret. La personne choisit quand consulter la liste et quel détail ouvrir. Les états de démonstration peuvent présenter directement un panneau ouvert.

## Séquence observable

| Action | Résultat attendu |
| --- | --- |
| Recevoir une nouvelle alerte, panneau fermé | Le sonar s’active brièvement. Le client programme l’indicateur des non-lus après 900 ms, sans ouvrir le panneau. |
| Activer l’indicateur | Le panneau affiche la liste, même après avoir quitté le chat ou un détail. La première alerte non lue reçoit le focus. |
| Activer une ligne | Le détail affiche le titre, la source et le contenu. La lecture est enregistrée si la clé autorise les modifications. |
| Revenir à la liste | Le focus revient sur la ligne consultée si elle existe encore. |
| Fermer par Échap ou la croix | Le focus revient au bouton d’ouverture s’il est disponible, sinon à la bulle. Un clic extérieur ferme aussi le panneau. |

## Interaction et affichage

Les onglets prennent en charge les flèches gauche et droite ainsi que les touches Début et Fin. « Tout lu » est réservé à la liste avec droit d’écriture ou à la démo. Le panneau est un dialogue non modal. Les animations tiennent compte de `prefers-reduced-motion`.

Le thème associe verre sombre, texte clair et accents de couleur selon le niveau de l’alerte. Les styles et les transitions sont définis dans `public/whisper.css`. Le rendu du flou, la taille des cibles tactiles, le contraste et la navigation avec lecteur d’écran demandent une vérification sur les appareils visés.

## Démonstration et connexion

- `npm run sample` régénère `samples/whisper-design-sample.html`. Sur ce fichier, utiliser `?state=open`. Avec le serveur, utiliser `/?demo=1&state=open`. Les états sont `idle`, `flash`, `beacon`, `open` et `chat`.
- La démo illustre le niveau Cristal avec 350 XP fictifs et une jauge à 50 %. Le mode connecté n’affiche aucune progression XP.
- La clé applicative reste en mémoire dans la page. Le rechargement demande une nouvelle connexion. La déconnexion efface la vue locale et ferme le flux. Voir [Sécurité](SECURITY.md).
- `?overlay=1` prépare un fond transparent. L’affichage sur le bureau nécessite un hôte distinct. Voir [Exploitation](OPERATIONS.md).

Les [parcours de qualification](QUALITY.md) distinguent le DOM simulé, le navigateur et la fenêtre native.
