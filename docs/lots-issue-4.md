# Lots d'implémentation — issue #4 (export/import des collections locales)

> Exécution de [plan-issue-4.md](./plan-issue-4.md), lot par lot, **chaque lot
> dans une nouvelle session**. Les cartes ci-dessous sont auto-suffisantes : le
> contexte complet se lit dans le plan (sections référencées), la fiche
> [issues/4.md](./issues/4.md) et les fichiers de test cités. Les lots 0→5 sont
> **séquentiels** : ne jamais lancer un lot dont un prédécesseur n'est pas
> commité sur la branche courante.

## Règles transverses (rappellables à chaque session)

- Lire d'abord `docs/plan-issue-4.md` en entier ; le plan a autorité sur la
  carte de lot. En cas de divergence découverte entre code et plan : **s'arrêter
  et documenter le blocage** dans la section « Écarts » du présent fichier, ne
  pas dévier silencieusement.
- Conventions de `docs/developpement.md` : tests co-localisés en `__tests__/`
  (D-010), harnais hooks (`renderHookWithHarness`, `resetTestDbBeforeEach`,
  `seed*`), mocks uniquement aux frontières documentées (`file-saver`,
  `blobToBase64`, `fetch`, API File System au bord), pas de `data-testid`.
- Clôture de lot = `npx vitest run` complet vert, `npx tsc -b` vert, ESLint et
  Prettier propres sur les fichiers touchés, commit unique :
  `feat|test|docs|fix: <résumé> (issue #4, lot N)`.
- i18n : toute chaîne nouvelle porte des clés `fr` ET `en`.

## Lot 0 — Schémas de transfert et squelette `formatVersion` (sans changement de comportement)

**Objectif** : introduire les types du format v1 sans que l'export ni l'import
les utilisent encore ; le cycle existant reste strictement compatible v0.

**Prérequis** : plan commité (`a6664002`), test de caractérisation
`src/hooks/data/collections/__tests__/localSourcesExportImport.test.tsx` vert.

**Faire** :

- `src/data/models/source/source.ts` : exporter un schéma **persisté** inchangé
  et créer le schéma **transféré** de la source locale — `localFile` sans
  poignée, `{ folderName, manifestName, timestamp, files: [{ path, size }] }`
  (plan §3). Attention au champ `type` à la source ET au content (discriminé
  `'local'`/`'remote'` — cf. `SourceWithContentAndThumbnailSchema`).
- `src/data/models/collection/collection.ts` : `ExportedCollectionSchema` —
  accepter les deux branches du schéma **transféré** (remote inchangée ; locale
  sans poignée avec `files[]`) et ajouter
  `formatVersion: z.number().int().optional()` (absent = v0). Les v0 distants
  existants doivent continuer de valider tels quels — les tests des lots 1–3
  historiques sont le garde-fou ; la voie d'import v0 (rejet du local sans
  octets, plan §5.2) est traitée au lot 2, pas ici.
- Unités : le JSON sérialisable d'une source locale (poignée retirée, `files[]`
  rempli) valide le schéma transféré ; la version avec poignée sérialisée `{}`
  ne valide PAS le schéma persisté (c'est exactement le test statique déjà dans
  la caractérisation — le réutiliser comme référence).

**Vérifier** : `npx vitest run src/data src/hooks/data/collections` puis suite
complète ; **les deux tests de caractérisation doivent rester verts** (aucun
changement de comportement à ce lot — s'ils bougent, revenir sur le lot).

## Lot 1 — Export : octets référencés dans le ZIP

**Objectif** : `useCollectionIO.exportCollections` produit le format v1
(plan §3–4) pour les sources locales ; les exports purement distants changent
seulement par l'ajout de `formatVersion: 1`.

**Prérequis** : lot 0 commité.

**Faire** :

- Collecter, pour chaque source `content.type === 'local'`, les fichiers
  référencés : ids de canvas et de vignettes du `content.manifest` (format
  `<folderName>/<fichier>.png`, cf. `usePdfConverter.generateManifest`) + le
  fichier disque `localFile.manifestName`. Chemins ZIP :
  `sources/<sourceId>/<folderName>/<fichier>` (plan §3).
- Les lire via la poignée du content (`queryPermission`/`requestPermission` puis
  `getFileHandle` — réutiliser/helperiser `canvas.ts` `getFileFromHandle`, sans
  changer ses appelants) ; refus de permission → **échec bloquant de l'export de
  la collection** avec log d'erreur nommant le dossier (le repli optionnel
  arrive au lot 3 via `ExportCollectionOptions.includeLocalFiles`, à créer ici
  avec défaut `true` et à honorer : `false` = ZIP sans octets de sources
  locales, `formatVersion` conservé, avertissement loggé).
- Remplacer le `localFile` du JSON par la forme transférée `files[]` (tailles
  lues depuis les `File`) ; plafond de taille (plan §4.4) : somme des `size`
  > plafond → refus avec message ; valeur du plafond en constante documentée.
- Ajouter `formatVersion: 1` au JSON de TOUTES les collections exportées.
- **Inverser le premier describe** de `localSourcesExportImport.test.tsx` : le
  ZIP contient désormais les entrées binaires attendues, le JSON ne porte plus
  de poignée, le round-trip octet↔fixture est comparé ; garder un test v0
  (`includeLocalFiles: false`) sur la forme historique.

**Vérifier** : cycle complet vert ; les E2E existants (`e2e/export.spec.ts`)
inchangés et verts si lancés ; attention : le second describe de la
caractérisation (import) **rouge à ce lot, c'est normal et temporaire** — soit
le commenter `it.skip` avec référence au lot 2, soit le traiter au lot 2 sans
passage intermédiaire.

## Lot 2 — Import : restauration sur disque, tout-ou-rien, bilan honnête

**Objectif** : `useCollectionImporter` importe le format v1 (plan §5) ; la
caractérisation est intégralement inversée en test de round-trip.

**Prérequis** : lot 1 commité.

**Faire** :

- Pipeline ZIP : distinguer entrées binaires (ne plus `JSON.parse` que les
  `.json`) et construire la carte `chemin → octets` ; entrées inconnues de tout
  `files[]` ignorées silencieusement, entrée de `files[]` absente du ZIP →
  échec de validation **avant écriture**.
- Répartir par collection (un JSON = une collection ; `sources/<idSource>/…`
  rattachés par id, jamais par nom de fichier).
- **Un picker par collection** contenant des fichiers à écrire :
  `showDirectoryPicker({ mode: 'readwrite' })`, sous-dossiers `<folderName>`
  créés via `getDirectoryHandle(name, { create: true })`, **fusion** dans un
  homonyme existant ; écrasement systématique des fichiers (compter les
  différents pour le rapport). Collection sans nouveau fichier à écrire (toutes
  sources déjà en base) : pas de picker.
- Assainissement (plan §5.5) : chemin écrit construit depuis
  `folderName`/`basename` sanitizés (rejet `/`, `\`, `..`, absolu) ; fonction
  dédiée testée seule.
- Écriture en base : source locale v1 restaurée avec la **nouvelle poignée réelle**
  dans le content persisté (schéma persisté inchangé donc) ; collision d'id de
  source → réutilisation avec contrôle `name`/`type`/`pageCount`, rien n'est
  réécrit ni dupliqué (plan §5.4, règle dérivée §5.3).
- **Tout-ou-rien par collection** : écritures disque puis DB ; tout échec
  (présence, permission, quota disque, DB) annule la DB de la collection,
  laisse les fichiers en place et produit un rapport d'échec ; `formatVersion`
  absent + source locale = échec de la source nommant le dossier attendu
  (plan §5.2, pas de reliaison v1).
- Bilan : messages `success`/`warning`/`error` distincts par collection et par
  source ; le statut final n'est plus jamais `done` après échec non déclaré.
  Réévaluer au passage les branches `ConstraintError` mortes caractérisées par
  les lots 1–2 historiques (mention plan §5.6).
- **Transformer `localSourcesExportImport.test.tsx` en `localSourcesRoundTrip.test.tsx`** :
  export→import (fs stubbée au bord, pattern `usePdfConverter.test.tsx`)→
  comparaison des octets restaurés, ids de canvas intacts, poignée du content
  importé = handle du stub, matrice complète des comportements §5.

**Vérifier** : suite complète verte, caractérisation d'origine disparue (remplacée) ;
`useCollectionIO.test.tsx` et `useCollectionImporter.test.tsx` (lots 1–3 historiques)
toujours verts — tout échec ici est une régression du chemin v0.

## Lot 3 — UI export : dialogue chaîné de sélection des fichiers

**Objectif** : le parcours plan §4 côté utilisateur (le seul endroit où se
voient les poids et les décochages).

**Prérequis** : lots 1–2 commités.

**Faire** :

- Nouveau composant `src/components/common/forms/ExportLocalFilesForm.tsx`
  (nom à garder cohérent avec le registre des formulaires de dialogue) : liste
  des fichiers référencés groupés par source, cochables, **tous cochés par
  défaut**, taille par fichier et totale, indication des canevas impactés par
  ligne ; bouton de repli « exporter sans les fichiers locaux » (→
  `includeLocalFiles: false` du lot 1) ; permission demandée à l'ouverture
  (refus → état d'erreur bloquant + repli proposé, plan §4.2).
- `ExportCollectionForm.tsx` : après `onSubmit`, enchaîner ce dialogue si les
  collections sélectionnées contiennent des sources locales ; parcours sans
  local = strictement comme aujourd'hui.
- Décocher un fichier référencé = « partiel déclaré » (plan §4.3), confirmé une
  fois si ≥ 1 décochage ; la génération du `files[]` du lot 1 honore la
  sélection (passage de la liste des ids de fichiers retenus au hook — affiner
  la signature côté `exportCollections`).
- Clés i18n fr/en ; tests de composant (rôles accessibles, `user-event`) :
  état par défaut, décochage + confirmation, repli, refus de permission.

**Vérifier** : suite complète verte ; aucun nouveau `data-testid` ; les tests
hooks des lots 1–2 du présent fichier restent verts.

## Lot 4 — Scénario E2E aller-retour (Playwright, OPFS)

**Objectif** : prouver le critère n°1 de l'issue dans un navigateur réel :
ZIP d'une collection locale importé dans un profil vierge ouvre images et
vignettes, sans le répertoire d'origine ni réseau.

**Prérequis** : lot 3 commité.

**Faire** :

- Helper E2E : `addInitScript` remplaçant `window.showDirectoryPicker` et
  `window.showOpenFilePicker` par des handles **OPFS**
  (`navigator.storage.getDirectory()`) pointant sur un arbre de fixture (pages
  PNG + manifeste) — les pickers natifs ne sont pas interceptables par
  Playwright (vérifié : demandes #8850/#11288/#18267 sans suite). Générer une
  fixture PDF multipage minimale convertible par le test (ou injecter directement la
  source locale en base via les repositories exposés côté test si la conversion
  s'avère non déterministe en headless — documenter le choix pris).
- `e2e/local-export-import.spec.ts` : conversion ou amorçage d'une collection
  locale → export (capture du ZIP via `download.saveAs`) → **nouveau contexte**
  → import du ZIP avec picker OPFS de destination → vérification par rôles
  accessibles : vignette affichée, canevas ouvert, image du canevas rendue.
- Mettre à jour `docs/developpement.md` : lever l'exclusion « import de fichiers
  locaux, PDF » (l. ~59) pour ce périmètre et documenter la substitution OPFS
  comme frontière E2E ; la règle des dix exécutions consécutives s'applique
  (`npx playwright test e2e/local-export-import.spec.ts --repeat-each=10`
  vert, et re-vert à toute modification des lots antérieurs).

**Vérifier** : E2E existants (`export.spec.ts` notamment) inchangés et verts ;
dix exécutions consécutives du nouveau scénario consignées dans ce fichier.

## Lot 5 — Documentation de référence et clôture

**Objectif** : le format v1 et ses limites vivent dans les documents de
référence, pas seulement dans le plan.

**Prérequis** : lot 4 commité.

**Faire** :

- `docs/architecture.md` : section format d'export des collections (ZIP v1,
  disposition, `files[]`, `formatVersion`, versionnage) et modèle de données
  (le content local persisté garde sa poignée).
- `docs/DECISIONS.md` : nouvelle ADR « portabilité des collections locales :
  embarquement des octets et restauration sur disque » avec alternatives écartées
  (octets en IndexedDB, hybride) et déclencheurs de réouverture (reliaison
  legacy, pont GitHub, ZIP streamé — plan §8).
- `docs/developpement.md` : plafond de taille, limites connues, périmètre E2E à
  jour ; `docs/issues/4.md` et `docs/roadmap-issues.md` passés à l'état
  « implémenté, à valider » puis réévalués à la clôture GitHub.
- Relecture croisée des critères de validation de l'issue (fiche, section
  « Critères ») contre les tests existants ; tout critère sans test nominatif
  est un blocage à documenter ici.

**Vérifier** : suite + `tsc -b` ; liens internes des documents valides ;
`grep -r "TODO" ` sur les fichiers touchés par les lots 0–5 vide de nouveau
marqueur non documenté.

## Avancement

| Lot | Statut  | Session de réalisation                                                                 |
| --- | ------- | -------------------------------------------------------------------------------------- |
| 0   | fait    | 2026-12-15 (cette session — schémas v1, aucun changement de comportement)              |
| 1   | fait    | 2026-12-16 (cette session — octets référencés dans le ZIP)                             |
| 2   | fait    | 2026-12-16 (cette session — import v1, restauration sur disque, round-trip verrouillé) |
| 3   | à faire | —                                                                                      |
| 4   | à faire | —                                                                                      |
| 5   | à faire | —                                                                                      |

## Écarts

- **Lot 0 — aménagements de typage (aucun blocage, aucun changement de
  comportement)** :
  - `ExportedCollectionSchema.sources` accepte l'union _persisté | transféré_
    plutôt que le seul transféré : les fabrications des tests des lots 1–3
    historiques (`useCollectionIO.test.tsx`, `useCollectionImporter.test.tsx`)
    sont typées par la forme persistée et servent de garde-fous v0 — la carte
    « Vérifier » exige de les garder intacts et verts, le schéma devait donc
    rester un sur-ensemble valide. Depuis un JSON, la branche persistée n'ouvre
    que la voie distante (une poignée sérialisée `{}` est rejetée par les deux
    branches), donc pas de différence atteignable à l'exécution.
  - Un cast **de typage uniquement** (`as SourceWithContentAndThumbnail`) a été
    posé dans `useCollectionImporter.tsx` à l'appel de
    `addSourceWithContentAndThumbnail`, le temps que l'import consomme
    réellement la forme transférée (lot 2, qui réécrira cette zone).
- **Lot 1 — précisions d'implémentation (aucun blocage)** :
  - La lecture des octets passe par `getFile` de `data/utils/canvas.ts` plutôt
    que par `getFileFromHandle` appelé en direct : `getFile` EST cette chaîne
    (`queryPermission` → `requestPermission` → `getFileHandle`) plus le repli
    vers les poignées en mémoire (`useFSHandleStore`). Ce repli sert aussi de
    **seule frontière testable** pour la poignée : fake-indexeddb ne clone pas
    les fonctions, donc la ligne seedée garde une poignée inertée (`{}`, lot 8
    de `useRepository.test.tsx`) et le stub fonctionnel est enregistré dans le
    store sous `folderName` (pattern `localObjectUrls.test.tsx` /
    `useThumbnail.test.tsx`). Appelants de `canvas.ts` inchangés ; en
    production (poignée réelle) le repli n'est jamais atteint.
  - Échec bloquant = la collection sort entièrement du ZIP (JSON et binaires),
    sur le mécanisme déjà caractérisé de l'échec de manifest (`continue` après
    log d'erreur) ; le reste de l'export continue et le pipeline se termine
    `done`. Les entrées binaires sont tamponnées et ajoutées au ZIP
    uniquement quand la collection est entièrement assemblée (aucune orpheline
    sur échec).
  - Plafond §4.4 interprété **par export entier** (le ZIP est tout-en-mémoire),
    pas par collection : constante `MAX_LOCAL_FILES_SIZE = 1_500_000_000`
    (1,5 Go, dans l'ordre de grandeur du plan) ; dépassement = abandon de
    l'export, `setStatus('error')`, aucun téléchargement. Référence
    documentaire : lot 5.
  - Le premier describe inversé filtre les entrées `dir` que JSZip matérialise
    pour les dossiers intermédiaires (`sources/…/`) ; le pipeline d'import
    (lot 2) devra faire de même.
- **Lot 2 — précisions d'implémentation (aucun blocage)** :
  - Classification du pipeline ZIP : sont binaires (carte chemin → octets,
    jamais `JSON.parse`) toute entrée sous le préfixe `sources/` et toute
    entrée sans extension `.json` ; restent candidates à l'import les `.json`
    hors `sources/`, traitées exactement comme en v0 (une entrée manifeste
    hors disposition continue donc de produire le `error_import_collection`
    caractérisé). Les entrées inconnues de tout `files[]` sont ignorées.
  - **Statut final** (§5.6) : `error` est posé quand une collection **échoue
    par les voies nouvelles** (v1, ou v0 à source locale sans octets — §5.2) ;
    les échecs de la voie v0 historique conservent le contrat `done` verrouillé
    par les tests des lots 1–2 (« tout échec ici est une régression du chemin
    v0 », carte lot 2). La distinction « déclaré / silencieux » est donc portée
    par la voie d'import, pas seulement par le log.
  - **Réévaluation des branches `ConstraintError` mortes** (§5.6) : en v1,
    l'existence de la collection est vérifiée avant toute écriture
    (`exists`) et le `FunctionResult` d'`add` est honoré dans la transaction —
    la branche « collection déjà présente » vit à nouveau pour les archives v1
    (échec déclaré, aucune écriture). En v0 le code et ses caractérisations
    sont inchangés ; la branche y reste morte, verrouillée par
    `useCollectionImporter.test.tsx` (comportement documenté, pas corrigé).
  - **Tout-ou-rien base** : la phase d'écriture d'une collection v1 s'exécute
    dans une transaction unique via `inImportTransaction` (nouvelle sortie de
    `dbFactory`, périmètre `db.tables`, marquée migration pour préserver les
    dates importées). Le plan §9 ne listait pas `dbFactory` : c'est la seule
    voie conforme à la règle d'architecture 5 (pas de Dexie hors
    `repositories/indexeddb/`) pour un scope multi-repositories. Les repositories
    imbriqués joignent la transaction parente (sémantique Dexie vérifiée).
  - **Sources restaurées** : nouvelle méthode `restoreForImport` sur
    `SourceRepository` (`sources.ts` + `types.ts`, plan §9) — écriture si l'id
    est libre, réutilisation contrôlée (`name`/`type`/`pageCount`) sinon,
    conflit = `SourceIdConflictError` et échec de la collection. La collision
    d'id s'applique aussi aux sources distantes de la voie v1 (§5.4 ne
    distingue pas).
  - **Poignée restaurée** : le content persisté porte le sous-dossier réel
    créé par `getDirectoryHandle(folderName, { create: true })` (schéma
    persisté inchangé, lecteurs intouchés) ; après le succès, la poignée
    rejoint aussi `useFSHandleStore.addDirectoryHandle` (mémoire + table
    `handles`), comme un pick manuel via `useConvertedFileIO` — le plan ne le
    nommait pas, c'est la condition de persistance du cache de repli de
    `canvas.getFile`.
  - **Collection « sans nouveau fichier à écrire »** (§5.3) : condition =
    toutes les sources locales déjà en base (réutilisation), pas `files[]`
    vide — un v1 avec source à restaurer et `files[]: []` (repli
    `includeLocalFiles: false` du lot 1) ouvre donc le picker pour créer le
    sous-dossier et donner une poignée réelle à la source, et avertit du
    partiel déclaré ; un import JSON direct (`importOneCollection`) d'un v1
    aux `files[]` non vides échoue en validation (aucune archive → entrées
    absentes), sans semi-état.
  - Le re-fetch des `manifestId` du content est conservé à l'identique en v1
    (résultat ignoré, caractérisation v0) ; pour un manifestId local (nom de
    fichier disque), `fetchManifest` rend une erreur en valeur sans réseau.
  - Détail de test (pas du produit) : le stub de destination définit ses
    méthodes **non énumérables** — un vrai `FileSystemDirectoryHandle` les
    porte sur son prototype, et fake-indexeddb lèverait `DataCloneError` sur
    toute fonction énumérable clonée via `sourceContents`.
