# Plan — récupération des anciens backups IndexedDB (rejeu de migrations)

## Objectif et stratégie retenue

Rendre récupérable un export Dexie (`dexie-export-import`) produit sous un ancien schéma de la base `mezanno`, alors qu'il est aujourd'hui rejeté en bloc. Un backup **v30 ou v31** est restauré par **rejeu** : on recrée la base à la version portée par le fichier, puis le rechargement de la page déclenche un vrai `versionchange` IndexedDB qui exécute la chaîne de migrations déjà présente dans `src/data/repositories/indexeddb/db.ts` (v30→31→32→33→34). **Aucune nouvelle transformation de données n'est écrite** : le rejeu réutilise les `upgrade()` déjà rodés par les montées de version réelles.

Un import de backup **v32, v33 ou de la version courante** conserve le chemin existant (`importInto` in-place avec filtre de normalisation des timestamps). Toute autre version (notamment l'ère aplatie v1→v18, dont les blocks d'upgrade n'existent plus) reste rejetée, mais avec un message explicite listant les versions récupérables.

Avant **tout** import, quel que soit le chemin, un **safety-export** de la base courante est automatiquement exporté et téléchargé (`corpusense-backup-<date>.json`) : la base courante doit rester récupérable après n'importe quel import. La récupération en cas d'échec est **manuelle et documentée** (voir [runbook](./runbook-recuperation-backup.md), créé par le lot D) ; aucun preflight de validation du contenu n'est ajouté, pour ne pas dupliquer les règles de rejet des migrations.

## Décisions actées (grill du 2026-12-01)

| #   | Sujet                                   | Décision                                                                                                                                                                                                                                              | Justification                                                                                                                                                                                                                             |
| --- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Mécanisme de conversion                 | Rejeu via `importDB` + reload                                                                                                                                                                                                                         | Les migrations existent déjà en code et sont testées ; toute autre approche les dupliquerait                                                                                                                                              |
| 2   | Versions couvertes                      | Rejeu pour v30/v31 uniquement ; in-place pour v32/33/courante ; rejet au-delà                                                                                                                                                                         | La chaîne exploitable s'arrête à v30 ; le pre-v30 n'a pas de scénario client identifié                                                                                                                                                    |
| 3   | Point d'entrée                          | Bouton Import existant de l'onglet Configuration, bascule automatique selon `databaseVersion` du fichier                                                                                                                                              | Un seul chemin pour l'opérateur, le fichier porte sa version                                                                                                                                                                              |
| 4   | Filet de sécurité                       | Safety-export avant écrasement pour **tout** import ; rollback manuel documenté                                                                                                                                                                       | Le chemin in-place actuel écrase sans filet ; le rejeu ne peut pas garantir de rollback automatique après reload                                                                                                                          |
| 5   | Stores dexie-observable (`_changes`, …) | Importés tels quels sur le chemin in-place ; ÉCARTÉS (`skipTables`) sur le chemin rejeu — amendement Q11 du 2026-12-01 après finding du lot C : collision `++rev` avec le hook `creating` de l'addon, aucune correction amont possible (addon legacy) | Déjà le comportement actuel sur le chemin in-place ; sur le rejeu l'addon journalise de lui-même les lignes importées dans son historique neuf, et les changements du fichier portent sur un autre lignage de base et n'ont aucune valeur |
| 6   | Stores legacy d'un backup v30/v31       | Restaurés en l'état ; l'écran « migration sources en attente » (`usePendingMigration` → `migrateAllSources`) les prend en charge au premier démarrage                                                                                                 | La migration v30 est volontairement vide dans `db.ts` ; la bascule vit dans l'UI et est déjà testée                                                                                                                                       |
| 7   | Échec de migration après reload         | Documenté dans le runbook uniquement (delete via devtools + réimport du safety-export)                                                                                                                                                                | Un preflight exigerait un miroir JSON-pur des validations de migration                                                                                                                                                                    |
| 8   | Tests                                   | Unitaires Vitest avec `fake-indexeddb` uniquement                                                                                                                                                                                                     | `fake-indexeddb` reproduit fidèlement le cycle `versionchange` ; l'E2E n'apporte rien de décisif ici                                                                                                                                      |
| 9   | Documentation                           | Runbook dédié `docs/runbook-recuperation-backup.md`, pointé depuis `docs/developpement.md` §7                                                                                                                                                         | Procédure d'urgence, doit avoir une adresse propre                                                                                                                                                                                        |

## Contexte technique (brief partagé par toutes les sessions)

- Stack : Dexie 4.4.2 + `dexie-export-import` + `dexie-observable`. Base **`mezanno`**, version courante **34**, 21 stores applicatifs (dont `typesList` vestigial) + 4 stores internes dexie-observable. Point d'ouverture unique : `src/data/repositories/indexeddb/db.ts` (singleton, imports interdits hors `src/data/repositories/indexeddb/**` par ESLint — voir `eslint.config.js:63-83, 101-123`).
- Format d'export : structure `DexieExportJsonStructure` ; le champ **`data.databaseVersion`** porte la version du schéma source (confirmé : `importDB` recrée la base à cette version, `node_modules/dexie-export-import/dist/dexie-export-import.js:3242`).
- Chemin d'import actuel : `IndexedDBDatabaseRepository.import()` (`src/data/repositories/indexeddb/database.ts:19-50`) — garde `[32, 33, db.verno]` (l. 21), puis `importInto` in-place dans une transaction englobante avec `clearTablesBeforeImport: true`, `overwriteValues: true`, filtre `normalizeStoredRecord`/`normalizeHistoricalDates`. Échoue donc sur tout backup v30/v31.
- UI : `src/hooks/useDbBackup.ts` (export download l. 26-45, import + `window.location.reload()` l. 47-64) ; écran dans `src/components/features/configuration/ConfigurationGeneralTab.tsx:120-186`. Toasts via `pushInfo`/`pushError` + clés i18n (`toast_import_success`, `toast_import_error`, `toast_export_success`, `toast_export_error`).
- Migrations concernées par le rejeu : `db.version(31)` (tri `collectionContents.content` sur `position` puis retrait du champ), `db.version(32)` (conversion statuts workers/tâches, **peut lever un `BaseError` sur valeur inconnue**, db.ts:142-175), `db.version(33/34)` (timestamps, `timestamps.ts`, avec lignes binaires différées via `localStorage['mezanno-timestamps-deferred-stores']` et réparées au démarrage par `repairDeferredTimestamps`, déclenché par `src/state/sagas/index.ts:20-27`).
- Harnais de tests existant : `fake-indexeddb` global (`vitest.setup.ts:4`) ; seeds legacy réutilisables : `seedLegacyDatabase` (v32) dans `src/data/repositories/indexeddb/__tests__/timestamps.test.ts:36-70` et seed v31 dans `__tests__/workers.test.ts:45-70`. Point d'entrée test `createTestDb()` dans `__tests__/testDb.ts:7-12`.
- **Contrat entre lots** (à respecter tel quel pour travailler en parallèle) :
  - Constantes exportées par `database.ts` : `REPLAY_VERSIONS: number[]` = `[30, 31]` ; `IN_PLACE_VERSIONS(): number[]` = `[32, 33, db.verno]`.
  - `IndexedDBDatabaseRepository.import(file, progressCallback)` garde sa signature ; nouvelles erreurs `BaseError` avec message `Unsupported database backup version: ${v} (récupérables : v30, v31 par rejeu ; v32+ in-place)`.
  - Nouvelle méthode `IndexedDBDatabaseRepository.importReplay(file, progressCallback): Promise<void>` — réservée à l'usage interne de `import()`, mais exportée pour les tests ; elle **close la connexion du singleton avant le delete** (`db.close()`, sinon `Dexie.delete` reste bloqué par la connexion ouverte du singleton) et n'ouvre aucune autre connexion : c'est le reload du hook qui rouvre la base à la version du fichier et déclenche les migrations.
  - Clés i18n nouvelles : `toast_safety_export_before_import`, `toast_import_replay_started`, `toast_import_data_loss` (utilisées par le lot B, définies en FR + EN).

## Plan de réalisation — lots indépendants

Chaque lot est exécutable par une session distincte, sans connaissance préalable du reste du plan que le brief ci-dessus. **Ordre d'implémentation des dépendances de code : lot A d'abord** (les lots B et C s'appuient sur son contrat, pas sur son contenu — ils peuvent donc être écrits en parallèle si A n'est pas fini, mais pas fusionnés avant qu'il compile). Le lot D est totalement indépendant.

### Lot A — Bascule et rejeu dans le repository

Fichiers : `src/data/repositories/indexeddb/database.ts`, tests dans `src/data/repositories/indexeddb/__tests__/` (nouveau fichier `database.import.test.ts` ou extension des existants).

1. Lire `src/data/repositories/indexeddb/database.ts` en entier, `db.ts` (blocks v30→v34) et `timestamps.ts` pour vérifier la situation décrite dans le brief (la version courante est 34 au moment de la rédaction ; si elle a bougé, ajuster `IN_PLACE_VERSIONS` et les fixtures en conséquence).
2. Exporter les constantes du contrat (`REPLAY_VERSIONS`, `IN_PLACE_VERSIONS`) et introduire un type `ImportRoute = 'in-place' | 'replay' | 'rejected'` avec une fonction `routeForVersion(v: number): ImportRoute`.
3. Dans `import()` : `peakImportFile` d'abord, puis `routeForVersion` — la garde actuelle est remplacée par la bascule ; message d'erreur conforme au contrat pour `rejected`.
4. Chemin in-place : inchangé, code intact.
5. Chemin rejeu (`importReplay`) : `db.close()` → `Dexie.delete('mezanno')` → `importDB(file, { progressCallback, skipTables: OBSERVABLE_STORES })` de `dexie-export-import` (le module l'exporte déjà ; vérifier l'import depuis `dexie-export-import`) ; les stores dexie-observable sont ÉCARTÉS de l'import (`skipTables`) — amendement Q11 du 2026-12-01 après finding du lot C : collision `++rev` avec le hook `creating` de l'addon, aucune correction amont possible (addon legacy) ; le chemin in-place continue de les importer tels quels ; ne PAS recharger, ne PAS rouvrir le singleton. En cas d'échec de `importDB` après le delete, propager l'erreur au hook (le safety-export téléchargé est la seule porte de sortie — c'est le lot B qui informe, le lot A qui documente dans la JSDoc).
6. Tests unitaires de bascule : fabriquer des blobs JSON d'export minimaux (structure `DexieExportJsonStructure` avec `data.databaseVersion` à 18, 30, 32, 34 — `dexie-export-import` fournit `peekImportFile`, mockable ; ne pas se fier au placeholder `'{"dexie-export-import-version":4}'` des tests existants, qui n'est pas le vrai format). Assert : rejet v18 avec message ; dispatch v30/v31 → rejeu ; dispatch v32/33/courante → in-place ; safety-export jamais déclenché dans le repository (c'est le hook, lot B).
7. Vérifier que `importInto` in-place et `importDB` ne sont pas appelés sur une connexion ouverte dans les tests `fake-indexeddb` : pour le rejeu, le test réouvre une instance `db` complète après `importReplay` et vérifie `db.verno === 34` (le rejeu complet de bout en bout est le lot C).

**Vérification** : `pnpm vitest run src/data/repositories/indexeddb` + `pnpm lint-src` + `pnpm build` (tsc).
**Sortie** : repository capable de router tout backup, rejeu fonctionnel au niveau couche données, tests de bascule verts.

### Lot B — Séquencement UI : safety-export, toasts, reload

Fichiers : `src/hooks/useDbBackup.ts`, `src/components/features/configuration/ConfigurationGeneralTab.tsx` (si libellés), locales FR/EN (`src/locales/**`, localiser les fichiers de traductions existants — clés `toast_*`).

1. Lire `useDbBackup.ts` en entier. Extraire le déclenchement du download d'export (l. 32-37) en helper `downloadBlob(blob, name)` réutilisable.
2. Dans `importDatabase` : avant d'appeler `repository.import(file, …)`, appeler `databaseRepository.export(progress)` et télécharger le blob sous `corpusense-backup-<date>.json` + toast `toast_safety_export_before_import`. Cet ordre protège les DEUX chemins destructifs (in-place avec `clearTablesBeforeImport`, et rejeu avec `delete`). Si l'export échoue : interrompre l'import (toast erreur), ne jamais écraser sans filet.
3. Après succès de l'import : toast succès + `window.location.reload()` (comportement actuel, inchangé — pour le rejeu c'est ce reload qui déclenche les migrations au démarrage). Toast distinct `toast_import_replay_started` quand `peakImportFile` a révélé un backup v30/v31 (le hook peut le déterminer lui-même via `peakImportFile` — import depuis `dexie-export-import`, c'est déjà utilisé dans le repository ; ou exposer la route depuis `import()` via la valeur retournée si le test de non-régression le permet, au choix de la session, sans casser le contrat).
4. En cas d'échec sur le chemin rejeu (erreur remontée après le delete) : toast `toast_import_data_loss` renvoyant vers le runbook (`docs/runbook-recuperation-backup.md`, écrit par le lot D — référencer par son chemin).
5. Mettre à jour les tests characterization de `src/hooks/__tests__/useDbBackup.test.tsx` : ajout des cas « safety-export déclenché avant import », « échec export → pas d'import », « échec rejeu → toast data loss ». Les tests existants espionnent `importInto`/`exportDB` — prolonger le même harnais.
6. Vérifier que le bouton Import de `ConfigurationGeneralTab.tsx` n'a pas besoin d'autre chose qu'un éventuel ajustement de libellé (« Importer un backup (export automatique de sécurité préalable) »).

**Vérification** : `pnpm vitest run src/hooks/__tests__/useDbBackup.test.tsx` + `pnpm lint-src`.
**Sortie** : l'opérateur ne peut plus écraser une base sans filet ; le chemin rejeu est piloté de bout en bout depuis l'UI.

### Lot C — Test d'aller-retour rejeu de bout en bout

Fichiers : nouveau `src/data/repositories/indexeddb/__tests__/replay.test.ts` (ou `.test.tsx` selon le harnais).

1. Pour chaque version source **v30 et v31** :
   - Constituer une base à cette version : réutiliser/adaptater `seedLegacyDatabase` (`timestamps.test.ts:36-70`, v32) et le seed v31 (`workers.test.ts:45-70`) en ouvrant une instance Dexie séparée qui ne déclare QUE les blocks `version()` ≤ version source (mêmes schémas de `db.ts`, en copier les déclarations `.stores()` dans un fichier de seed dédié `__tests__/replaySeeds.ts`, avec un commentaire pointant `db.ts` — ne pas importer le singleton applicatif dans ces seeds, sinon IndexedDB verrait la base à 34 dès l'ouverture).
   - Y injecter des lignes caractéristiques : `collectionContents` avec `content` non trié portant `position` (pour v30, qui précède la migration v31), `workers`/`results` avec les statuts legacy `'error'`/`'waiting'` (pour v31, qui précède la migration v32), et lignes sans timestamps ISO (pour v33/v34).
   - `exportDB` de cette base → blob en mémoire.
   - `Dexie.delete` puis `importDB(blob)` (API du repository ou lib directement) : Assert `db.verno === version source` et contenu identique (les lignes legacy sont revenues telles quelles, sans migration — c'est le prérequis du rejeu).
   - Rouvrir l'instance applicative (`createTestDb()`) : le `versionchange` s'exécute ; Assert `db.verno === 34`, `content` trié et `position` retiré, statuts conformes à `docs/statuts.md`, timestamps ISO valides (`isStoredIsoDateTime`).
   - Lancer `repairDeferredTimestamps` : Assert que les stores binaires (`handles`, `convertedFiles`, `storedBlobs`) marqués en différé sont réparés, fidèlement au comportement de `timestamps.test.ts`.
2. Cas d'erreur : un backup v30 contenant un statut worker inconnu → l'upgrade v32 doit lever l'erreur au moment de la réouverture, ASSERTER l'état bloqué à v30 (documente le comportement du runbook, sans code de production supplémentaire).
3. Si le harnais `fake-indexeddb` du repo bloque sur un point (notamment `Dexie.delete` avec singleton ouvert, ou `importDB` et ses transactions), documenter la limitation dans le test plutôt que de la contourner par des mocks : le test prouve le rejeu réel, sinon il ne prouve rien.

**Vérification** : `pnpm vitest run src/data/repositories/indexeddb` (tous les tests du dossier verts).
**Sortie** : la preuve exécutable que le rejeu produit une base v34 correcte depuis v30/v31, et que l'échec bloquant existe et se documente.

### Lot D — Runbook et documentation

Fichiers : `docs/runbook-recuperation-backup.md` (nouveau), `docs/developpement.md` (§7, ajout d'un pointeur), `docs/foundation/DATA.md` (l. 11, corriger « Dexie v32, 20 stores » → v34, 21 stores applicatifs), `docs/architecture.md` (mention du rejeu dans le récit des migrations v31→v34, §7).

1. Rédiger le runbook en français avec la matrice d'issues exhaustive :

   | Issue                                                                                | État de la base après coup                 | Récupération                                                                                  |
   | ------------------------------------------------------------------------------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------- |
   | Rejet par le garde (pre-v30, ou version inconnue)                                    | intacte                                    | aucune                                                                                        |
   | Échec de l'export de sécurité préalable                                              | intacte                                    | réessayer l'import                                                                            |
   | Échec in-place (chemin v32+, transaction)                                            | intacte (rollback Dexie) ou à reconstruire | réimporter le safety-export                                                                   |
   | Échec pendant `importDB` (rejeu v30/v31, après delete)                               | vidée ou incomplète à vN                   | recharger l'app, importer le safety-export                                                    |
   | Échec de migration après reload (`BaseError` statut inconnu v32, ou upgrade v33/v34) | **coincée à v30/v31, l'app n'ouvre plus**  | devtools → Application → IndexedDB `mezanno` → delete ; recharger ; importer le safety-export |

2. Déroulé normal documenté pas à pas : clic Import → safety-export téléchargé automatiquement → barres de progression → reload → migrations au premier démarrage → pour un backup v30/v31, l'app affiche ensuite l'écran « migration sources en attente » : le finir avant de reprendre le travail.
3. Limites assumées, explicites : backups pre-v30 non récupérables (chaîne aplatie) ; pas de preflight des contenus ; les `FileSystemHandle` restaurés nécessitent une re-authorisation (comportement préexistant) ; le rejeu suppose que la base courante est bien à la version cible des blocs de `db.ts`.
4. Mettre à jour `docs/developpement.md` §7 (un paragraphe : « récupérer un backup d'une ancienne version → runbook ») et corriger `docs/foundation/DATA.md:11` sans réécrire le reste de la page.

**Vérification** : `pnpm lint:markdown`.
**Sortie** : la procédure est exécutable par une tierce personne sans connaissance du plan.

## Critères d'acceptation globaux

- `pnpm test` vert, `pnpm build` (tsc) vert, `pnpm lint-src` et `pnpm lint:markdown` verts.
- Un backup v31 restauré depuis l'UI aboutit, après le reload et la migration « sources » dans l'UI, à une base v34 fonctionnelle avec les données converties, et un safety-export de la base d'avant est sur le disque.
- Un backup v18 est refusé avec un message citant les versions récupérables, sans que la base courante ait été touchée.
- Un backup v33 se comporte exactement comme avant ce plan (non-régression du chemin in-place), au safety-export près.
- Le runbook couvre la colonne « récupération » de la matrice d'issues sans trou.

## Hors périmètre

- Récupération des backups pre-v30 (nécessiterait de récrire la chaîne aplatie v1→v29).
- Migration « sources » automatisée dans le rejeu (elle reste dans l'UI, décision 6).
- Preflight de validation du contenu des exports (décision 7).
- Rollback automatique après échec post-reload.
- Retrait éventuel de dexie-observable, rendu délicat par les backups existants portant des lignes `_changes` que l'import in-place refuserait sur une base sans ce store — à étudier comme lot futur, pas ici.
- Refonte de l'écran Configuration au-delà des libellés/toasts.
