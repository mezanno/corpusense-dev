# Plan — cycle de vie des URL objet (issue #5)

## Objectif

Libérer les URL objet des documents locaux lorsqu'elles ne sont plus utilisées, y compris
en présence d'erreurs, de lectures concurrentes, d'un changement de collection ou d'un
démontage. Ne pas invalider une URL encore utilisée par un autre affichage. Les blobs
peuvent rester dans les caches de données selon leur propre politique : une URL objet
ne doit pas être confondue avec les données qu'elle désigne.

## Lots

1. **Images temporaires** — sécuriser le chargement d'image utilisé par `cropImage` :
   révoquer toute URL créée à la fois en cas de succès et d'erreur, sans révoquer une
   URL fournie par l'appelant. Couvrir ces cas par des tests ciblés.
2. **Documents locaux et affichages** — redéfinir la propriété et le cycle de vie des
   URL des vignettes et du viewer, sans fuite lors des accès simultanés ni des lectures
   tardives. Couvrir l'utilisation partagée, le retrait d'un affichage, le changement et
   la fermeture d'une collection, le démontage, les erreurs et les changements de
   source. Préserver le fonctionnement du cache React Query et éviter de resservir une
   URL révoquée. Vérifier également l'identité des fichiers issus de dossiers distincts.
3. **Intégration et validation** — relire les changements des lots précédents, exécuter
   leurs tests et les suites voisines, le contrôle de types et les contrôles de style
   pertinents. Consigner les résultats et les limites éventuelles ci-dessous.

Les lots 1 et 2 sont indépendants et peuvent être exécutés en parallèle. Le lot 3
dépend des deux. Les tests de cycle de vie instrumentent la frontière navigateur
`URL.createObjectURL` / `URL.revokeObjectURL` ; ils ne prétendent pas mesurer directement
la mémoire d'un navigateur.

## Validation

Validation effectuée avec Node 22.13.1 et npm 11.6.4 :

- `npx vitest run src/hooks/data/sources/__tests__ src/utils/__tests__/images.objectUrls.test.ts src/data/utils/__tests__/canvas.test.ts src/components/__tests__/CanvasViewer.test.tsx src/components/__tests__/CanvasGallery.test.tsx src/components/features/canvasViewer/__tests__/CanvasViewerText.test.tsx` : 13 fichiers, 92 tests réussis.
- `npx vitest run` : 119 fichiers réussis, 1 ignoré ; 1 536 tests réussis, 3 todo.
- `npx tsc -b --pretty false` : réussi.
- `npm run lint:ratchet` : réussi, 45 erreurs et 2 avertissements, soit la baseline existante.
- `npx prettier src/components/reducers/CollectionContext.tsx src/hooks/__tests__/harness.tsx src/hooks/data/sources/useThumbnail.tsx src/hooks/data/sources/useTileSource.tsx src/hooks/data/sources/useObjectUrl.ts src/hooks/data/sources/__tests__/useThumbnail.test.tsx src/hooks/data/sources/__tests__/useTileSource.test.tsx src/hooks/data/sources/__tests__/localObjectUrls.test.tsx src/utils/images.ts src/utils/__tests__/images.objectUrls.test.ts docs/plan-issue-5-object-urls.md --check` : réussi.
- `npx markdownlint-cli2 docs/plan-issue-5-object-urls.md` : réussi (la configuration inclut 39 fichiers Markdown).
- `git diff --check` : réussi pour les fichiers suivis.

La revue des contrats a identifié un résultat périmé du viewer lors d'un aller-retour
rapide A → B → A : le test de régression échoue sans invalidation par génération et
réussit avec celle-ci. Les tests de cycle de vie utilisent les vrais hooks, repositories,
providers et `getFile`, avec des faux à la frontière File System Access et URL. Ils
couvrent notamment le partage des données sans partage de propriété des URL, les lectures
et erreurs tardives, le cache et son remontage en StrictMode. Un test DOM vérifie également
le remplacement et le retrait d'une vignette via `GalleryThumbnail` ; les autres appelants
et le viewer ont été relus sans validation visuelle.

Limites : fake-indexeddb ne clone pas les méthodes des handles ; les parcours intégrés
utilisent donc le repli du store de handles. Le cas d'un même chemin sous deux handles
distincts est vérifié directement sur le vrai `getFile`, pas avec deux vrais handles
persistés. Aucun navigateur, handle physique, test Playwright ni mesure mémoire réelle
n'a été exécuté ; les tests instrumentent création et révocation des URL.
