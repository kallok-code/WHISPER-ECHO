# Contribuer

1. Node.js ≥ 24, aucune dépendance à installer.
2. Avant tout commit :
   ```sh
   npm test
   npm run check
   npm run sample     # si public/ a changé
   ```
3. Une règle par module : un module = un dossier + `module.json` + entrée ESM ; mettre à jour `modules/registry.json` et un test.
4. API : toute route nouvelle doit être décrite dans `src/openapi.mjs` et `docs/API.md`, avec un test dans `test/`.
5. Design : les animations respectent `prefers-reduced-motion` ; tout nouveau texte passe par `textContent` ; capturer à nouveau l'échantillon si le rendu change.
6. Pas de secrets, pas de tokens, pas de chemins absolus de poste dans le code ou la doc.
7. Commits : message court et impératif (`feat(ui): …`, `fix(api): …`). Pousser sur `main` uniquement quand `npm test` et `npm run check` sont verts.
