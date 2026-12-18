# Architecture — CorpuSense

_Spécification technique de référence. Dernière vérification contre le code : 2026-12-18 (format d'archive des collections v1 complété des écarts d'exécution de l'issue #4 avant suppression de ses plans, [D-016](./DECISIONS.md#d-016--portabilité-des-collections-locales--embarquement-des-octets-et-restauration-sur-disque)). Les décisions sous-jacentes sont dans [DECISIONS.md](./DECISIONS.md)._

## 1. Rôle du projet

**CorpuSense** est une application web _Local-First_ d'ingénierie documentaire pour les humanités numériques : import de manifests [IIIF](https://iiif.io/) (URL, ARK Gallica, JSON collé, fichiers locaux), organisation de collections de canvas, annotation vectorielle de zones d'intérêt (W3C Web Annotation), traitements automatiques (OCR, extraction de layout, extraction structurée par LLM) et export de données (CSV, JSON, XLSX, Zip, W3C/IIIF).

Cas d'usage détaillés : [public/doc/usecase.md](../public/doc/usecase.md). Manuel utilisateur : [public/doc/howto.md](../public/doc/howto.md).

Le produit reste **desktop-first** : les écrans visent des fenêtres d'environ 800 px de large ou plus. À ce point de rupture, les barres d'outils doivent rester utilisables (retour à la ligne) et les tables devoir défiler horizontalement ; aucune adaptation mobile n'est planifiée (conventions UI : [developpement.md §4](./developpement.md), décision D-012).

## 2. Stack technique

| Domaine         | Choix                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| UI              | React 19, TypeScript 5.9, Tailwind CSS 4, Radix UI / Shadcn UI, Lucide React                            |
| Build           | Vite 7 (+ `vite-plugin-pwa`), Node 22 et npm 11.6.4 en CI                                               |
| Persistance     | Dexie v4 (IndexedDB, base `mezanno`), `dexie-react-hooks` (§7)                                          |
| Erreurs         | Result Pattern `FunctionResult<T, E>` (voir D-002)                                                      |
| État asynchrone | Redux Toolkit (allégé, sans logger) + Redux-Saga ; TanStack React Query v5 ; Zustand v5                 |
| Visualisation   | OpenSeaDragon, Annotorious 3 (`@annotorious/react`, `@annotorious/openseadragon`), dnd-kit              |
| IIIF            | `@iiif/presentation-3`, `@iiif/parser`                                                                  |
| PDF             | `@hyzyla/pdfium`, `pdfjs-dist`                                                                          |
| Services        | Supabase (jobs `cs_jobs` via Realtime, Storage, Auth), Mistral AI, OpenAI-compatible, Pero OCR, EmailJS |
| Tests           | Vitest + Testing Library + `fake-indexeddb` ; ESLint 9 ; Prettier 3                                     |

## 3. Architecture générale

CorpuSense suit un découpage strict en couches : l'UI ne parle jamais directement à la base, l'asynchrone lourd est orchestré par les sagas, et les traitements sont des plugins découverts dynamiquement.

```mermaid
flowchart TD
    subgraph UI ["Couche présentation (React 19)"]
        Pages["Pages (src/pages)"]
        Components["Composants (src/components)"]
        Contexts["Context Providers (src/components/reducers)"]
    end
    subgraph HooksLayer ["Hooks réactifs (lecture)"]
        DataHooks["Data hooks (src/hooks/data)"]
        LiveQuery["Dexie useLiveQuery"]
    end
    subgraph StateLayer ["Orchestration (écriture asynchrone)"]
        ReduxStore["Redux Store (workers, events)"]
        ReduxSaga["Redux Saga (src/state/sagas)"]
        Plugins["Plugins workers & importers"]
    end
    subgraph Persistence ["Persistance Local-First"]
        Repositories["Repositories IndexedDB (src/data/repositories)"]
        DexieDB["Dexie — base 'mezanno' (db.ts)"]
    end
    subgraph Services ["Services externes"]
        Supabase["Supabase (jobs, realtime, storage)"]
        LLM["LLM (Mistral, OpenAI-compatible)"]
        OCR["OCR (Pero, layout extraction)"]
    end

    Pages --> Components
    Components --> Contexts
    Components --> DataHooks
    Components -->|dispatch start/stop/recover| ReduxStore
    DataHooks --> LiveQuery
    LiveQuery --> Repositories
    Repositories --> DexieDB
    ReduxStore --> ReduxSaga
    ReduxSaga --> Plugins
    ReduxSaga --> Repositories
    Plugins --> Services
```

Rôles :

1. **Bootstrap** (`src/main.tsx`, `src/App.tsx`) : initialise i18n, charge les plugins (`loadWorkerPlugins()`, `loadImporterPlugins()` via `import.meta.glob`, D-007), monte `BrowserRouter basename={VITE_BASE_PATH}` et la pile de providers.
2. **Lecture réactive** : les composants s'abonnent à IndexedDB via les hooks de `src/hooks/data/` (`useLiveCollections`, `useLiveSources`, `useAnnotationsForCanvas`…). Toute écriture en base rafraîchit l'IHM sans passage par Redux.
3. **Écriture et orchestration** : l'IHM dispatche des actions de commande (`startWorkerProcessRequest`, …) ; les sagas orchestrent, les plugins exécutent, les résultats sont persistés via les repositories ; Redux ne porte que le statut d'exécution et les notifications.
4. **Accès aux données** : jamais d'appel Dexie direct depuis l'UI — toujours un repository instancié par `dbFactory.ts` (D-004 ; interface de découplage non retenue, D-005).

### Organisation des composants React (D-009)

`src/components/` est organisé selon la responsabilité des composants :

| Dossier               | Contenu                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `ui/`                 | Primitives génériques, notamment les composants shadcn, sans logique métier                |
| `common/`             | Composants applicatifs transversaux réutilisés par plusieurs domaines                      |
| `layout/`             | Shell de l'application et navigation transversale                                          |
| `features/<domaine>/` | Composants d'interface métier classés par domaine, avec styles/tests co-localisés si utile |
| `reducers/`           | Providers et contextes React transversaux                                                  |

Les pages restent dans `src/pages/` ; hooks, modèles, services et accès aux données gardent leurs couches propres. Cette organisation a été mise en place progressivement dans R7 ; elle ne justifie pas le déplacement mécanique des composants ou éléments techniques restants.

## 4. Gestion de l'état (résumé de D-001)

| Mécanisme         | Emplacement                             | Contenu                                                                                        |
| ----------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| IndexedDB (Dexie) | `src/data/repositories/indexeddb/db.ts` | Toute la donnée métier persistante                                                             |
| Redux Toolkit     | `src/state/store.ts`                    | Exactement deux slices : `workers` (statut d'exécution) et `events` (toasts) ; thunk désactivé |
| React Context     | `src/components/reducers/`              | Session utilisateur, sélection courante, contexte d'annotation, contexte worker…               |
| Zustand           | `src/state/zustand/useFSHandleStore.ts` | `FileSystemFileHandle` de la File System Access API                                            |
| React Query       | `src/hooks/`                            | Fetching externe ponctuel (conversion PDF, miniatures)                                         |
| localStorage      | navigateur                              | Clés API (Mistral, OpenAI, GitHub), drapeaux expérimentaux                                     |

## 5. Flux principaux

### Flux 1 — Lecture réactive (standard)

Composant → hook de `src/hooks/data/` → repository (via `dbFactory`) → `useLiveQuery` observe les tables Dexie → re-rendu automatique à toute écriture.

### Flux 2 — Commande et Result Pattern

Composant/saga → méthode de repository faillible → `FunctionResult<T, E>` typé (`{ ok, value } | { ok, error }`) ; erreurs `BaseError` avec contexte JSON ; incidents IO non récupérables = exceptions capturées **une seule fois** au boundary. Règles complètes : D-002.

### Flux 3 — Orchestration d'un worker (local ou distribué)

```text
Clic « Lancer worker » → dispatch startWorkerProcessRequest
→ saga workers.ts : garde de statut → plugin.run(task)
→ plugin (mistral, openai, mistralOcr, peroocr, layoutExtraction, customWorker)
   • local : Web Worker / calcul navigateur
   • distribué : insert dans Supabase cs_jobs → statuts POSTING/POSTED
     → passerelle useJobRealtime (Realtime + repli en sondage périodique 20 s)
→ résultat persisté via ResultRepository → statut worker dérivé de la file
→ toast via eventsReducer → vue réactive mise à jour par Dexie
```

La loi des statuts worker/tâche est centralisée dans le module pur `workerStatusLaw.ts` (R1, D-008) : elle valide les transitions, dérive le statut worker depuis sa file et mappe les états Supabase. Repository, saga, bridge realtime et présentation UI s'appuient sur cette loi ou sur des tables de présentation exhaustives ; `patch()` ne permet pas de modifier le statut ni la file. La migration Dexie v31 → v32 convertit les anciens alphabets et rejette explicitement les valeurs persistées inconnues. Les détails des transitions et de l'interruption/reprise sont dans [statuts.md](./statuts.md). Les anciens plugins `tesseract`/`surya` ne sont plus chargés et sont conservés dans `archive/legacy-workers/` (Q5).

## 6. Plugins

- **Workers** (`src/state/sagas/plugins/workers/`, glob eager, filtre `experimental`) : `mistral.ts`, `openai.ts`, `mistralOcr.ts`, `peroocr.ts`, `layoutExtraction.ts`, `customWorker.ts`. Un plugin sait exécuter une tâche et exporter ses résultats.
- **Importers** (`importers/`) : `default.ts` (tout manifest IIIF v2/v3 par URL), `gallica.ts` (ARK BnF → manifest).
- Erreurs de plugin : sous-classes de `BaseError` nommant job/worker/URL (`plugins/errors.ts`).

## 7. Modèle de données

Vocabulaire du domaine : `CONTEXT.md` (racine). Schéma Dexie **version 35** (`db.ts`), avec migration des statuts worker/tâche depuis v31 :

| Store                                        | Clés/index                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------ |
| `collections`                                | `&id, name, *tags.id`                                                          |
| `collectionContents`                         | `&id` (ordre = ordre du tableau `content`, v31)                                |
| `history`                                    | `&url`                                                                         |
| `storedManifests` / `storedManifestContents` | `&id, name` / `&id` (legacy, migration manuelle vers Sources)                  |
| `typesList`                                  | `&label`                                                                       |
| `itemMetadata`                               | `[id+attribute.label]`                                                         |
| `tags`                                       | `&id`                                                                          |
| `models`                                     | `&id, name`                                                                    |
| `annotations` / `annotationsTemp`            | `&id, canvasId, collectionId, [canvasId+collectionId], order, …`               |
| `namedEntities`                              | `&id, *annotationIds, type.id`                                                 |
| `results`                                    | `++id, workerName, workerId, [scopeKey+workerName], taskId, [workerId+taskId]` |
| `workers`                                    | `&id, name, status, [scopeKey+name]`                                           |
| `handles`                                    | `&id`                                                                          |
| `convertedFiles`                             | `&id, folderName`                                                              |
| `modifierChains`                             | `&id, name`                                                                    |
| `projects`                                   | `&id, name`                                                                    |
| `sources` / `sourceContents` / `storedBlobs` | `&id, name, type` / `&id` / `&id`                                              |

La v33 complète les horodatages et remplace les identifiants numériques historiques de `results`. La v34 est une migration de données sans changement de clés ni d'index : elle vérifie indépendamment `createdAt` et `updatedAt` dans tous les stores applicatifs du tableau `timestampedStores`. Les quatre stores techniques historiques de `dexie-observable` en sont exclus. Une chaîne conforme à `z.iso.datetime()` est conservée ; un `Date` valide est converti en ISO UTC si le résultat est conforme. Les autres valeurs sont remplacées par un instant commun à la migration, sans prétendre restituer la date historique. La v34 ne modifie aucun autre champ ni identifiant ; les migrations précédentes conservent leurs propres effets. Aucune ligne n'est réécrite pour rien : une passe ne touche que les lignes dont le champ concerné est effectivement à réparer.

Les lignes portant une donnée annexe du navigateur — `Blob` ou `FileSystemDirectoryHandle` — ne sont **jamais** réécrites pendant une transaction de `versionchange` : le navigateur doit re-sérialiser ces payloads, l'écriture échoue (`DataError`), la transaction avorte et la base tout entière refuse de s'ouvrir. Sont concernées les lignes des stores de `binaryPayloadStores` (`handles`, `convertedFiles`, `storedBlobs`, dont le modèle met un payload dans chaque ligne) et, store par store, toute ligne dont l'exploration trouve un `Blob` ou un `FileSystemHandle` (`results`, `sourceContents`, …). Ces lignes sont comptées puis consignées dans `localStorage` (`mezanno-timestamps-deferred-stores`) ; `repairDeferredTimestamps`, appelé au démarrage par le saga racine, les répare ensuite dans des transactions ordinaires, une par une, transaction marquée migration pour ne pas re-stamper `updatedAt`. Un payload illisible ne fait donc échouer que sa propre ligne, jamais l'ouverture de la base ; sans ligne en attente, cet appel ne touche pas IndexedDB. Si `localStorage` est indisponible ou vidé, ces lignes gardent leurs dates absentes jusqu'à leur prochaine écriture, que les hooks remplissent alors.

La v35 retire l'addon `dexie-observable` et ses stores `_changes`, `_syncNodes`, `_intercomm`, `_uncommittedChanges`. Une upgrade Dexie peut aussi supprimer **tout store inattendu** absent du schéma applicatif déclaré, avec ses données ; seuls les stores connus sont conservés. La provenance et les limites des [fixtures de test synthétiques](../src/data/repositories/indexeddb/__tests__/fixtures/observable/README.md) sont documentées avec elles. L'ancien addon journalisait les mutations et effectuait un polling : c'est un comportement historique, pas celui de la base neuve. `typesList` reste déclaré.

La restauration (D-015) importe **en place** v32, v33, v34 et la version courante v35 ; dates normalisées et effacement/insertion transactionnels. Un store inconnu non vide dans un fichier in-place provoque une erreur et un rollback, il n'est pas silencieusement ignoré. Les versions v30/v31 passent par **rejeu** destructif : suppression, `importDB` à la version source, puis rechargement et vraie chaîne d'upgrades jusqu'à v35. Les quatre stores historiques sont ignorés sur les deux chemins ; au rejeu `skipTables` ignore les lignes mais `importDB` crée quand même leurs schémas, supprimés à l'upgrade. Les autres versions sont rejetées avant écriture. Safety-export et récupération manuelle : [runbook](./runbook-recuperation-backup.md). Les deux dates sont obligatoires pour les entités héritant de `TimeStampSchema` ; les dates historiques sont réparées aux frontières, pas à la lecture. `typesList` reste couvert par v34 et les hooks, sans typage.

`liveQuery` et `useLiveQuery` sont indépendants de l'addon. Des tests réels en processus couvrent les mutations et le démontage ; un test Chromium couvre création dans les deux sens et suppression entre deux pages applicatives de même origine et contexte. Cela ne garantit ni les autres navigateurs ni les écritures IndexedDB natives ou par une autre bibliothèque. En cas d'upgrade bloquée, fermer tous les onglets puis ouvrir la nouvelle version ; ne pas réutiliser l'ancien build sur la même base (voir le [runbook](./runbook-recuperation-backup.md)).

Les horodatages sont posés par les fonctions des repositories : à la création, les deux dates sont initialisées à l'écriture ; à la modification, `updatedAt` est posé par le repository et `createdAt` conserve la valeur stockée. Les DTO d'entrée des repositories n'ont aucun champ `createdAt`/`updatedAt`. Les hooks Dexie (`creating`/`updating`) restent un filet tolérant (ils remplissent les dates absentes et conservent toute chaîne non vide) pour les écritures qui n'empruntent aucun repository : écritures directes de test, migrations, restauration de sauvegardes. Les objets retournés par les repositories correspondent aux valeurs effectivement persistées (relus après écriture sur les voies concernées : sources, workers, annotations permanentes et temporaires, collections). La migration manuelle `migrateAllSources` conserve les dates des lignes legacy ; le retrait d'un élément inexistant d'une collection n'écrit rien et n'avance pas `updatedAt`.

L'import applicatif accepte les collections JSON actuelles (avec `sources`) et historiques (éléments à `position`, avec résolution des manifestes), individuellement ou dans un ZIP, ainsi que les modèles JSON autonomes. Avant validation, il répare les horodatages de la collection, des sources et de leurs contenus, des tags, annotations, modèles, workers et résultats présents, selon les mêmes règles ; l'instant de substitution est commun à l'import d'un fichier ou d'un ZIP. Les dates valides sont conservées et les identifiants numériques historiques de résultats sont remplacés par des UUID. Les manifestes IIIF et autres objets métier imbriqués ne sont pas parcourus. Les autres validations existantes restent inchangées : notamment les annotations utilisent toujours un schéma personnalisé sans validation structurelle complète. Les exports de collection incluent `sources: []` même sans source, et portent `formatVersion` ; la voie portable des sources locales est l'archive ZIP v1 (sous-section « Format d'archive des collections » ci-dessous). Un JSON isolé se valide toujours au schéma : la forme persistée d'une source locale y est rejetée (la poignée sérialisée `{}` ne passe pas), une source locale sans octets embarqués échoue explicitement en nommant le dossier attendu — il n'y a pas de reliaison automatique.

Les voies d'import capables d'écraser une ligne existante empruntent une écriture dédiée transactionnelle marquée comme migration (`importWithDates` sur les modèles, annotations permanentes, annotations temporaires et étiquettes) : les dates de l'entité importée y sont validées (`z.iso.datetime()`) et préservées telles quelles, sans re-stampage par les hooks ordinaires ; des dates invalides sur cette voie sont refusées et remontées en échec `FunctionResult` avec un message traduit (`error_invalid_imported_dates`), la ligne existante restant inchangée.

Conventions des modèles (`src/data/models/`) : séparation `*Details` (métadonnées légères) / `*Content` (payload lourd) ; types DTO dans des fichiers `*.dto.ts` distincts des types d'entité, le couple étant placé dans un sous-dossier quand les deux fichiers existent (ex. `collection/collection.ts` et `collection/collection.dto.ts`) ; `*CreateDTO` en entrée d'écriture ; schémas Zod (`z.infer`) pour les entités complexes ; annotations conformes au W3C Web Annotation Data Model (motivations `classifying` + `tagging`).

### Format d'archive des collections (v1)

Contrat de portabilité retenu en [D-016](./DECISIONS.md#d-016--portabilité-des-collections-locales--embarquement-des-octets-et-restauration-sur-disque) : **archive autonome avec restauration sur le disque de l'utilisateur**. La spécification d'origine (plan de l'issue #4, §2–§9) est **entièrement consolidée dans la présente sous-section, [D-016](./DECISIONS.md#d-016--portabilité-des-collections-locales--embarquement-des-octets-et-restauration-sur-disque) et [developpement.md](./developpement.md)** ; l'exécution a été menée par lots 0–8 (2026-12-15 → 2026-12-17). Les mentions « §N » (sections du plan) et « lot N » (sessions d'exécution) restées dans les commentaires du code et des tests renvoient à cette numérotation — le code de référence est la source de vérité, l'historique Git conserve les documents d'origine. Renvois d'implémentation : §2–§3 → versionnage, disposition, forme transférée et stabilité des ids ci-dessous et D-016 ; §4 et §6 → règles d'export ; §5 → règles d'import ; §7 → [developpement.md](./developpement.md) ; §8 → déclencheurs de réouverture de D-016 ; §9 → code de référence ci-dessous. Code de référence : `src/data/utils/collectionArchive.ts` (disposition, collecte des fichiers référencés, assainissement), `useCollectionIO.tsx` (export), `useCollectionImporter.tsx` (import), `useCollectionLocalSources.tsx` (sources locales des collections sélectionnées, sans accès direct à la base depuis le dialogue), `ExportLocalFilesForm.tsx` (dialogue chaîné), `e2e/helpers/local-files.ts` (substitution OPFS des pickers).

- **Versionnage** : chaque JSON exporté porte `formatVersion` (valeur actuelle : `1`), y compris les collections purement distantes. Champ absent = v0, chemin historique. Toute autre version déclarée est rejetée avant écriture : il n'y a pas de lecture rétro-compatible définie.
- **Disposition du ZIP** : un `<NomCollection>.json` par collection, plus, pour chaque source locale, le miroir `sources/<idSource>/<folderName>/<fichier>` des fichiers **référencés** par le manifeste — pages et vignettes des canevas (`<folderName>/<fichier>.png`) et le manifeste disque `<baseName>_manifest.json`. Jamais le répertoire entier. À l'import, est binaire toute entrée sous `sources/` ou sans extension `.json` ; une entrée absente de tout `files[]` est ignorée, l'inverse (fichier annoncé mais absent du ZIP) est un échec de validation **avant écriture**. Les entrées binaires d'une collection sont tamponnées puis ajoutées au ZIP seulement si cette collection est entièrement assemblée : un échec bloquant ne laisse aucune entrée orpheline dans l'archive.
- **Forme transférée d'une source locale** : dans le JSON, `localFile` est **sans poignée** — `{ folderName, manifestName, timestamp, files: [{ path, size }] }`, `path` relatif à `<folderName>/` (`TransferredLocalFileSchema`, `src/data/models/source/source.ts`). Le schéma **persisté** est inchangé et garde `LocalFileSchema` avec son `FileSystemDirectoryHandle` ; `ExportedCollectionSchema` accepte les deux branches. Pas de checksum en v1 : les tailles servent à la validation de présence.
- **Stabilité des ids de canevas** : le canevas d'une source locale s'identifie par `<folderName>/<fichier>.png` et l'import recrée le sous-dossier **au nom d'origine** (`getDirectoryHandle(folderName, { create: true })`) sous le répertoire choisi — canevas, annotations, workers et résultats se rattachent sans aucune réécriture. Le content restauré porte la **nouvelle poignée réelle** du sous-dossier (et rejoint le cache `useFSHandleStore`) : les lecteurs (`data/utils/canvas.ts`, `useTileSource`, `useThumbnail`, workers OCR) sont inchangés.
- **Règles d'export** : fichiers référencés tous cochés par défaut dans le dialogue chaîné `ExportLocalFilesForm` ; la permission de lecture est demandée **à l'ouverture** du dialogue (délibérément différée à une intention explicite). Décocher = export « partiel déclaré » (`files[]` = sous-ensemble coché, jamais un échec à l'import, avertissement nommant les canevas exclus) avec **confirmation unique avant génération** inline dans le dialogue — la seconde soumission y équivaut, car le slot unique de l'`AlertDialogContext` ne rouvre pas le dialogue à l'identique ; les fichiers non retenus ne sont jamais ouverts ni comptés au plafond. Le chaînage UI se fait en deux passes (`onSubmit` enchaîne puis **rouvre** `exportCollection` en mode différé) pour que le bilan de l'export ne se perde pas avec le formulaire démonté — un « faux succès » silencieux est exactement ce que l'issue combat. Repli `includeLocalFiles: false` = JSON v1 aux `files[]` vides, clairement averti non portable ; Échap/Annuler sur le dialogue chaîné vaut repli. Sélection programmatique (`localFilesSelection`, carte par id de source) : source absente de la carte = tout ce qu'elle référence (voie sans dialogue inchangée), tableau vide = tout décoché. Plafond dur `MAX_LOCAL_FILES_SIZE` = 1,5 Go (`1_500_000_000` octets) sur la **somme des octets embarqués de l'export entier** (ZIP construit en mémoire), dépassement = refus sans téléchargement ; refus de la permission de lecture **ou fichier illisible** = échec bloquant de la collection (nommant le dossier), le reste de l'export continue. Une collection purement distante garde le parcours historique, sans étape ni prompt.
- **Règles d'import** : un picker de destination par collection contenant des fichiers à écrire (`showDirectoryPicker({ mode: 'readwrite' })`, pas de prompt quand toutes les sources locales existent déjà en base) ; une source à restaurer avec `files[]` vide (repli d'export sans octets) ouvre quand même le picker — il faut créer le sous-dossier et donner une poignée réelle à la source — et avertisse du partiel déclaré ; un import JSON direct hors archive (`importOneCollection`) d'un v1 aux `files[]` non vides échoue en validation (entrées nécessairement absentes), sans semi-état. Segments d'archive assainis avant usage (rejet de `/`, `\`, `..`, chemin absolu, octet nul — anti zip-slip, `sanitizeArchiveSegment` testé seul) ; écrasement systématique des fichiers avec rapport des fichiers modifiés (les PNG sont des artefacts de conversion, le réimport est idempotent) ; collision d'id de source = **réutilisation** après contrôle `name`/`type`/`pageCount` (`SourceRepository.restoreForImport`), rien n'est dupliqué ni réécrit — la collision vaut aussi pour les sources distantes de la voie v1 ; **tout-ou-rien côté base** par collection (transaction unique `inImportTransaction` de `dbFactory`, marquée migration pour préserver les dates importées), les fichiers déjà posés sur le disque restent en place — jamais de suppression de données de l'utilisateur ; bilan honnête (succès complet, partiel déclaré, échec par collection et par source) : le statut final n'est jamais `done` après un échec déclaré des voies v1 ou v0-locale, les échecs de la voie v0 historique conservant leur contrat `done` verrouillé par les caractérisations. En v1, l'existence de la collection est vérifiée avant toute écriture : la branche `ConstraintError` « collection déjà présente » y vit à nouveau (échec déclaré, aucune écriture) ; en v0 elle reste morte, verrouillée par `useCollectionImporter.test.tsx` (documenté, pas corrigé).

## 8. Routage

Routes déclarées dans `CorpusenseRoutes` (`src/hooks/useAppNavigation.tsx`) et montées dans `App.tsx` sous `Layout` :

| Chemin                       | Page                       | Rôle                                     |
| ---------------------------- | -------------------------- | ---------------------------------------- |
| `/`                          | `Home`                     | Accueil                                  |
| `/manifest`                  | `ManifestExplorerPage`     | Explorateur de manifests IIIF            |
| `/project`                   | `ProjectPage`              | Projets                                  |
| `/collections`               | `CollectionsManagerPage`   | Gestion des collections                  |
| `/collections/:collectionId` | `CollectionInspectorPage`  | Inspection, annotation, workers          |
| `/models`                    | `ModelsManagerPage`        | Éditeur de modèles de données            |
| `/modifier-chain`            | `ModifierChainManagerPage` | Chaînes de modificateurs                 |
| `/localSources`              | `StoragePage`              | Stockage local et sources importées      |
| `/iiifSources`               | `IIIFSourcesPage`          | Sources IIIF                             |
| `/workers`                   | `WorkersManagerPage`       | Suivi et configuration des workers       |
| `/configuration`             | `ConfigurationPage`        | Clés API et préférences                  |
| `/doc` `/doc/:page`          | `DocumentationPage`        | Visualiseur Markdown (lit `public/doc/`) |
| `/expert`                    | `ExpertPage`               | Mode expert                              |

L'application est mono-utilisateur locale : pas de garde de routes, décision documentée en D-011.

## 9. Configuration

Variables lues via `import.meta.env` (`src/utils/config.ts`) :

| Variable                                                                     | Rôle                                                                           | Défaut    |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------- |
| `VITE_BASE_PATH`                                                             | Sous-répertoire d'hébergement (router, assets, PWA)                            | `/`       |
| `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` / `VITE_SUPABASE_STORAGE_URL` | Instance Supabase (jobs, storage)                                              | —         |
| `VITE_EMAILJS_PUBLIC_KEY` / `_SERVICE_ID` / `_TEMPLATE_ID`                   | Formulaire de contact                                                          | optionnel |
| `VITE_APP_VERSION` / `VITE_BUILD_DATE` / `VITE_GIT_HASH`                     | Version injectée par Vite ; date et hash générés par `scripts/generate-env.js` | —         |

Le client Supabase est créé au chargement du module : une URL valide et une clé anon non vide sont nécessaires au démarrage, même sans utiliser les jobs distants. La CI de déploiement exige les sept variables de configuration de déploiement listées dans le [README](../README.md#télécharger-et-déployer-simplement). Toutes les variables `VITE_*` sont publiques dans le bundle. Les clés API utilisateur (Mistral, OpenAI, GitHub PAT) sont saisies dans la page de configuration et stockées en `localStorage` (D-011, registre S-04).

## 10. Build & déploiement

```text
npm run build → scripts/generate-env.js → tsc -b → vite build → dist/
push develop → validation → build → artefact Pages → déploiement GitHub Pages
```

La PWA est générée par `vite-plugin-pwa`. `manualChunks` (vite.config.ts) isole les gros paquets (`@annotorious/*`, `@samvera/clover-iiif`). La CI vérifie types, tests, format et lint ratchet sur les PR et avant déploiement ; l'audit des dépendances est non bloquant. Les E2E ne tournent que sur les PR ; leur caractère obligatoire à la fusion dépend de la protection de branche (Q3/Q9).
