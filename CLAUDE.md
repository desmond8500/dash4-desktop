# dash4-desktop — consignes

- Application Electron (Windows et Linux) de Dash4 : fenêtre de l'ERP, serveur local de secours (consultation seule),
  choix du serveur, notifications, impression directe, mises à jour automatiques. Interface en français, code en anglais.
- JavaScript CommonJS sans framework ; modules testables sans Electron (`settings`, `monitor`, `gateway`, `local/*`) et testés
  avec `node --test` (`npm test`). Pas de dépendance si Node suffit.
- La passerelle sert le build de `dash4-web` fait avec `VITE_API_URL=/api` : ne jamais changer dash4-web pour le poste ;
  ce qui est propre au poste passe par `src/client/desktop-client.js` (script ajouté à index.html) et `src/preload.js`.
- Le serveur local ne doit jamais modifier le serveur principal ni envoyer d'e-mails (`DASH4_READ_ONLY=true`, `MAIL_MAILER=log`).
- Secrets (jeton de copie, APP_KEY) uniquement via `SettingsStore.setSecret` (safeStorage), jamais dans `settings.json` ni le journal.
- Push direct sur `main`. **Monter `version` dans `package.json` à chaque changement** : le workflow `release.yml` publie
  alors un build versionné (Windows + Linux) et les installations se mettent à jour.
