# Roadmap des issues de corpusense-dev

_Inventaire du 15 décembre 2026 : [mezanno/corpusense-dev](https://github.com/mezanno/corpusense-dev), code au commit `4eb68cce`. Les pull requests sont exclues. Une session d'analyse est dédiée à chaque issue ; l'inventaire et les conclusions sont à réactualiser si le code ou l'état GitHub change._

**Bilan** : 23 issues ouvertes et 17 fermées depuis la clôture de #4 le 2026-12-18 (24/16 à l'inventaire du 15 décembre). Chaque lien ci-dessous mène à une fiche propre. Les constats sont principalement issus d'une lecture statique ; les validations non réalisées sont indiquées dans chaque fiche. Les fiches ne valent pas une réouverture GitHub.

## Ordre d'exécution proposé

Cet ordre est une proposition fondée sur le risque pour les données, puis sur les dépendances entre parcours ; il n'est pas une priorité fixée sur GitHub. Les estimations et critères propres à chaque issue figurent dans sa fiche.

1. **Préserver et récupérer les données** : cadrer les règles d'intégrité et de suppression (#15, #6), puis traiter l'export/import portable des sources locales (#4, close et validée le 2026-12-18), les risques d'export tabulaire (#35) et les conflits avec les traitements (#7, #8). Ne pas lancer de réparation destructive sans sauvegarde et décision explicite.
2. **Fiabiliser l'accès aux sources** : diagnostiquer l'import PDF et les capacités des plugins (#32), les URL IIIF locales (#43) et le fournisseur protégé (#41). Reproduire les problèmes et distinguer les contraintes du navigateur ou du fournisseur des défauts de l'application avant de choisir une solution.
3. **Faciliter la constitution des corpus** : consolider l'information d'appartenance et de plages (#24, #25), puis cadrer les imports de listes et de périodiques (#14, #28). Mutualiser l'orchestration et les règles de doublons seulement après validation des deux périmètres et du contrat externe BnF.
4. **Clarifier les parcours et améliorer les traitements** : configuration et traduction (#38, #39), accueil et terminologie (#26, #21), progression (#31), interactions et modèles (#9, #13, #16, #17, #18). Les demandes réduites à un titre nécessitent un arbitrage préalable, pas une implémentation supposée.
5. **Architecture des plugins** : cadrer #10 et avancer par tranches compatibles avec les travaux fonctionnels, en lien avec R4 de la [roadmap générale](./roadmap.md), sans bloquer tous les autres chantiers sur une réorganisation globale.

Les issues fermées ci-dessous restent hors de cet ordre ; leurs fiches mentionnent, si nécessaire, les validations qui manquent.

### Constats transversaux

- **#15** : la suppression explicite d'une source utilisée peut laisser des références non résolues ; le nettoyage des sources inutilisées préserve déjà les sources référencées dans son parcours nominal. La règle métier reste à décider.
- **#25 et #39** : des éléments demandés existent déjà au HEAD (dates de collection, traductions d'accueil et prompt par défaut) ; les fiches isolent les parties restantes et les limites des tests.
- **#23 fermée** : l'analyse statique indique que le placement demandé de l'export dans le gestionnaire n'est pas satisfait. Confirmer le besoin et vérifier le parcours avant toute décision de réouverture ; ne pas confondre avec l'export de l'inspecteur livré pour #34.
- **#30 fermée** : un contrôle HTTP ponctuel du 15 décembre 2026 retourne 404 pour le lien direct annoncé à la clôture, alors que la racine répond 200. Reproduire sur le navigateur et l'hébergement effectif avant de choisir un correctif ; la navigation interne ne prouve pas l'accès direct.
- **#11 fermée** : le découpage par page et le report optionnel de valeurs structurées existent, mais le code examiné ne transmet pas la fin du texte de la page précédente. Confirmer si l'alternative livrée répond au besoin.
- **#41 et #28** : l'accès externe dépend des fournisseurs. Le contrôle ponctuel de #41 ne reproduit pas l'échec, tandis que la documentation BnF de #28 était inaccessible depuis l'environnement d'analyse ; aucune solution ni contrat externe ne doit être présumé.
- **#4 fermée** : reproduite à l'exécution, implémentée (exécution par lots 0–8 commités du 2026-12-15 au 2026-12-17 ; leurs plans ont été consolidés puis supprimés — l'historique Git les conserve), puis **validée manuellement et close le 2026-12-18**. Le contrat résolu (ZIP v1 avec octets référencés, restauration sur disque par collection, tout-ou-rien, bilan honnête) est documenté dans [architecture.md §7 — « Format d'archive des collections (v1) »](./architecture.md#format-darchive-des-collections-v1) et [D-016](./DECISIONS.md#d-016--portabilité-des-collections-locales--embarquement-des-octets-et-restauration-sur-disque) ; l'aller-retour est prouvé en navigateur par `e2e/local-export-import.spec.ts` et le verrouillage des critères est consigné dans [issues/4.md](./issues/4.md#verrouillage-des-critères-par-les-tests-clôture-des-lots-2026-12-17).

## Issues ouvertes

### Intégrité et sécurité des données

| Issue                 | Sujet                                       |
| --------------------- | ------------------------------------------- |
| [#6](./issues/6.md)   | Validation d'IndexedDB et récupération      |
| [#7](./issues/7.md)   | Politique d'écriture des annotations        |
| [#8](./issues/8.md)   | Actions possibles pendant un traitement     |
| [#15](./issues/15.md) | Suppression de sources utilisées            |
| [#35](./issues/35.md) | Avertissement de perte de données CSV/Excel |

### Acquisition et consultation des sources

| Issue                 | Sujet                                          |
| --------------------- | ---------------------------------------------- |
| [#14](./issues/14.md) | Importer une liste d'ARK ou d'URL de manifests |
| [#28](./issues/28.md) | Import en masse de périodiques Gallica         |
| [#32](./issues/32.md) | PDF local vierge et améliorations du parcours  |
| [#41](./issues/41.md) | Accès aux sources protégées contre les robots  |
| [#43](./issues/43.md) | Réécriture HTTP vers HTTPS des sources locales |

### Interface, traitements et architecture

| Issue                 | Sujet                                                 |
| --------------------- | ----------------------------------------------------- |
| [#9](./issues/9.md)   | Exemples pour l'extraction de données                 |
| [#10](./issues/10.md) | Structure des plugins                                 |
| [#13](./issues/13.md) | Annotations polygonales                               |
| [#16](./issues/16.md) | Ouvrir le formulaire d'annotation depuis le texte     |
| [#17](./issues/17.md) | Gestion des tags                                      |
| [#18](./issues/18.md) | Entités nommées dans le visualiseur JSON              |
| [#21](./issues/21.md) | Clarifier le nom du gestionnaire de modèles           |
| [#24](./issues/24.md) | Afficher les pages déjà incluses dans des collections |
| [#25](./issues/25.md) | Informations de sources et dates dans les collections |
| [#26](./issues/26.md) | Actions rapides sur la page d'accueil                 |
| [#31](./issues/31.md) | Progression du calcul des modificateurs OCR           |
| [#38](./issues/38.md) | Explication des paramètres de configuration           |
| [#39](./issues/39.md) | Éléments de localisation manquants                    |

## Issues fermées : bilan de clôture

Les fiches distinguent l'état GitHub des éléments effectivement prouvés ; une validation à compléter n'implique pas automatiquement une réouverture.

| Issue                 | Sujet                                                |
| --------------------- | ---------------------------------------------------- |
| [#2](./issues/2.md)   | Navigation précédente/suivante dans une collection   |
| [#4](./issues/4.md)   | Import de collections issues de fichiers locaux      |
| [#5](./issues/5.md)   | Libération des URL d'objets                          |
| [#11](./issues/11.md) | Découpage du texte pour l'extraction                 |
| [#12](./issues/12.md) | Déformation de la miniature du manifest              |
| [#19](./issues/19.md) | Export répété des résultats                          |
| [#20](./issues/20.md) | Sélection de la langue                               |
| [#22](./issues/22.md) | Navigation précédente/suivante des sources IIIF      |
| [#23](./issues/23.md) | Placement du bouton d'export des collections         |
| [#27](./issues/27.md) | Création de collection avec Entrée                   |
| [#29](./issues/29.md) | Traduction de la page d'accueil                      |
| [#30](./issues/30.md) | Liens directs vers une source                        |
| [#33](./issues/33.md) | Export des résultats depuis la liste des collections |
| [#34](./issues/34.md) | Export complet depuis la vue détaillée               |
| [#37](./issues/37.md) | Export et import de sources                          |
| [#40](./issues/40.md) | Liens d'exemples sur la page d'accueil               |
| [#42](./issues/42.md) | Démarrage en HTTP non sécurisé                       |
