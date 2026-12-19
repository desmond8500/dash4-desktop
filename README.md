# Dash4 Desktop

Application de bureau (Windows et Linux) de l'ERP **Dash4** pour le poste du bureau :

- **Fenêtre de Dash4** : l'interface de `dash4-web`, servie par une passerelle locale (`http://127.0.0.1:8484`).
- **Serveur local de secours** (niveau 1 de la TODO) : une copie de la base et des fichiers est gardée sur le poste
  et prend le relais pendant une coupure d'internet, **en consultation seule**. Les autres postes du bureau
  l'utilisent avec un navigateur : `http://<ip du poste>:8484`.
- **Choix du serveur** : automatique (bascule et retour seuls), toujours le serveur principal, ou toujours le serveur local.
- **Notifications du système** pour les notifications Dash4 (messages, tâches, relances).
- **Impression directe** : sans fenêtre de dialogue, sur l'imprimante choisie (PDF par SumatraPDF sous Windows, CUPS `lp` sous Linux).
- **Tableau de bord** (Fichier → Tableau de bord, ou l'icône de la zone de notification) : niveau de synchronisation
  (âge de la copie, part des fichiers présents sur le poste, taille de la base, prochaine copie), historique des copies,
  disponibilité et temps de réponse du serveur principal, bascules et temps passé en mode local, requêtes servies,
  postes connectés, versions et espace disque.
- **Mises à jour automatiques** depuis les GitHub Releases de ce dépôt (installeur Windows et AppImage Linux).

## Fonctionnement

```
Fenêtre Dash4 / navigateurs du bureau
        │  http://<poste>:8484
        ▼
  Passerelle (src/gateway.js) ── sert dash4-web (build VITE_API_URL=/api) + script du poste (bandeau, notifications)
        │  /api/*                                 choisi par src/monitor.js (santé toutes les 15 s,
        ├──────────► serveur principal            bascule après 2 échecs, retour après 2 réussites)
        └──────────► API locale (Laravel, PHP intégré, DASH4_READ_ONLY=true)
                          └── MariaDB 11.8 locale (127.0.0.1:3307)
```

- **Copie des données** (`src/local/sync.js`), toutes les 30 minutes tant que le serveur principal répond, avec un compte
  **administrateur** connecté dans les réglages (le mot de passe n'est pas gardé ; seul le jeton l'est, chiffré par le système) :
  - base : `GET /api/v1/local-server/database`, rejouée dans la base de rechange (`dash4_a` / `dash4_b`), puis bascule ;
  - fichiers : `GET /api/v1/local-server/files`, seuls les fichiers nouveaux ou modifiés sont téléchargés.
- **Composants** (`src/local/components.js`) : PHP 8.4 et MariaDB 11.8 sont téléchargés au premier lancement dans le dossier
  de l'application (pas de droits administrateur). Sous Linux, un PHP 8.4 ou un MariaDB déjà installés sont utilisés.
- **APP_KEY** : pour lire les informations bancaires chiffrées en mode local, saisir dans les réglages l'`APP_KEY` du serveur principal.
- Le serveur local n'envoie **aucun e-mail** (`MAIL_MAILER=log`) et ne lance aucune tâche planifiée.
- Fermer la fenêtre garde l'application dans la zone de notification : le serveur local doit tourner en permanence.
  Lancement à l'ouverture de session activé par défaut (`--hidden` : sans fenêtre).

Côté API : voir `dash4-api/docs/DEPLOIEMENT.md` § 10 (routes `local-server/*`, mode `DASH4_READ_ONLY`).

## Développement

```bash
npm install
npm run fetch:web      # build de dash4-web dans build/web (DASH4_WEB_REF=main)
npm run fetch:api      # dash4-api + composer --no-dev dans build/api (PHP 8.4 et Composer requis)
npm start              # options : --hidden (sans fenêtre), --settings (ouvre les réglages)
npm test
```

Données de l'application : `%APPDATA%\dash4-desktop` (Windows), `~/.config/dash4-desktop` (Linux) —
réglages, secrets chiffrés, composants, base MariaDB, copie de l'API et des fichiers, journal `logs/serveur-local.log`.

## Versions

Chaque push sur `main` dont la `version` de `package.json` n'a pas encore de release construit et publie
`Dash4-Desktop-<version>-win-x64.exe`, `…-linux-x86_64.AppImage` et `…-linux-amd64.deb` (workflow `release.yml`).
**Changer la version de `package.json` à chaque évolution.** Les installations (exe et AppImage) se mettent à jour seules ;
le `.deb` se met à jour en installant le nouveau paquet.

## Limites connues (niveau 1)

- Consultation seule pendant une coupure : toute modification répond « Mode local — consultation seule ».
- Une connexion faite en mode local n'existe pas sur le serveur principal : se reconnecter au retour d'internet.
- Le serveur PHP intégré traite une requête à la fois sous Windows : suffisant pour consulter à quelques postes.
- Le niveau 2 (créer et modifier pendant une coupure, puis renvoyer les changements) reste à faire.
