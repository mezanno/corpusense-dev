# Plan — export et import des collections de fichiers locaux

> Specification retenue pour l'[issue #4](./issues/4.md) après arbitrage complet
> (grilling 2026-12-15). Le comportement actuel est **reproduit à l'exécution** et
> verrouillé par le test de caractérisation
> `src/hooks/data/collections/__tests__/localSourcesExportImport.test.tsx`
> (règle 7 de `developpement.md` : documenté, pas corrigé). Ce document décrit ce
> qu'il faut construire ; le test sera inversé vers le nouveau contrat au moment
> de l'implémentation, découpée en sessions autonomes dans
> [lots-issue-4.md](./lots-issue-4.md).

## 1. Diagnostic verrouillé

- **Export** : `useCollectionIO` ne lit jamais la poignée locale ; le ZIP ne
  contient que le JSON de collection, où `content.localFile.outputDirectoryHandle`
  est sérialisé `{}` (aucune propriété énumérable). L'export se déclare
  `Export completed successfully.` sans erreur ni avertissement : **le premier
  échec réel est là**.
- **Import** : `LocalFileSchema` exige `z.instanceof(FileSystemDirectoryHandle)` ;
  `{}` le rejette, le schéma legacy ne s'applique pas (la collection a des
  `sources`), et `importCollection` abandonne **la collection entière** sans rien
  écrire, pendant que le pipeline ZIP termine en statut `done`.

## 2. Contrat de portabilité retenu

**Archive autonome avec restauration sur le disque de l'utilisateur** (option
retenue parmi « octets en IndexedDB » et « hybride ») : les octets voyagent dans
le ZIP et sont réécrits dans un répertoire que l'utilisateur choisit à l'import,
via `showDirectoryPicker({ mode: 'readwrite' })`. Une nouvelle poignée réelle est
stockée dans le content restauré — les lecteurs (`data/utils/canvas.ts`,
`useTileSource`, `useThumbnail`, workers OCR) restent **inchangés**.

## 3. Format d'export v1

- **Disposition du ZIP** : `<NomCollection>.json` (comme aujourd'hui) plus, pour
  chaque source locale, le miroir
  `sources/<idSource>/<folderName>/<fichier>` des fichiers **référencés** par le
  manifeste : pages et vignettes des canvas (ids `<dossier>/<fichier>.png`) et le
  `<baseName>_manifest.json` de disque. Jamais le répertoire entier.
- **JSON de collection** : nouveau champ **`formatVersion: 1` sur tous les
  exports** (y compris purement distants) ; champ absent = v0 (comportement
  historique).
- **Forme transférée d'une source locale** : le content porte un `localFile`
  **sans poignée** : `{ folderName, manifestName, timestamp, files: [{ path, size }] }`
  (`path` = nom de fichier relatif à `<folderName>/`). Un **schéma de transfert**
  distinct du schéma persisté (`LocalFileSchema` garde le
  `z.instanceof(FileSystemDirectoryHandle)` pour la base).
- Pas de checksum en v1 ; les tailles servent à la validation de présence.
- Les **ids de canvas restent intacts** (le nom de dossier est re-créé à
  l'identique à l'import, §5.3) : canevas, annotations, workers et modèles se
  rattachent sans aucune réécriture.

## 4. Export — parcours et règles

1. `ExportCollectionForm` inchangé ; à la validation, si les collections
   contiennent des sources locales, ouverture d'un **dialogue chaîné**
   « Quels fichiers locaux embarquer ? » : liste des fichiers référencés,
   groupée par source, **tous cochés par défaut**, poids affichés (total =
   l'avertissement de prévention), indication des canevas impactés par ligne.
   Les exports purement distants gardent le parcours actuel, sans étape ni
   prompt.
2. La **permission de lecture** est demandée à l'ouverture de ce dialogue
   (délibérément différée à une intention explicite). Refus → **erreur
   bloquante**, avec repli conscient proposé : « exporter sans les fichiers
   locaux » (ZIP v0, clairement averti comme non portable).
3. Décocher un fichier référencé est possible : export « **partiel déclaré** » —
   `files[]` = sous-ensemble coché ; ce n'est jamais un échec d'import, c'est un
   avertissement nommant les canevas dont les pages seront absentes (§5.6).
4. **Plafond dur de taille** (calibré en implémentation, ordre de grandeur
   1–2 Go, valeur documentée) : au-delà, export refusé avec message explicite ;
   la construction du ZIP reste tout-en-mémoire comme aujourd'hui.

## 5. Import — parcours et matrice de comportements

1. Le parcours ZIP distingue **entrées binaires et entrées JSON** (fini le
   `JSON.parse` de tout) ; les entrées absentes de tout `files[]` sont ignorées.
2. **Version et legacy** : `formatVersion` absent → chemin actuel (schéma
   courant puis legacy) **sauf** source locale sans octets : échec explicite de
   la source, nommant le dossier d'origine attendu (« reliez ou réexportez ») ;
   la reliaison automatique est hors périmètre v1 (§8).
3. **Un picker de destination par collection** contenant des fichiers à écrire.
   Le dossier choisi sert de **parent** ; les sous-dossiers `<folderName>` sont
   créés via `getDirectoryHandle(name, { create: true })` — le nom d'origine est
   ainsi garanti sans dépendre de l'utilisateur ; fusion dans un sous-dossier
   homonyme existant (sources converties dans le même dossier). Une collection
   dont toutes les sources locales existent déjà en base : **pas de picker**.
4. **Collisions** : fichier déjà présent dans le sous-dossier → **écrasement
   systématique** avec rapport des fichiers modifiés (les PNG sont des artefacts
   de conversion ; le réimport est ainsi idempotent). Source au même `id` déjà
   présente en base → **réutilisation** avec vérification de cohérence
   (`name`/`type`/`pageCount`), signalée au bilan.
5. **Tout-ou-rien par collection, côté base** : avant toute écriture, validation
   de la présence de chaque entrée de `files[]` dans le ZIP et **assainissement
   des chemins** (chemin écrit = parent + `folderName` et nom de fichier
   sanitizés ; rejet de `/`, `\`, `..`, chemin absolu ; jamais de chaîne brute
   de l'archive dans un chemin — risque zip-slip). Échec d'écriture en cours de
   route → transaction IndexedDB annulée, **aucune ligne écrite pour cette
   collection** ; les fichiers déjà posés sur le disque sont laissés en place
   (jamais de suppression de données de l'utilisateur) et le rapport dit « rien
   n'a été importé pour cette collection ; des fichiers peuvent avoir été écrits
   dans `<dossier>` ». Picker refusé ou annulé → même échec propre, sans semi-état.
6. **Fin du faux succès** : le bilan d'import distingue explicitement succès
   complet, **partiel déclaré** (fichiers décochés à l'export — avertissement
   listant canevas et pages absents) et échec (par collection et par source), et
   le statut final est cohérent avec le bilan. Les branches `ConstraintError`
   mortes caractérisées par les lots 1–2 sont réévaluées au passage.

## 6. UI

- Export : second dialogue (chaînage via `useDialog`, pas de mécanisme
  multi-étapes dans le dépôt) ; touche d'échappement = repli « sans fichiers
  locaux » (§4.2).
- Import : réutilise `LoggerPanel`/`ProgressPanel` ; le picker natif s'insère
  dans le flux `importCollections`, par collection (§5.3).

## 7. Tests et validation

- **Inverser** `localSourcesExportImport.test.tsx` vers le round-trip réel
  (octets comparés à l'origine, ids de canvas intacts, canevas réouvrables).
- **Intégration** (vrais repositories, `fake-indexeddb`, File System Access API
  stubbée au bord comme dans `usePdfConverter.test.tsx`) : round-trip complet ;
  partiel déclaré ; `files[]` en défaut (entrée absente du ZIP) ; zip-slip
  (chemins malveillants rejetés) ; collisions fichiers (écrasement + rapport) ;
  collisions d'ids source (réutilisation, pas de re-écriture — règle dérivée
  §5.3 « pas de picker ») ; permission refusée à l'export (repli) et à l'import
  (échec propre) ; picker annulé ; plafond de taille ; collections mixtes
  (locale + distante + legacy).
- **E2E** : un scénario Playwright « export d'une collection locale → import
  dans un profil vierge → ouverture vignettes et canevas ». Les pickers natifs
  ne sont pas interceptables par Playwright : un `addInitScript` substitue
  `showDirectoryPicker`/`showOpenFilePicker` par des handles **OPFS**
  (`navigator.storage.getDirectory()`, vraies instances de
  `FileSystemDirectoryHandle`). Lever l'exclusion « fichiers locaux/PDF » de
  `developpement.md` pour ce périmètre ; règle des dix exécutions consécutives.
- Gardes existants : cycles distants et legacy verrouillés par les lots 1–3
  doivent rester verts ; `npx vitest run`, `npx tsc -b` et vérifications de
  `developpement.md`.

## 8. Extensions documentées, hors v1

- **Reliaison** des exports legacy sans octets à un dossier d'origine choisi
  (vérification par manifeste) — naturel en v2.
- **Pont GitHub** pour les collections restaurées (publication du dossier
  reconstruit ; la présence du `<baseName>_manifest.json` restauré §3 le permet
  déjà).
- **ZIP streamé** si le plafond §4.4 devient trop ténu.
- Éventuel mode « octets en IndexedDB » (hybride) pour corpus lourds.

## 9. Points d'arrachement de l'implémentation

- `src/hooks/data/collections/useCollectionIO.tsx` — lecture des fichiers
  référencés via la poignée, entrées binaires du ZIP, `formatVersion`, `files[]`,
  plafond.
- `src/data/models/source/source.ts` / `collection/collection.ts` — séparation
  schéma persisté / schéma de transfert, `formatVersion`.
- `src/hooks/data/collections/useCollectionImporter.tsx` — distinguo
  binaire/JSON, résolution `files[]` ↔ entrées, picker par collection, tout-ou-rien
  et bilan honnête.
- `src/data/repositories/indexeddb/sources.ts` (+ `types.ts`) — import d'une
  source locale avec nouvelle poignée, réutilisation sur collision d'id.
- `src/components/common/forms/ExportCollectionForm.tsx` + nouveau composant
  sélecteur chaîné ; `ImportCollectionForm.tsx` si un dialogue d'explication de
  la destination est nécessaire.
- **Aucun changement** attendu dans `data/utils/canvas.ts`, `useTileSource`,
  `useThumbnail`, `state/sagas/plugins/workers/` (la poignée restaurée est
  réelle).
