# Plan — retrait de dexie-observable

> **Plan exécuté, conservé comme historique.** Les lots 0 à 3 ont été réalisés
> pour le schéma v35 ; les instructions et constats ci-dessous décrivent le
> chantier au moment de sa préparation, pas un travail restant à lancer. La
> spécification actuelle est dans [architecture.md](./architecture.md),
> [D-015](./DECISIONS.md#d-015--récupération-des-anciens-backups-indexeddb--rejeu-de-la-chaîne-de-migrations)
> et le [runbook](./runbook-recuperation-backup.md). Les preuves et limites sont
> dans le [guide développeur](./developpement.md) ; la provenance des données de
> test est documentée avec les [fixtures](../src/data/repositories/indexeddb/__tests__/fixtures/observable/README.md).
> Une validation manuelle sur les builds déployés et leurs caches/service workers
> reste à effectuer.

## Objectif et périmètre

Retirer l'import à effet de bord `dexie-observable` de `src/data/repositories/indexeddb/db.ts` et la dépendance correspondante, sans perdre de données applicatives ni casser la réactivité et la restauration des sauvegardes prises en charge. Ce chantier répond au point Q8 de la [roadmap](./roadmap.md).

L'addon installe globalement des hooks Dexie, des stores internes et un polling ; aucun consommateur de `db.on('changes')` ou de `dexie-syncable` n'a été identifié dans l'application. `liveQuery` et `useLiveQuery` sont des fonctionnalités distinctes de Dexie et de `dexie-react-hooks`. Leur fonctionnement entre onglets dépend cependant du mécanisme de notification de Dexie et du navigateur : il doit être démontré dans le périmètre réellement supporté, pas déduit du seul retrait de l'addon. Les écritures IndexedDB natives ou par une autre bibliothèque ne sont pas couvertes par cette garantie sans preuve spécifique.

**Hors périmètre :** retirer `dexie-react-hooks`, changer les données métier, supprimer `typesList`, ajouter une synchronisation distante, étendre les versions de sauvegarde antérieures à v30 ou corriger systématiquement les tests saga. Le rejet des versions non prises en charge et le safety-export préalable de [D-015](./DECISIONS.md#d-015--récupération-des-anciens-backups-indexeddb--rejeu-de-la-chaîne-de-migrations) restent des contrats à préserver.

## Risques et règles de réalisation

- Les quatre stores `_changes`, `_syncNodes`, `_intercomm` et `_uncommittedChanges` peuvent exister dans les bases et les sauvegardes historiques. Leur journal ne porte pas de données métier à restaurer. **Seuls les stores connus du schéma applicatif doivent être conservés** : tout store inattendu absent de ce schéma peut être supprimé pendant l'upgrade, avec ses données. Ne jamais supprimer la base utilisateur pour effectuer la migration normale.
- La v34 est aujourd'hui acceptée parce qu'elle est courante. Une v35 doit la conserver explicitement parmi les versions importées en place. Ne pas modifier les upgrades v30 à v34 ni réécrire leurs transformations.
- `importReplay` écarte déjà ces stores. Après retrait de l'addon, cette exclusion reste utile pour les fichiers historiques ; `importDB` reconstruit son schéma depuis le fichier, donc ne pas supposer que `skipTables` supprime à lui seul les stores créés. L'import en place doit lui aussi les ignorer **avant** l'accès à une table absente.
- Un changement de version IndexedDB peut être bloqué par un ancien onglet. Une ancienne application ne doit pas être présentée comme compatible avec une base déjà montée en v35 : caractériser le comportement, prévenir l'utilisateur et documenter le rechargement de tous les onglets ainsi que la limite de retour à l'ancienne version.
- Les tests de migration et de sauvegarde doivent utiliser des données réellement produites avec l'ancien addon, sans le charger globalement dans le processus qui teste le nouveau code. Une fixture authentique capturée avant retrait ou un processus séparé convient ; documenter sa provenance, son contenu et sa reproductibilité. Ne pas exposer de données personnelles.
- Les lots 1 et 2 constituent une seule livraison : ne pas déployer le retrait ou la montée de version sans la compatibilité des sauvegardes. Leurs changements peuvent être préparés séparément mais doivent être validés ensemble avant fusion ou mise en production.
- Chaque lot indique ses preuves et ses limites ; ne pas déclarer une étape validée sur la seule base de l'inspection statique. En cas de divergence avec ces hypothèses, arrêter et documenter le blocage avant d'élargir le périmètre.

## Lot 0 — Caractérisation et fixtures historiques

1. Reconfirmer l'absence de consommateurs des API de l'addon et des écritures de la base par IndexedDB natif ou par d'autres bibliothèques. Inventorier les usages `liveQuery`, les chemins de backup et les tests dépendants des stores internes.
2. Avant suppression, constituer des fixtures synthétiques authentiques v30, v31, v32, v33 et v34 avec l'addon actif : données applicatives représentatives, journal `_changes` non vide, et, pour les chemins concernés, lignes binaires et valeurs historiques nécessaires aux migrations. Prévoir aussi un fichier sans stores internes. Utiliser des données déterministes et documenter leur fabrication.
3. Caractériser le démarrage et le rejeu existants, le safety-export, le rejet avant écriture et la réactivité intra-onglet. Distinguer les tests de comportement à conserver des assertions spécifiques à l'addon qui devront évoluer.

**Sortie :** fixtures réutilisables après retrait et périmètre de compatibilité établi ; aucun changement de production.

## Lot 1 — Retrait et migration de la base

1. Retirer l'import et la dépendance de `package.json` et du lockfile. Vérifier qu'aucune autre dépendance ni fixture chargée en production ne réactive l'addon.
2. Ajouter la version de schéma suivante, normalement v35, pour retirer les quatre stores internes tout en conservant les stores applicatifs connus. Vérifier le comportement réel de Dexie à l'ouverture d'une base v34 et au rejeu depuis v30/v31 : selon la construction des schémas historiques et la comparaison de schéma, les stores peuvent disparaître pendant une étape antérieure de l'upgrade. Ne pas supposer qu'une déclaration `null` isolée suffit sans test ; caractériser aussi la suppression admise des stores inattendus.
3. Tester une base v34 préexistante avec stores et lignes internes non vides : ouverture, montée de version, disparition des stores internes, conservation exacte des données et des clés applicatives, horodatages et payloads binaires compris. Couvrir aussi une base nouvelle et une base historique sans ces stores. Vérifier la réouverture et l'absence de journalisation après mutation.
4. Tester la coordination des connexions et le cas d'une upgrade bloquée par un ancien onglet ; vérifier le comportement d'un ancien client après upgrade. Définir un message ou une procédure de rechargement adaptée à ce que l'application permet effectivement, sans promettre de rollback automatique.

**Sortie :** conservation des stores applicatifs connus et de leurs données vérifiée, base neuve sans stores de l'addon, dépendance retirée. Les éventuels changements d'interface nécessaires pour signaler le blocage restent limités à ce scénario.

## Lot 2 — Compatibilité des sauvegardes

1. Dans `src/data/repositories/indexeddb/database.ts`, conserver v30/v31 en rejeu et v32/v33/v34 ainsi que la version courante en import in-place ; maintenir le rejet des autres versions avant écriture. Si la version courante a changé entre-temps, adapter explicitement la matrice plutôt que supposer v35.
2. Conserver une liste des noms internes **historiques** et les ignorer avec `skipTables` sur les deux chemins, y compris les fichiers où ils sont absents. Préserver la normalisation des dates, les clés historiques, la transaction et le safety-export. Vérifier l'effet réel de `skipTables` sur la création des stores lors du rejeu et leur suppression à la réouverture.
3. Tester de bout en bout avec les fixtures authentiques : rejeu v30/v31 et vraie chaîne d'upgrades ; import in-place v32/v33/v34 et courant ; données, clés, dates, binaires et absence des stores internes après réouverture. Couvrir fichier sans stores internes, rejet d'une version non prise en charge sans écriture, échec d'import et atomicité du chemin in-place. Conserver les tests de migration bloquante et les limites de récupération manuelle de D-015.
4. Tester l'export après retrait et son import ultérieur : pas de stores internes dans le nouveau fichier, données applicatives intactes. Contrôler que les tests n'installent pas accidentellement l'addon globalement et ne fabriquent pas des backups prétendument historiques avec le nouveau schéma.

**Sortie :** toutes les versions annoncées sont restaurables selon leur chemin ; les anciens stores sont ignorés sans erreur, les garanties de sauvegarde restent intactes.

## Lot 3 — Réactivité, validation et documentation

1. Avec les hooks/repositories réels, tester insertion, modification et suppression → mise à jour `liveQuery` / `useLiveQuery` dans un onglet, et le nettoyage des abonnements.
2. Ajouter un test Playwright Chromium utilisant deux pages de la **même origine et du même contexte navigateur** : une écriture via l'application dans l'onglet A actualise une vue réactive de l'onglet B, puis vérifier aussi le sens inverse et la suppression. Utiliser des attentes sur des états observables, pas des délais fixes. Vérifier le scénario d'upgrade bloquée / rechargement entre onglets si automatisable. Ne pas extrapoler à d'autres navigateurs ou aux écritures natives ; documenter les limites et toute validation manuelle nécessaire.
3. Lancer les tests ciblés IndexedDB, migrations, backup, hooks et Playwright, puis `npx tsc -b`, `npm run lint:ratchet`, la suite Vitest, le contrôle Markdown et `git diff --check`. Relever séparément les échecs préexistants, notamment la course saga documentée en Q8 ; ne pas annoncer qu'elle a disparu sans mesure.
4. Actualiser `docs/architecture.md`, `docs/developpement.md`, `docs/runbook-recuperation-backup.md`, `docs/roadmap.md` et D-015 : distinguer comportement courant et historique, conserver l'explication de l'exclusion des anciens stores, préciser les versions récupérables, la procédure multi-onglet et les limites de retour arrière. Mettre à jour les commentaires et tests devenus caducs sans effacer les preuves historiques utiles.

**Critère de clôture :** retrait effectif, migration et sauvegardes vérifiées sur données historiques, réactivité validée dans le navigateur cible, commandes de validation et éventuelles limites consignées dans la documentation.
