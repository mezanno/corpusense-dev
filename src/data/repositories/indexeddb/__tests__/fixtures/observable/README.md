# Fixtures de sauvegardes Dexie historiques

Ces six exports sont synthétiques et ne contiennent aucune donnée utilisateur. Ils ont été produits avant retrait de `dexie-observable` avec `scripts/generate-observable-backups.mjs`, dans un processus Node 22.13.1 séparé utilisant `fake-indexeddb` 6.2.5, Dexie 4.4.4, `dexie-observable` 4.0.1-beta.13 et `dexie-export-import` 4.4.0 (lockfile du commit `df54e691`). L'addon a créé ses stores et journalisé les écritures ; `exportDB` a produit les fichiers. Le générateur refuse un journal vide.

Le schéma v30/v31 a été recopié de `db.ts` ; v32 redéclare `workers` sans changement de schéma, v33/v34 ne changent pas les stores applicatifs. Le générateur ouvre directement chaque version et peuple un état source synthétique : ce ne sont ni des exports d'anciens builds ni le résultat de leurs migrations.

| Fixture              | État représenté                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| v30                  | Positions non triées, statuts worker/tâche `error`, résultat à clé numérique, date native et lignes sans dates              |
| v31                  | Positions triées et supprimées ; autres valeurs historiques comme v30                                                       |
| v32                  | Statuts convertis ; résultat numérique, date native et dates manquantes                                                     |
| v33, v34             | Statuts convertis, résultat à clé texte et dates ISO                                                                        |
| v34-without-internal | Export v34 filtré par `skipTables`, sans les quatre stores internes ; ce n'est pas une base historiquement créée sans addon |

Les exports complets incluent les quatre stores internes et un journal non vide. Les données applicatives comportent notamment une clé composée et deux Blob ; aucun vrai `FileSystemHandle` n'est représenté. Les dates, clés et octets applicatifs sont fixes, mais les métadonnées internes comme `_syncNodes.lastHeartBeat` dépendent de l'horloge : la régénération ne garantit pas une égalité octet à octet.

Pour reproduire, utiliser le générateur et les dépendances ci-dessus dans un **répertoire isolé**, par exemple une copie de l'arbre à `df54e691` avec son lockfile, puis copier le générateur dans cette copie, installer les dépendances et lancer `node scripts/generate-observable-backups.mjs /chemin/de/sortie/vide`. Ne pas importer le générateur dans les tests ni régénérer les captures avec le nouveau schéma ou sans la dépendance historique. Sans chemin explicite, le script écrase les fixtures existantes.

Les tests lisent ces fichiers statiquement, sans charger l'addon. Pour les Blob sous jsdom, ils substituent localement le Blob natif de Node et un `FileReader` adapté, puis restaurent les globaux ; les résultats ne prouvent pas le comportement des `FileSystemHandle` ou du téléchargement dans un vrai navigateur.
