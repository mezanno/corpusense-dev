import type { BrowserContext, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Socle E2E « fichiers locaux » (issue #4, lot 5) — substitution des pickers
// natifs par des handles OPFS (plan §7). Les pickers File System Access
// (`showDirectoryPicker`/`showOpenFilePicker`) ouvrent des fenêtres natives que
// Playwright ne peut pas intercepter (vérifié : demandes #8850/#11288/#18267
// sans suite). `installLocalFilePickers` installe donc, via `addInitScript`, des
// remplacements qui résolvent sur `navigator.storage.getDirectory()` : de VRAIS
// `FileSystemDirectoryHandle`/`FileSystemFileHandle` (contrat vérifié au spike :
// clonables dans IndexedDB, `queryPermission`/`requestPermission` toujours
// `granted`, persistants par profil — un contexte neuf = OPFS vide).
//
// Arbre de fixture (créé à la demande, idempotent, dans l'OPFS de l'origine) :
// - `e2e-sample.pdf` (racine) : la fixture PDF 2 pages (`e2e/fixtures/sample.pdf`,
//   régénération : `node scripts/generate-e2e-pdf.mjs`), servie par le
//   `showOpenFilePicker` substitué — c'est le fichier que convertit le parcours ;
// - `e2e-out/` : dossier retourné par `showDirectoryPicker` sans
//   `mode: 'readwrite'` — le dossier de SORTIE de la conversion
//   (`usePdfConverter.convert`, `{ startIn: fileHandle }`) et le dossier re-prenable
//   par `useConvertedFileIO.requestPermission` (`{ mode: 'read' }`) ;
// - `e2e-dest/` : dossier retourné quand `mode: 'readwrite'` est demandé — c'est
//   le PICKER DE DESTINATION de l'import (`useCollectionImporter`, §5.3) ; le tenir
//   distinct du dossier source rend l'aller-retour lisible dans l'OPFS.
//
// Le dispatch sur `options.mode` est le seul aiguillage : la conversion, la
// reprise de permission et l'import tapent chacun sur le bon sous-arbre sans que
// les specs aient à piloter le stub.

/** Nom du fichier PDF servi par le `showOpenFilePicker` substitué (à la racine OPFS). */
export const E2E_PDF_NAME = 'e2e-sample.pdf';

/** Base de nom des fichiers produits par la conversion (`fileName.replace('.pdf', '')`). */
export const E2E_PDF_BASE_NAME = 'e2e-sample';

/** Nom du dossier de sortie de conversion (= `folderName` persisté du content local). */
export const E2E_OUTPUT_FOLDER = 'e2e-out';

/** Nom du dossier-fenêtre retourné au picker de destination de l'import. */
export const E2E_DEST_FOLDER = 'e2e-dest';

/** Page `n` (1-based) produite par `usePdfConverter.convert` : `<base>_page_NNN.png`. */
export const pdfPageFileName = (n: number): string =>
  `${E2E_PDF_BASE_NAME}_page_${String(n).padStart(3, '0')}.png`;

/** Vignette écrite par la conversion (non référencée par le manifeste, §3). */
export const pdfThumbnailFileName = (): string => `${E2E_PDF_BASE_NAME}_thumbnail.png`;

/** Manifeste disque écrit par la conversion, référencé par `files[]`. */
export const pdfManifestFileName = (): string => `${E2E_PDF_BASE_NAME}_manifest.json`;

/** Nombre de pages de la fixture PDF (la conversion en produit une entrée par page). */
export const E2E_PDF_PAGE_COUNT = 2;

const PDF_FIXTURE_PATH = fileURLToPath(new URL('../fixtures/sample.pdf', import.meta.url));

/**
 * Installe la substitution des pickers sur un contexte : l'init script tourne
 * AVANT tout script de page sur chaque navigation, donc `window.showDirectoryPicker`
 * et `window.showOpenFilePicker` sont remplacés avant le montage de l'app.
 * À appeler sur chaque contexte (les profils n'ont pas d'OPFS en commun).
 */
export async function installLocalFilePickers(context: BrowserContext): Promise<void> {
  const pdfBase64 = readFileSync(PDF_FIXTURE_PATH).toString('base64');
  await context.addInitScript(opfsPickerInitScript, {
    pdfName: E2E_PDF_NAME,
    pdfBase64,
    outputFolder: E2E_OUTPUT_FOLDER,
    destFolder: E2E_DEST_FOLDER,
  });
}

/**
 * Le remplacement lui-même. Sérialisé en source par Playwright : fonction
 * autonome, aucun accès aux variables du module, données injectées par l'argument.
 */
function opfsPickerInitScript(fixture: {
  pdfName: string;
  pdfBase64: string;
  outputFolder: string;
  destFolder: string;
}): void {
  const pdfBytes = Uint8Array.from(atob(fixture.pdfBase64), (c) => c.charCodeAt(0));
  let seeding:
    | Promise<{
        file: FileSystemFileHandle;
        output: FileSystemDirectoryHandle;
        dest: FileSystemDirectoryHandle;
      }>
    | undefined;
  const seed = () => {
    seeding ??= (async () => {
      const root = await navigator.storage.getDirectory();
      // Le PDF est réécrit à chaque nouveau realm : idempotent et déterministe.
      const file = await root.getFileHandle(fixture.pdfName, { create: true });
      const writable = await file.createWritable();
      await writable.write(pdfBytes);
      await writable.close();
      const output = await root.getDirectoryHandle(fixture.outputFolder, { create: true });
      const dest = await root.getDirectoryHandle(fixture.destFolder, { create: true });
      return { file, output, dest };
    })();
    return seeding;
  };
  window.showOpenFilePicker = async () => [(await seed()).file];
  window.showDirectoryPicker = async (options?: { mode?: 'read' | 'readwrite' }) => {
    const handles = await seed();
    return options?.mode === 'readwrite' ? handles.dest : handles.output;
  };
}

/** Signature d'un contenu binaire : taille + SHA-256 hex, calculés dans la page. */
export interface OpfsFileDigest {
  size: number;
  sha256: string;
}

/**
 * Hash d'un fichier de l'OPFS de la page (`path` = segments depuis la racine),
 * ou `undefined` s'il n'existe pas. C'est la voie de comparaison d'octets des
 * scénarios aller-retour : le SHA-256 est calculé dans la page, jamais les
 * octets bruts ne passent sur le pont Playwright.
 */
export async function readOpfsFileDigest(
  page: Page,
  path: string[],
): Promise<OpfsFileDigest | undefined> {
  return page.evaluate(async (segments) => {
    try {
      let dir = await navigator.storage.getDirectory();
      for (const segment of segments.slice(0, -1)) {
        dir = await dir.getDirectoryHandle(segment);
      }
      const file = await (await dir.getFileHandle(segments[segments.length - 1])).getFile();
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      return {
        size: file.size,
        sha256: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join(''),
      };
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        return undefined;
      }
      throw error;
    }
  }, path);
}

/** Contenu texte (UTF-8) d'un fichier de l'OPFS, ou `undefined` s'il n'existe pas. */
export async function readOpfsFileText(page: Page, path: string[]): Promise<string | undefined> {
  return page.evaluate(async (segments) => {
    try {
      let dir = await navigator.storage.getDirectory();
      for (const segment of segments.slice(0, -1)) {
        dir = await dir.getDirectoryHandle(segment);
      }
      const file = await (await dir.getFileHandle(segments[segments.length - 1])).getFile();
      return await file.text();
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        return undefined;
      }
      throw error;
    }
  }, path);
}

/**
 * Noms des entrées d'un répertoire de l'OPFS (`path` = segments depuis la
 * racine, tableau vide = racine), les dossiers suffixés `/`. `undefined` si le
 * répertoire n'existe pas.
 */
export async function listOpfsDirectory(page: Page, path: string[]): Promise<string[] | undefined> {
  return page.evaluate(async (segments) => {
    try {
      let dir = await navigator.storage.getDirectory();
      for (const segment of segments) {
        dir = await dir.getDirectoryHandle(segment);
      }
      const names: string[] = [];
      for await (const [name, handle] of dir.entries()) {
        names.push(handle.kind === 'directory' ? `${name}/` : name);
      }
      return names;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        return undefined;
      }
      throw error;
    }
  }, path);
}
