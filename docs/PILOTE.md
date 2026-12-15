# Utiliser WHISPER·ECHO sur un poste Windows

Le pilote portable rassemble une boîte de notifications, le chat local et un essai Hermes facultatif. Le catalogue Business sert aux quotas du pilote. L’essai ne déclenche aucun abonnement. Utiliser un dossier local privé, accessible en écriture uniquement par le compte Windows choisi. Éviter les emplacements synchronisés et les partages.

## Choisir son lancement

- **Code source GitHub** — Dans PowerShell, depuis le dossier qui contient `package.json`, lancer `node scripts/ouvrir-pilote.mjs`. Le pilote utilise le répertoire de données local du compte, ou son dossier personnel si ce répertoire n’est pas défini.
- **Distribution portable** — Extraire l’archive entière dans un dossier neuf, puis ouvrir `Ouvrir-Whisper.cmd`. Les commandes de vérification, retrait et réactivation sont propres à cette distribution.

Les deux modes utilisent des profils distincts. Ils demandent Node.js 24 ou plus récent et ne téléchargent ni Node ni modèle. Pour une démo sans serveur ni profil, ouvrir [l’échantillon autonome](../samples/whisper-design-sample.html).

## Première utilisation

1. Garder la fenêtre de commande ouverte. Si le navigateur ne s’ouvre pas automatiquement, suivre le lien local affiché dans cette fenêtre.
2. Entrer le code à huit chiffres dans la page. Il fonctionne une seule fois, pendant deux minutes au maximum, avec cinq essais. Pour le remplacer, taper **N** puis Entrée dans la console. Une nouvelle association réussie retire l’ancien accès.
3. Taper **T** puis Entrée pour recevoir « Essai du pilote ». Ouvrir le détail, le marquer comme lu ou le rejeter. Fermer le panneau pour essayer le signal discret. **O** rouvre la page. Après un rechargement, demander un nouveau code avec **N**.
4. Taper **Q** puis Entrée pour fermer le serveur. Relancer le même profil pour retrouver les notifications non expirées avec une nouvelle clé et un nouveau code.

## Essai Hermes volontaire

Le choix **H** dans la console interactive exécute une opération de contrôle avec une installation Hermes existante, son environnement Python et Ollama local disposant déjà de llama3.2:latest. HERMES_HOME doit être défini pour le compte de lancement. La vérification fait un tour sans outil dans un profil temporaire, lit les événements de début et de fin puis efface le profil temporaire. Le processus enfant est limité à 100 secondes. Les événements expurgés restent dans la boîte. Si l’essai ne confirme pas les deux phases, vérifier les événements déjà présents avant toute reprise.

## Suivre les tours habituels

Pour activer ou retirer la liaison, suivre le [guide du quotidien](QUOTIDIEN.md). Le script Python s’utilise séparément et ne demande aucune clé à saisir dans Hermes. Une file SQLite locale conserve temporairement les phases et leurs identifiants pseudonymes, sans texte de conversation. Le pilote les importe à l’ouverture et pendant son fonctionnement. La capacité et la durée de conservation de la file sont limitées.

La commande **H** ne configure pas cette liaison. L’[observateur HTTP](../integrations/hermes/whisper-echo/README.md) possède son propre mécanisme de reprise, dépendant de la clé et du port configurés.

## Retrait, retour et données

**Distribution portable uniquement.** Après **Q**, lancer **Retirer.cmd**. Cette commande met le dossier Pilote-Local de côté sous Pilote-Retire. Les données restent sur disque. **Reactiver.cmd** le remet en place. Une copie existante ou modifiée n’est jamais remplacée automatiquement. **Verifier.cmd** contrôle les octets source de la distribution. Le démarrage vérifie également l’application installée. Une empreinte ne garantit pas l’identité de l’éditeur.

L’application fonctionne sur un port temporaire de 127.0.0.1. Dans la distribution portable, elle conserve les données dans `Pilote-Local/profil` et ne crée ni service Windows, ni tâche planifiée, ni autorisation de pare-feu. Le serveur du pilote n’a ni clé d’administration, ni intégration Telegram active, ni destination webhook. Les seuls droits de la clé du navigateur sont la lecture, l’écriture, le flux et le chat. La clé reste dans la mémoire de l’onglet. La base locale et les sauvegardes ne sont pas chiffrées par WHISPER. Le contrôle d’accès de Windows reste indispensable.

Protéger le dossier entier et ne jamais redistribuer une copie utilisée. En cas de profil incohérent, conserver l’original et examiner une copie hors ligne. [La restauration en quarantaine](RECOVERY.md) retire les droits et les destinations. Le pilote refuse de réactiver silencieusement un compte révoqué. La procédure de récupération des données est distincte de la remise en place du dossier après retrait.
