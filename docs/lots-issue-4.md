# Lots d'implémentation — issue #4 (export/import des collections locales)

> Exécution de [plan-issue-4.md](./plan-issue-4.md), lot par lot, **chaque lot
> dans une nouvelle session**. Les cartes ci-dessous sont auto-suffisantes : le
> contexte complet se lit dans le plan (sections référencées), la fiche
> [issues/4.md](./issues/4.md) et les fichiers de test cités. Les lots 0→8 sont
> **séquentiels** : ne jamais lancer un lot dont un prédécesseur n'est pas
> commité sur la branche courante.
>
> **Renumérotation (2026-12-16)** : pour ramener chaque carte à une charge de
> session, les lots ouverts ont été scindés deux par deux — ancien lot 3 →
> **lots 3 et 4**, ancien lot 4 → **lots 5 et 6**, ancien lot 5 → **lots 7 et
> 8**. Les lots 0–2, commités, gardent leur numéro ; les cartes et écarts
> déjà rédigés ont vu leurs renvois vers les lots 3→8 recalés sur la nouvelle
> numérotation, leur contenu technique reste celui d'origine.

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
  arrive aux lots 3–4 via `ExportCollectionOptions.includeLocalFiles`, à créer ici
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

## Lot 3 — Composant `ExportLocalFilesForm` (monté seul, non chaîné)

**Objectif** : construire le dialogue de sélection des fichiers référencés
(plan §4.1–4.2) comme composant autonome, testable et montable via le registre
des dialogues, **sans encore toucher au parcours d'export existant**.

**Prérequis** : lot 2 commité.

**Faire** :

- Nouveau composant `src/components/common/forms/ExportLocalFilesForm.tsx`
  (nom à garder cohérent avec le registre des formulaires de dialogue, cf.
  `useDialog`) : liste des fichiers **référencés** groupée par source, cochables,
  **tous cochés par défaut**, taille par fichier et totale (la somme sert
  d'avertissement de prévention), indication des canevas impactés par ligne.
  Source des fichiers : `collectReferencedLocalFiles`
  (`src/data/utils/collectionArchive.ts`, issu du lot 1) — ne pas réécrire la
  collecte.
- Permission de lecture demandée **à l'ouverture** du dialogue
  (`queryPermission` puis `requestPermission`, cf. `data/utils/canvas.ts`
  `getFile` pour la chaîne) ; refus → état d'erreur bloquant dans le dialogue,
  avec repli proposé « exporter sans les fichiers locaux » (plan §4.2). Échap =
  même repli (plan §6).
- Surface de callbacks fixée ici (`onConfirm(selection)` / `onFallback()`),
  **consommée au lot 4 seulement** : à ce lot, le composant est monté par ses
  tests et par le registre, pas par `ExportCollectionForm`.
- Clés i18n fr/en pour toute chaîne nouvelle.

**Vérifier** : tests de composant (rôles accessibles, `user-event`, pas de
`data-testid`) : état par défaut tout coché avec tailles affichées, décochage,
bouton de repli, ouverture avec permission refusée → état d'erreur + repli ;
suite complète verte ; **le parcours d'export existant est strictement inchangé
à ce lot** (`export.spec.ts` et les tests hooks des lots 1–2 verts sans
modification).

## Lot 4 — Chaînage UI et contrat « partiel déclaré » côté hook

**Objectif** : la sélection faite dans le dialogue du lot 3 pilote réellement
l'archive produite, et le dialogue s'enchaîne au formulaire d'export.

**Prérequis** : lot 3 commité.

**Faire** :

- `ExportCollectionForm.tsx` : après `onSubmit`, enchaîner `ExportLocalFilesForm`
  si les collections sélectionnées contiennent des sources locales (détection
  via les contents, sans nouvelle lecture disque) ; parcours sans local =
  strictement comme aujourd'hui, sans étape ni prompt (plan §4.1).
- `ExportCollectionOptions` : ajouter la sélection des fichiers retenus (liste
  d'ids/chemins par source locale) à la signature de
  `useCollectionIO.exportCollections` ; la génération du `files[]` et des entrées
  binaires du lot 1 **honore la sélection** ; absence de sélection = tout
  référencé (comportement du lot 1 inchangé, notamment pour les tests existants
  et la voie programmatique). Le repli du dialogue (bouton/Échap) passe
  `includeLocalFiles: false` du lot 1.
- Décocher ≥ 1 fichier référencé → export « partiel déclaré » (plan §4.3) :
  **confirmation unique** avant génération, puis ZIP dont `files[]` est le
  sous-ensemble coché.
- Tests : côté hook — sélection honorée (`files[]` et entrées binaires du
  sous-ensemble, `formatVersion` conservé), absence de sélection = comportement
  du lot 1, garde-fous v0 intacts ; côté composant — chaînage déclenché quand il
  y a du local et absent sur collection purement distante, confirmation au
  décochage, repli → `includeLocalFiles: false`.

**Vérifier** : suite complète verte, en particulier
`localSourcesRoundTrip.test.tsx` (round-trip d'une sélection partielle importable
en avertissement, jamais en échec) et les tests des lots 1–2 inchangés et verts.

## Lot 5 — Socle E2E : substitution OPFS des pickers et fixtures

**Objectif** : rendre la mécanique navigateur fiable **avant** d'écrire le
scénario aller-retour — le point dur du lot est l'interception des pickers
natifs et l'amorçage déterministe d'une source locale, pas le parcours lui-même.

**Prérequis** : lot 4 commité.

**Faire** :

- Helper E2E (sous `e2e/`, réutilisable) : `addInitScript` remplaçant
  `window.showDirectoryPicker` et `window.showOpenFilePicker` par des handles
  **OPFS** (`navigator.storage.getDirectory()`) pointant sur un arbre de fixture
  (pages PNG + manifeste) — les pickers natifs ne sont pas interceptables par
  Playwright (vérifié : demandes #8850/#11288/#18267 sans suite).
- Amorçage d'une collection locale en base de test : fixture PDF multipage
  minimale convertible, **ou** injection directe de la source via les
  repositories exposés côté test si la conversion s'avère non déterministe en
  headless — documenter le choix pris dans la section « Écarts ».
- Test de validation du socle : une spec minimale prouvant que la substitution
  est transparente pour l'application (le parcours touche bien les handles OPFS
  et lit la fixture) — spec squelette appelée à devenir celle du lot 6, ou
  helper pur vérifié par son premier usage au lot 6.

**Vérifier** : E2E existants (`export.spec.ts` notamment) inchangés et verts ;
le socle fonctionne en headless Chromium sans fenêtre de picker bloquante.

## Lot 6 — Scénario E2E aller-retour complet

**Objectif** : prouver le critère n°1 de l'issue dans un navigateur réel :
ZIP d'une collection locale importé dans un profil vierge ouvre images et
vignettes, sans le répertoire d'origine ni réseau.

**Prérequis** : lot 5 commité.

**Faire** :

- `e2e/local-export-import.spec.ts` sur le socle du lot 5 : amorçage/conversion
  d'une collection locale → export (capture du ZIP via `download.saveAs`) →
  **nouveau contexte** (profil vierge) → import du ZIP avec picker OPFS de
  destination → vérification par rôles accessibles : vignette affichée, canevas
  ouvert, image du canevas rendue.
- Mettre à jour `docs/developpement.md` : lever l'exclusion « import de fichiers
  locaux, PDF » (l. ~59) pour ce périmètre et documenter la substitution OPFS
  comme frontière E2E.
- Règle des dix exécutions consécutives :
  `npx playwright test e2e/local-export-import.spec.ts --repeat-each=10` vert,
  résultat consigné dans le présent fichier ; re-vert à toute modification des
  lots antérieurs.

**Vérifier** : E2E existants inchangés et verts ; dix exécutions consécutives
consignées dans le présent fichier.

## Lot 7 — Documentation de référence du format v1

**Objectif** : le format v1 et ses choix structurants vivent dans les documents
de référence, pas seulement dans le plan.

**Prérequis** : lot 6 commité.

**Faire** :

- `docs/architecture.md` : section format d'export des collections (ZIP v1,
  disposition, `files[]`, `formatVersion`, versionnage) et modèle de données
  (le content local persisté garde sa poignée).
- `docs/DECISIONS.md` : nouvelle ADR « portabilité des collections locales :
  embarquement des octets et restauration sur disque » avec alternatives écartées
  (octets en IndexedDB, hybride) et déclencheurs de réouverture (reliaison
  legacy, pont GitHub, ZIP streamé — plan §8).

**Vérifier** : liens internes des documents valides ; les termes employés
recoupent le code réel (constante `MAX_LOCAL_FILES_SIZE`, disposition
`sources/<idSource>/…`).

## Lot 8 — Clôture de l'issue

**Objectif** : mettre à jour les fiches de suivi et vérifier que chaque critère
de l'issue est verrouillé par un test nominatif.

**Prérequis** : lot 7 commité.

**Faire** :

- `docs/developpement.md` : plafond de taille, limites connues, périmètre E2E à
  jour ; relire les renvois « lot N » restés dans les commentaires du code
  touché par les lots 0–7 pour qu'ils pointent la numérotation finale.
- `docs/issues/4.md` et `docs/roadmap-issues.md` passés à l'état « implémenté, à
  valider » ; puis réévalués à la clôture GitHub.
- Relecture croisée des critères de validation de l'issue (fiche, section
  « Critères ») contre les tests existants ; tout critère sans test nominatif
  est un blocage à documenter dans la section « Écarts ».

**Vérifier** : suite complète + `npx tsc -b` verts ; liens internes valides ;
`grep -r "TODO"` sur les fichiers touchés par les lots 0–8 vide de nouveau
marqueur non documenté.

## Avancement

| Lot | Statut | Session de réalisation                                                                           |
| --- | ------ | ------------------------------------------------------------------------------------------------ |
| 0   | fait   | 2026-12-15 (cette session — schémas v1, aucun changement de comportement)                        |
| 1   | fait   | 2026-12-16 (cette session — octets référencés dans le ZIP)                                       |
| 2   | fait   | 2026-12-16 (cette session — import v1, restauration sur disque, round-trip verrouillé)           |
| 3   | fait   | 2026-12-16 (cette session — `ExportLocalFilesForm` autonome + registre)                          |
| 4   | fait   | 2026-12-16 (cette session — chaînage du dialogue et sélection honorée)                           |
| 5   | fait   | 2026-12-17 (cette session — socle OPFS : pickers substitués, fixture PDF, épreuve de conversion) |
| 6   | fait   | 2026-12-17 (cette session — scénario E2E aller-retour complet, dix exécutions vertes)            |
| 7   | fait   | 2026-12-17 (cette session — docs de référence du format v1 : architecture §7 + D-016)            |
| 8   | fait   | 2026-12-17 (cette session — clôture : limites et renvois, suivi, rétablissement des garde-fous)  |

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
    documentaire : lots 7–8.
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
- **Lot 3 — précisions d'implémentation (aucun blocage)** :
  - Nouveau hook de données `useCollectionLocalSources`
    (`src/hooks/data/collections/`, testé sur le harnais) : le plan §9 ne
    nommait pas d'accesseur « sources locales de N collections » ; c'est la
    voie conforme (repositories via `dbFactory`, `useQuery` comme
    `useSource`) pour que le dialogue construise sa liste sans accès direct à la
    base ni boucle de hooks par collection. La liste est l'union
    dédupliquée des sources locales des collections, les références dont la
    source n'existe plus étant ignorées.
  - Représentation de la sélection figée pour le lot 4 :
    `LocalFilesSelection = Record<sourceId, path[]>` (chemins relatifs à
    `<folderName>/`, tableau vide = tout décoché) ; résultat du dialogue via
    le registre : `{ includeLocalFiles: true, selection }` ou
    `{ includeLocalFiles: false }`. Échap/Annuler résout le `openForm` en
    `undefined` : c'est au lot 4 de traduire cela en repli (plan §6), la
    carte Échap est donc vérifiée par la voie `onFallback` du bouton.
  - Tailles affichées en unités décimales (Ko/Mo/Go) via clés i18n
    `unit_size_*`, cohérentes avec le plafond documenté en Mo au lot 1 ; la
    somme cochée est affichée en permanence et un avertissement explicite
    (`warning_export_local_files_size`) apparaît au-delà de
    `MAX_LOCAL_FILES_SIZE` — sans blocage ici, le refus restant porté par
    l'export (lot 1).
  - Lecture des tailles : `getFile` par fichier référencé (objets `File`
    paresseux, octets non chargés) ; la permission est ainsi demandée dès le
    premier fichier, soit « à l'ouverture » au sens du plan §4.2. Refus →
    état d'erreur bloquant nommant le dossier (`role='alert'`,
    `setCanSubmit(false)`), lecture illisible → variante `…_read`.
  - Détail de test : le nommage des lignes (chemins identiques entre
    sources) est distingué par `getByRole('group', { name: sourceName })` —
    le nom de la source est rendu en texte littéral dans la `legend`, la
    taille et les canevas portent des clés i18n assertées via le stub `t`.
- **Lot 4 — précisions d'implémentation (aucun blocage)** :
  - Le chaînage est en **deux passes** : le slot unique de l'`AlertDialogContext`
    (contrat verrouillé par `useDialog.test.tsx` — la seconde ouverture remplace
    la première) démonte `ExportCollectionForm` quand `exportLocalFiles`
    s'ouvre. Exécuter l'export depuis la continuation de ce `onSubmit` démonté
    perdrait le bilan (logs, progression, erreurs de plafond et échecs
    bloquants) — un « faux succès » côté UI, ce que l'issue combat. `onSubmit`
    enchaîne donc, puis **rouvre** `openForm('exportCollection', {
collectionIds, deferredOptions })` : l'instance différée ne rend que les
    panneaux et lance `exportCollections` à son montage (garde `useRef` contre
    le double montage StrictMode). Le parcours sans local — une seule passe,
    `exportCollections(collectionIds, values)` — est strictement inchangé :
    `e2e/export.spec.ts` vert, non modifié.
  - Le type `LocalFilesSelection` a **déménagé** de `ExportLocalFilesForm.tsx`
    vers `data/utils/collectionArchive.ts` : la couche hook/data ne peut pas
    importer depuis `components/` (sens de dépendance observé partout dans le
    dépôt).
  - La confirmation unique du partiel déclaré (§4.3) est **inline** dans le
    dialogue de sélection : avertissement nommant les canevas exclus et bouton
    dédié ; la seconde soumission (bouton « Exporter » du pied de dialogue) y
    équivaut. Un dialogue de confirmation supplémentaire passerait par le slot
    unique, démonterait le dialogue de sélection et ferait perdre la liste en
    cours d'édition. La bascule d'un cochage ne referme pas l'avertissement :
    tant que la sélection reste partielle, il s'affiche et sa liste de canevas
    est recalculée en direct.
  - Sémantique de `localFilesSelection` côté hook : carte définie mais source
    absente de la carte = **tout référencé** pour cette source (voie
    programmatique et comportement du lot 1 intacts) ; tableau vide = tout
    décoché (`files[]` vide, importable en avertissement — écart du lot 2
    « source à restaurer sans octets »). Les fichiers non retenus ne sont
    jamais ouverts (`getFile` non appelé) ni comptés au plafond §4.4.
  - Échap/Annuler sur le dialogue chaîné (résolution `undefined`, contrat figé
    au lot 3) est traduit par le chaînage en repli `{ includeLocalFiles: false }`
    (plan §6).
  - La détection du chaînage verrouille le bouton de confirmation pendant le
    chargement des contents (`setCanSubmit(!isLoading)`) : soumettre avant la
    fin de la lecture de la base ferait sauter l'étape de sélection sur une
    collection locale.
- **Lot 5 — précisions d'implémentation (aucun blocage)** :
  - **Amorçage retenu : la conversion PDF par l'UI** (première option de la
    carte), pas l'injection directe via repositories. La conversion est
    déterministe en headless Chromium : `e2e/local-files-socle.spec.ts` verte
    sur **10 exécutions consécutives** (`--repeat-each=10`, 20/20, 8 s — même
    discipline que le lot 6) plus les runs de clôture ; le parcours réel exerce
    de surcroît la substitution des pickers, ce que l'injection n'aurait pas
    prouvée.
  - Faits vérifiés au spike (script Playwright dédié, consignés dans
    `e2e/helpers/local-files.ts`) : les handles OPFS sont de vrais
    `FileSystem*Handle` ; `queryPermission`/`requestPermission` y retournent
    toujours `granted` (ni prompt ni geste utilisateur) ; ils se clonent dans
    IndexedDB et restent utilisables après rechargement de page ; un contexte
    neuf a un OPFS vide (isolation de profil dont dépendra le lot 6). Le handle
    de racine a un `name` vide : le stub retourne donc des **sous-dossiers
    nommés** — `folderName` (=`dirHandle.name`) entre dans les ids de canevas
    (§3) et dans le découpage de `canvas.getFile` ; un nom vide casserait la
    chaîne.
  - Aiguillage du `showDirectoryPicker` substitué sur l'option `mode` :
    `readwrite` (picker de destination de l'import) → `e2e-dest/` ; absent
    (sortie de conversion, `{ startIn }`) ou `read` (reprise de permission de
    `useConvertedFileIO`) → `e2e-out/`. Sans que les specs aient à piloter le
    stub, la conversion écrit ailleurs que l'import ne restaure, et toute
    reprise de permission retombe sur le dossier source. `showOpenFilePicker`
    retourne le PDF de fixture écrit à la racine de l'OPFS.
  - Fixture PDF : `e2e/fixtures/sample.pdf`, 2 pages 200×140 pt, géométrie pure
    sans texte (aucune police : le rendu des polices varie selon les
    plateformes), produit par `scripts/generate-e2e-pdf.mjs` (déterminisme
    vérifié sha256 ; parsability vérifiée avec `pdfjs-dist/legacy`). Il est
    injecté **en base64 dans l'`addInitScript`** (≈ 1 Ko) — `page.route`
    n'atteint pas le contexte d'un init script, c'est la seule voie pour que
    l'octet du fichier soit disponible avant le premier picker.
  - Choix de squelette : la spec d'épreuve est un fichier propre,
    `e2e/local-files-socle.spec.ts`, qui reste comme garantie permanente du
    socle ; le lot 6 aura sa spec dédiée `e2e/local-export-import.spec.ts`
    (option « spec appelée à devenir celle du lot 6 » écartée pour ne pas
    démarrer la règle des dix exécutions sur un fichier voué à être réécrit).
  - `e2e/globals.d.ts` : portées minimales de la File System Access API pour le
    projet e2e (`global.d.ts` de l'app n'est pas dans `tsconfig.e2e.json`) ;
    c'est un fichier de types, pas une frontière de stub.
  - Lecture IDB de bas niveau ajoutée (`readStoredLocalSources`,
    `e2e/helpers/indexeddb.ts`) : la ligne `sourceContents` **est** le content
    (discriminant `type` au sommet, pas d'emballage `.content`) — découvert au
    premier run, consigné ici car la relecture du lot 6 s'appuiera sur le même
    format.
- **Lot 6 — précisions d'implémentation (aucun blocage)** :
  - Règle des dix exécutions : la commande
    `npx playwright test e2e/local-export-import.spec.ts --repeat-each=10 --workers=1`
    est **verte (20/20, 3 min 24 s)**, plus la suite E2E complète (24 tests)
    verte sans modification des specs existantes. Note d'exécution :
    `--repeat-each=10` avec les 10 workers par défaut met dix conversions PDF
    de front et affame le rendu (`pdfjs` en headless) — les échecs obtenus en
    parallèle ne sont pas des échecs du parcours ; la discipline déjà consignée
    dans `developpement.md` (dix passages, un worker) s'applique donc avec
    `--workers=1`.
  - Aller-retour en **deux tests séquentiels** d'un même fichier : le profil
    source (contexte partagé des deux tests, pattern `export.spec.ts`) construit
    la matière (conversion → collection des DEUX pages via début/fin de
    sélection → annotation de contrôle → export chaîné, sélection par défaut)
    et capture le ZIP en mémoire ; le second test crée un **contexte neuf**
    (IndexedDB et OPFS vierges — l'isolation vérifiée au lot 5 est la porte
    d'entrée du profil vierge) et n'utilise jamais le fichier `sample.pdf` ni
    `e2e-out/` comme source : preuve « sans répertoire d'origine » par
    l'absence — le seed du stub recrée `e2e-out/` vide au premier picker, et la
    restauration écrit dans `e2e-dest/<folderName>/`.
  - Frontière E2E de l'import d'archive : le ZIP arrive par
    `setInputFiles` sur le `input[type=file]` du dialogue (cible hors rôle,
    documentée dans la spec — le picker natif de fichiers n'est pas pilotable,
    constat lot 5) ; tout le reste du scénario est asserté par rôles
    accessibles, libellés FR et logs FR du bilan (§5.6) ; l'assertion
    « l'image est affichée » est **pixel** (`e2e/helpers/screenshots.ts`, PNG
    décodé sans dépendance nouvelle) : le `aria-label` que
    `CanvasViewerOSDContent` passe à `OpenSeadragonViewer` n'est pas rendu dans
    le DOM (vérifié au spike) et une image `blob:` ne produit ni rôle ni
    réponse réseau observables (constat Q9) ; la zone est ciblée par la classe
    de contrat de la librairie (`div.openseadragon-container`), et la capture
    centrée 60×40 exclut les contrôles OSD. Les deux canevas doivent rendre des
    pixels DIFFÉRENTS : preuve que c'est bien l'image de chaque page qui
    s'affiche, pas une seule restauration croisée.
  - Journeys : `createCollectionFromSource` est refactoré en un noyau partagé
    `createCollectionFromCardLink` (route + carte + nombre de canvas) — le
    parcours IIIF historique est strictement inchangé (specs existantes vertes
    sans modification) ; la variante locale sélectionne la PLAGE début→fin
    (menu `menu_define_end`, jamais exercé en E2E jusque-là). Le chaînage
    export (dialogue du lot 4 exercé pour la première fois en navigateur réel)
    est inline dans la spec, qui vérifie entre les deux clics l'état « tous
    cochés » et le bouton de repli.
  - Détail de preuve : le regex `log_collection_imported_success` n'est pas
    ancré — le LoggerPanel préfixe chaque ligne de son horodatage — et le
    « fichier » nommé dans le log est l'**entrée JSON de l'archive**, pas
    `exported_collections.zip` (contrat des lots 1–2 tel quel, non corrigé).
- **Lot 7 — précisions rédactionnelles (aucun blocage)** :
  - `docs/architecture.md` : la phrase « Les sources locales sérialisées en
    JSON restent soumises à la validation existante de leur handle de
    répertoire » est **remplacée** — elle n'était plus vraie que pour la voie
    v0 : depuis un JSON isolé, une source locale est rejetée au schéma
    (poignée sérialisée `{}` ou `files[]` sans archive, écart du lot 2), ce que
    la nouvelle phrase énonce avec le garde-fou §5.2 ; le paragraphe export
    renvoie désormais à la sous-section « Format d'archive des collections
    (v1) » et la date de dernière vérification du document est reprise
    (2026-12-17).
  - Le renvoi du commentaire `MAX_LOCAL_FILES_SIZE` (« documentation de
    référence … aux lots 7–8 ») est laissé en l'état dans le code : la revue
    des renvois « lot N » dans les commentaires est dévolue au lot 8 par sa
    carte ; la part documentation de référence est livrée ici
    (`architecture.md` §7 et D-016), la part limites de `developpement.md`
    reste au lot 8.
  - La valeur du plafond est écrite dans les deux documents sous ses deux
    formes indissociables — `MAX_LOCAL_FILES_SIZE` = 1,5 Go
    (`1_500_000_000` octets, la constante elle-même) — pour que le document de
    référence ne puisse pas diverger de la constante par un arrondi de lecture
    (l'UI, elle, l'affiche en Mo via les clés i18n, cf. écart du lot 3).
- **Lot 8 — clôture : garde-fous rétablis et relecture croisée (aucun blocage)** :
  - **Trois tests du lot 1 perdus à la réécriture du lot 2** : la
    caractérisation inversée du lot 1 contenait les réflexions côté hook du
    repli `includeLocalFiles: false` (forme historique du ZIP, `files[]` vide,
    `formatVersion` conservé, `log_local_files_excluded`), du refus de
    permission (échec bloquant nommant le dossier, `error_export_local_permission`)
    et du plafond §4.4 (refus de l'export entier, aucun ZIP, statut `error`) ;
    la réécriture en `localSourcesRoundTrip.test.tsx` du lot 2 ne les a pas
    reportés, alors que la matrice du plan §7 les exige et que la carte du lot 1
    nommait le test de repli. Rétablis au lot 8 dans le fichier de round-trip
    (describe « issue #4, lot 1 — réflexions du comportement d'export côté hook
    (rétablis au lot 8) »), plus une **quatrième voie** aussi sans test
    nominatif depuis le lot 1 : le fichier illisible à l'export
    (`error_export_local_read`, variante non-permission de l'échec bloquant
    §4.2). La fabrique de poignée stubbée gagne les options `sizes`/
    `readFailures` du lot 1 d'origine (identiques).
  - **Deux branches du lot 3 verrouillées à la clôture** : la variante «
    fichier illisible » de l'état bloquant du dialogue (`error_export_local_files_read`)
    et l'avertissement de prévention au-delà du plafond
    (`warning_export_local_files_size`) étaient livrés sans test nominatif — la
    carte du lot 3 ni le plan §7 ne les exigeaient pas explicitement ; deux
    tests de composant ajoutés au lot 8.
  - **Renvois « lot N » dans le code** : seul le commentaire de
    `MAX_LOCAL_FILES_SIZE` (« documentation de référence … aux lots 7–8 »)
    restait prospectif (cf. écart du lot 7) — il pointe désormais les documents
    finaux (`architecture.md` §7, D-016, `developpement.md`). Tous les autres
    renvois « lot N » du code touché par les lots 0–7 sont conformes à la
    numérotation finale (les lots 0–2 n'ont pas bougé, les réflexions post-
    renumérotation ont été écrites dans la numérotation finale). Les
    « Lot N » des tests de la campagne Q11 (`useCollectionIO.test.tsx`,
    `useCollectionImporter.test.tsx` et apparentés) relèvent d'une numérotation
    distincte (docs/roadmap.md) et ne concernent pas l'issue #4.
  - **`grep TODO` sur les fichiers touchés par les lots 0–8** : les seuls
    marqueurs trouvés sont préexistants à l'issue #4 — le commentaire
    « TODO au source de `data/utils/export.ts » et la note « Id codé en dur »
caractérisés par la campagne Q11 dans `useCollectionIO.test.tsx`, et la
note `sources: []`de`useCollectionImporter.tsx`(commit`cb4338f7`) —
    aucun nouveau marqueur non documenté.
  - **Relecture croisée des critères de la fiche (section « Critères »)** —
    chaque critère est verrouillé par des tests nominatifs :
    1. _profil vierge, sans dossier d'origine ni réseau, images et vignettes
       rouverts, octets comparés, références et annotations conservées_ :
       `e2e/local-export-import.spec.ts` (test « profil vierge » : contexte
       neuf, vignettes décodées, preuve pixel des deux canevas distincts,
       annotation de contrôle revenue sur son canevas) et
       `localSourcesRoundTrip.test.tsx` (test « round-trip v1 complet » :
       octets comparés à l'origine, ids de canevas intacts, poignée réelle
       restaurée) ;
    2. _distant et legacy restent importables ; v0 sans octets ou ZIP incomplet
       échoue ou avertit sans faux succès_ : garde-fous v0 intacts de
       `useCollectionIO.test.tsx` et `useCollectionImporter.test.tsx`,
       `localSourcesRoundTrip.test.tsx` (describes « archive v0 à source
       locale », « collections mixtes », « `files[]` en défaut », « version
       d'archive inconnue », « partiel déclaré ») ;
    3. _permissions, annulations, collisions et échecs d'écriture documentés et
       testés ; vérifications de `developpement.md` ; règle des dix exécutions_ :
       versant export — tests rétablis ci-dessus plus
       `ExportLocalFilesForm`/`ExportCollectionForm` (permission refusée,
       repli, Échap) ; versant import — describes « collisions » et
       « tout-ou-rien et échecs propres » (picker annulé, écriture refusée,
       échec DB après disque) ; dix exécutions de l'aller-retour consignées au
       lot 6 et re-vertes en confirmation simple au lot 8 (aucun code de
       production modifié depuis, hormis des commentaires).
  - **Vérifications de clôture** : `npx vitest run` vert (1 622 tests, 1 fichier
    ignoré, 3 todo), `npx tsc -b` vert, ESLint et Prettier propres sur les
    fichiers touchés, aller-retour E2E reconfirmé en un passage (2/2), liens
    internes des documents validés. `docs/developpement.md` : l'entrée
    « Pièges connus » n°10 porte le plafond et les limites connues ; le
    périmètre E2E était à jour depuis le lot 6.
