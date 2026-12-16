import { Manifest } from '@iiif/presentation-3';
import { UnsafeArchivePathError } from './errors';

/*
  Utilitaires du format d'archive de collections v1 (issue #4,
  docs/plan-issue-4.md §3 et §5) : partagés entre l'export
  (`useCollectionIO.exportCollections`) et l'import (`useCollectionImporter`).
  La disposition contractuelle des octets embarqués est
  `sources/<idSource>/<folderName>/<fichier>` ; l'inventaire de chaque source
  locale est son `files[]` (noms relatifs à `<folderName>/`).
*/

/** Chemin ZIP d'entrée binaire d'un fichier embarqué pour une source donnée. */
export const zipEntryKey = (sourceId: string, folderName: string, path: string): string =>
  `sources/${sourceId}/${folderName}/${path}`;

/**
 * Sélection de fichiers locaux à embarquer (issue #4, plan §4.1–4.3, contrat
 * figé au lot 3 et consommé au lot 4) : par id de source locale, les chemins
 * retenus RELATIFS à `<folderName>/`, dans l'ordre de l'inventaire référencé.
 * Interprétée par `useCollectionIO.exportCollections` (option
 * `localFilesSelection`) : source absente de l'objet = tout ce qu'elle référence
 * (le lot 1) ; tableau vide = tout décoché, « partiel déclaré » (§4.3).
 */
export type LocalFilesSelection = Record<string, string[]>;

/**
 * Fichiers référencés par le manifeste d'une source locale (plan §3) : ids de
 * canevas et de vignettes sous la forme `<folderName>/<fichier>` (cf.
 * `usePdfConverter` → `generateManifest`), plus le fichier disque du manifeste
 * `manifestName`. Retourne les noms RELATIFS au dossier, dans l'ordre de
 * parcours du manifeste, dédupliqués ; le nom du manifeste ferme la liste.
 */
export const collectReferencedLocalFiles = (
  manifest: Manifest,
  folderName: string,
  manifestName: string,
): string[] => {
  const prefix = `${folderName}/`;
  const names = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) {
        visit(child);
      }
      return;
    }
    if (node === null || typeof node !== 'object') {
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'id' && typeof value === 'string' && value.startsWith(prefix)) {
        const relative = value.slice(prefix.length);
        if (relative.length > 0) {
          names.add(relative);
        }
      } else {
        visit(value);
      }
    }
  };
  visit(manifest);
  names.add(manifestName);
  return [...names];
};

/**
 * Assainissement d'un segment de chemin d'archive (plan §5.5, anti zip-slip) :
 * un `folderName` ou un nom de fichier de `files[]` ne doit JAMAIS être posé
 * brut sur le disque. Sont rejetés : non-chaîne, chaîne vide, séparateurs
 * (`/`, `\`), traversements (`.`/`..`), chemins absolus ( POSIX `/...` ou
 * `C:\...`) et octet nul. Le chemin écrit est ensuite reconstruit uniquement
 * depuis des segments validés — jamais depuis la chaîne brute de l'archive.
 */
export const sanitizeArchiveSegment = (raw: unknown): string => {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new UnsafeArchivePathError({ path: String(raw) });
  }
  if (raw.startsWith('/') || /^[a-zA-Z]:[/\\]/.test(raw)) {
    throw new UnsafeArchivePathError({ path: raw });
  }
  if (raw.includes('/') || raw.includes('\\') || raw.includes('\0')) {
    throw new UnsafeArchivePathError({ path: raw });
  }
  if (raw === '.' || raw === '..') {
    throw new UnsafeArchivePathError({ path: raw });
  }
  return raw;
};
