# Recevoir les signaux Hermes sur un seul poste Windows

La liaison est facultative. Elle s’adresse aux utilisateurs qui ont déjà un profil Hermes, un environnement Python Hermes avec PyYAML et un dossier local privé. Le pilote fonctionne indépendamment. La touche **H** lance un essai isolé et ne configure jamais le suivi quotidien.

## Ce qui est transmis

Le module écoute le premier appel au modèle d’un tour identifiable et sa fin. Un tour sans ces deux événements peut rester incomplet. L’identifiant est pseudonymisé en mémoire avec un sel propre au processus. La file contient ce pseudonyme, la phase, le numéro d’ordre, une échéance et des champs techniques. Elle exclut le texte, les réponses, les appels d’outils, le nom de la session et les clés API. L’heure et les phases révèlent de l’activité. Réserve le dossier à ton compte, y compris les sauvegardes. Les fichiers SQLite ne sont pas chiffrés.

- Le pilote ouvert interroge la file toutes les 500 ms par groupes de 16. Un pilote fermé laisse la file recevoir jusqu’à 512 signaux. Un signal expire après 24 h. La purge physique attend une nouvelle écriture ou lecture du pilote.
- Une file pleine, un accès refusé ou un verrou trop long peuvent faire perdre un signal. Le producteur attend le verrou SQLite au plus 50 ms. La latence effective dépend du disque. Aucune garantie de remise en temps réel.
- Un importeur unique confirme chaque ligne après validation dans la boîte. Un rejeu avec le même identifiant et le même numéro est dédupliqué pendant la rétention de la notification. Après import, la boîte applique sa propre politique de rétention.
- Le module quotidien ne demande aucun jeton HTTP. Le module indépendant configuré par variables d’environnement reste disponible pour les intégrations techniques hors pilote.

## Raccorder

Ouvre puis quitte le pilote avec **Q** pour initialiser son profil. Ferme les éditeurs de configuration avant toute modification. Utilise un environnement de confiance. Le script vise exclusivement le profil indiqué par la variable HERMES_HOME. Le fichier config.yaml doit déjà posséder une liste plugins.enabled non vide, écrite sur plusieurs lignes. Le dossier plugins doit exister. Le script refuse les alias YAML pour éviter de modifier plusieurs réglages à la fois. Si une extension homonyme est présente ou si le format est incompatible, le script refuse la modification.

Depuis la racine des sources, exécute ces commandes dans PowerShell. Adapte uniquement le chemin de Python si ton environnement Hermes est ailleurs.

```powershell
$python = Join-Path $env:HERMES_HOME 'hermes-agent\venv\Scripts\python.exe'
$script = '.\scripts\liaison-hermes.py'
$profil = Join-Path $env:LOCALAPPDATA 'WhisperEcho\profil'
& $python -B $script status --profile $profil
& $python -B $script link --profile $profil
& $python -B $script status --profile $profil
```

Pour **le portable**, dans le dossier extrait, utilise les deux valeurs suivantes à la place des chemins du code source, après le premier lancement. Les commandes status, link et unlink sont identiques.

```powershell
$script = '.\Pilote-Local\app\scripts\liaison-hermes.py'
$profil = (Resolve-Path '.\Pilote-Local\profil').Path
```

Le script sauvegarde le YAML dans un dossier privé .we-backup-* à la racine du profil Hermes. Cette sauvegarde peut contenir des secrets. Il vérifie la modification inverse avant l’écriture et conserve les autres réglages. La file et le reçu du seul pilote autorisé se trouvent dans le sous-dossier WhisperEcho\Hermes-v1 des données locales du compte Windows. Le fichier daily.json dans le dossier de l’extension indique la file. Garde le pilote à son emplacement.

## Utiliser et vérifier

Démarre un **nouveau processus Hermes** dans ce profil. Une conversation existante ou une passerelle déjà lancée peut garder ses extensions précédentes. Ouvre le même pilote, vérifie la mention « Hermes quotidien actif », puis entre le code à huit chiffres dans la page locale. Une nouvelle association invalide la précédente. Un tour avec appel au modèle doit faire apparaître un début et une fin portant le même repère. Un état actif du script confirme la configuration sur disque. La réception des deux signaux confirme le passage effectif dans cette session.

## Retirer

Quitte le pilote avec **Q**. Dans le même dossier PowerShell et avec les mêmes variables, lance la commande suivante avant de déplacer le portable.

```powershell
& $python -B $script unlink --profile $profil
& $python -B $script status --profile $profil
```

Le retrait enlève uniquement la ligne marquée, déplace le module hors du dossier plugins et conserve les données. Les modifications YAML sans rapport sont préservées. Si le module ou sa ligne a changé, inspecte ces différences avant toute intervention. Les processus ayant chargé le module vérifient son marqueur avant chaque dépôt. Pour réactiver le même pilote, répète link dans le même profil puis ouvre un nouveau processus Hermes. Le bouton de retrait du portable déplace seulement le programme et sa boîte. Il ne désactive aucune extension Hermes.
