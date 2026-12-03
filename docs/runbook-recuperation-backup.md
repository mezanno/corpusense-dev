# Runbook — Récupération d'un backup IndexedDB

_Procédure d'urgence pour restaurer (ou réparer après échec) un backup Dexie de l'application CorpuSense, y compris un fichier produit par une ancienne version du schéma. Aucune connaissance du code n'est requise._

> Cette procédure décrit le schéma v35 et ne suppose pas que cette version ait
> déjà été déployée. Vérifier la version de l'application avant de l'appliquer.

## Ouverture bloquée après une mise à jour

Si l'application semble attendre indéfiniment à l'ouverture après une mise à jour,
une autre page peut maintenir la base ouverte. Fermer **tous les onglets et toutes
les fenêtres de CorpuSense sur la même origine**, puis ouvrir uniquement la nouvelle
version. Ne pas supprimer la base pour débloquer cette opération. Si cela ne suffit
pas, demander de l'aide avant toute manipulation des données. Aucun avertissement
spécifique n'est actuellement affiché dans l'interface.

Après une montée en v35, **ne pas rouvrir l'ancien build ni revenir à cette version
sur la même base** : un ancien client peut recréer les stores techniques supprimés.
Le retour arrière et la restauration automatique ne sont pas garantis. Garder les
sauvegardes existantes ; voir la matrice et les limites ci-dessous.

## 1. Ce qu'il faut savoir avant de toucher à quoi que ce soit

- La base de données de l'application s'appelle **`mezanno`** (IndexedDB du navigateur). Elle s'exporte et s'importe en JSON depuis l'onglet **Configuration**, carte **« Sauvegarde / Restauration »**, boutons _Exporter la base de données_ et _Importer la base de données (export de sécurité préalable)_.
- **Avant tout import susceptible d'écraser la base**, l'application télécharge automatiquement un **safety-export** : le fichier `corpusense-backup-<AAAA-MM-JJ>.json` contenant la base courante _avant_ l'opération. C'est le filet de sécurité de toute la procédure : **repérez ce fichier dans vos téléchargements et gardez-le sous la main avant d'aller plus loin.** (Exception : un fichier à version définitivement rejetée ne touche jamais la base et ne déclenche donc aucun safety-export.)
- Selon la version de schéma que porte le fichier importé, trois chemins :
  - **v32, v33, v34 ou version courante (v35)** → import **in-place** dans la base ouverte ;
  - **v30 ou v31** → **rejeu** : la base est effacée puis recréée à la version du fichier, et c'est le rechargement de la page qui exécute la chaîne de migrations jusqu'à v35 ;
  - **toute autre version (notamment pre-v30)** → **rejet** pur et simple, sans toucher à la base.

## 2. Déroulé normal, pas à pas

1. Configuration → carte « Sauvegarde / Restauration » → **Importer la base de données** → sélectionner le fichier `.json`.
2. Le **safety-export** de la base courante se télécharge automatiquement ; un toast l'annonce (« Sauvegarde de sécurité de la base actuelle téléchargée avant l'import »).
3. Des barres de progression défilent (export de sécurité, puis import).
4. Une fois l'import réussi, **la page se recharge toute seule** — c'est normal, et c'est même ce qui lance les migrations pour un backup v30/v31 (toast « Backup d'ancienne version (v30/v31) : la restauration se poursuivra après le rechargement de la page »).
5. **Pour un backup v30/v31 uniquement** : le premier démarrage est plus long (migrations du schéma et des données), puis l'application affiche l'écran **« migration sources en attente »** (bandeau « N élément(s) en attente de migration »). **Le terminer avant de reprendre tout travail** : tant qu'il est là, les anciennes données (manifestes et fichiers convertis) ne sont pas visibles dans les Sources.

## 3. Matrice des issues

| Issue                                                                                                       | État de la base après coup                                                                                                                                       | Récupération                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Version définitivement rejetée (pre-v30, ou hors liste)                                                     | _intacte_, aucune écriture ; **aucun safety-export téléchargé** (inutile, rien n'a été touché)                                                                   | rien à réparer ; le message d'erreur dans la console (F12) cite les versions récupérables (v30/v31 par rejeu ; v32+ in-place) — le toast, lui, reste générique |
| Échec du safety-export préalable                                                                            | _intacte_ ; l'import est annulé avant toute écriture                                                                                                             | réessayer l'import ; si l'export échoue en boucle, libérer de l'espace disque / redémarrer le navigateur                                                       |
| Échec sur le chemin in-place (v32/33/34/35)                                                                 | rollback de la transaction englobante → normalement _intacte_                                                                                                    | si l'app semble cohérente, rien à faire ; sinon réimporter le fichier `corpusense-backup-<date>.json` téléchargé à l'étape 2                                   |
| Échec pendant `importDB` sur le chemin rejeu (v30/v31), après le delete                                     | base existante **à la version source**, stores créés, contenu possiblement partiel (toast « Échec de l'import par rejeu… »)                                      | recharger la page, puis réimporter le safety-export depuis l'application rechargée ; si l'app ne se rouvre plus, passer à la procédure devtools (§4)           |
| Échec d'une migration au redémarrage après rejeu (ex. « Unknown persisted worker status during migration ») | **bloquée à v30/v31** : le rejet se reproduit à **chaque** ouverture, la transaction de montée est intégralement annulée, les données restent telles que parties | **procédure devtools (§4)** puis réimport du safety-export                                                                                                     |
| Succès                                                                                                      | base à la version courante, backup restauré                                                                                                                      | pour v30/v31, **finir l'écran « migration sources en attente »** avant de reprendre le travail                                                                 |

## 4. Procédure devtools (l'application ne se rouvre plus)

À utiliser quand chaque rechargement échoue sur la même erreur de migration (la base est coincée à v30/v31) :

1. **F12** → onglet _Application_ (Firefox : _Stockage_) → **IndexedDB** → base **`mezanno`** → clic droit → _Delete database_.
2. Recharger la page : l'application recrée une base vide à la version courante.
3. Configuration → Importer → sélectionner le fichier `corpusense-backup-<AAAA-MM-JJ>.json` du safety-export téléchargé avant l'opération. Il est à la version courante : l'import repart **sans rejeu** et la page se recharge.
4. La base est revenue à son état d'avant l'import raté. Le backup d'origine est toujours sur le disque : si l'échec se reproduit, arrêter et transmettre à un développeur le **message d'erreur exact de la console (F12)** et le fichier concerné.

**Attention** : l'étape 1 détruit les données locales. Ne la faire **que** avec le safety-export en main. Sans ce fichier (téléchargement refusé par le navigateur par exemple), il n'y a pas d'autre voie de récupération que de repartir d'une base vide.

## 5. Limites assumées

- Les backups **pre-v30 ne sont pas récupérables** : la chaîne de migrations v1→v29 a été aplatie, les blocs d'upgrade correspondants n'existent plus dans `db.ts`.
- **Aucun preflight** : le contenu du fichier n'est pas validé avant import (seule la version inscrite dans son en-tête est lue, pour router). Des données invalides ne se découvrent qu'à l'exécution des migrations — c'est le cas d'échec du §4.
- Les accès aux **dossiers locaux** (`FileSystemHandle`) restaurés depuis un backup doivent être **re-autorisés** dans le navigateur ; comportement préexistant, sans lien avec cette procédure.
- Les quatre stores techniques historiques de dexie-observable sont ignorés sur les deux chemins. En rejeu leurs schémas sont recréés vides avant d'être supprimés à l'upgrade ; leurs lignes ne sont pas des données métier.
- Un fichier in-place contenant un store inconnu non vide échoue avec rollback ; ne pas supposer que ce store est importé ou ignoré. Une montée de version peut supprimer tout store non déclaré et ses données, pas seulement les quatre stores techniques.
- Le rejeu suppose que l'application qui restaure est bien à la version courante du schéma (v35, voir `db.ts`) : il ne fonctionne pas depuis un vieux build de l'app.

---

_Références : mécanisme complet dans [architecture.md §7](./architecture.md#7-modèle-de-données) ; décisions dans [DECISIONS.md](./DECISIONS.md) (D-015 — le plan d'origine a été consolidé puis supprimé, l'historique Git le conserve)._
