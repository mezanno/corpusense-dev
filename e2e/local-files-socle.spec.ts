import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { E2E_ORIGIN } from './helpers/config';
import { readStoredLocalSources } from './helpers/indexeddb';
import { convertFixturePdf } from './helpers/journeys';
import {
  E2E_OUTPUT_FOLDER,
  E2E_PDF_NAME,
  E2E_PDF_PAGE_COUNT,
  installLocalFilePickers,
  listOpfsDirectory,
  pdfManifestFileName,
  pdfPageFileName,
  pdfThumbnailFileName,
  readOpfsFileDigest,
  readOpfsFileText,
} from './helpers/local-files';
import { installE2ENetwork } from './helpers/network';

// Socle E2E de l'issue #4 (lot 5) — substitution OPFS des pickers natifs.
//
// Les pickers File System Access ne sont pas interceptables par Playwright ;
// `installLocalFilePickers` (voir `e2e/helpers/local-files.ts`) les remplace, via
// `addInitScript`, par des résolutions sur `navigator.storage.getDirectory()` :
// de vrais handles OPFS. Cette spec est l'ÉPREUVE de transparence : le parcours
// de conversion PDF de l'application, lancé sans qu'aucune fenêtre native
// n'existe, doit écrire et persister des fichiers réels dans l'OPFS.
//
// Comme `export.spec.ts`, la série partage UN SEUL contexte (créé dans
// `beforeAll`) : IndexedDB survit d'un test à l'autre dans le contexte, et le
// second test relit ce que le premier a fait écrire par l'app.
//
// Ce lot ne touche PAS au scénario aller-retour (export → import → réouverture) :
// c'est l'objet du lot 6, construit sur ce socle.

/** Les quatre fichiers que la conversion écrit dans le dossier de sortie. */
const CONVERTED_FILE_NAMES = [
  ...Array.from({ length: E2E_PDF_PAGE_COUNT }, (_, i) => pdfPageFileName(i + 1)),
  pdfThumbnailFileName(),
  pdfManifestFileName(),
].sort();

test.describe.serial('socle OPFS : pickers substitués et conversion PDF', () => {
  test.describe.configure({ timeout: 60_000 });

  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({
      baseURL: E2E_ORIGIN,
      locale: 'fr',
      viewport: { width: 1280, height: 720 },
    });
    await installLocalFilePickers(context);
    page = await context.newPage();
    await installE2ENetwork(page);
  });

  test.afterAll(async () => {
    await context.close();
  });

  test('la conversion itinère par les pickers substituts et écrit dans l’OPFS', async () => {
    await convertFixturePdf(page);

    // Post-condition UI déjà posée par le parcours : la carte `e2e-sample.pdf`
    // est en bibliothèque. Preuve disque : le dossier de sortie est EXACTEMENT
    // les pages + la vignette + le manifeste (rien de plus, le picker n'a pas
    // pu envoyer l'app écrire ailleurs).
    const entries = await listOpfsDirectory(page, [E2E_OUTPUT_FOLDER]);
    expect(entries?.sort()).toEqual(CONVERTED_FILE_NAMES);

    // Chaque page convertie a un contenu non vide, et les deux pages diffèrent :
    // la conversion a bien rendu chaque page du PDF, pas seulement la première.
    const digests = await Promise.all(
      Array.from({ length: E2E_PDF_PAGE_COUNT }, (_, i) =>
        readOpfsFileDigest(page, [E2E_OUTPUT_FOLDER, pdfPageFileName(i + 1)]),
      ),
    );
    for (const digest of digests) {
      expect(digest?.size).toBeGreaterThan(0);
    }
    expect(digests[0]?.sha256).not.toBe(digests[1]?.sha256);

    // Le manifeste disque est conforme au contrat §3 : id = `manifestName`,
    // une entrée par page, ressources d'image sous `<folderName>/<fichier>`.
    const manifestText = await readOpfsFileText(page, [E2E_OUTPUT_FOLDER, pdfManifestFileName()]);
    expect(manifestText).toBeDefined();
    const manifest = JSON.parse(manifestText!) as {
      id: string;
      items?: { items?: { items?: { body?: { id?: string } }[] }[] }[];
    };
    expect(manifest.id).toBe(pdfManifestFileName());
    expect(manifest.items).toHaveLength(E2E_PDF_PAGE_COUNT);
    manifest.items!.forEach((canvas, index) => {
      expect(canvas.items?.[0]?.items?.[0]?.body?.id).toBe(
        `${E2E_OUTPUT_FOLDER}/${pdfPageFileName(index + 1)}`,
      );
    });
  });

  test('la poignée persistée est un vrai handle, lisible avant et après rechargement', async () => {
    const expected = {
      name: E2E_PDF_NAME,
      pageCount: E2E_PDF_PAGE_COUNT,
      folderName: E2E_OUTPUT_FOLDER,
      manifestName: pdfManifestFileName(),
      hasRealHandle: true,
      handleName: E2E_OUTPUT_FOLDER,
      permission: 'granted',
    };

    // Même realm : relecture brute d'IndexedDB (D-004), avec la poignée CLONÉE
    // par la base — pas l'objet en mémoire de la conversion.
    const beforeReload = await readStoredLocalSources(page);
    expect(beforeReload).toHaveLength(1);
    expect(beforeReload[0]).toMatchObject(expected);
    for (const name of CONVERTED_FILE_NAMES) {
      expect(beforeReload[0]?.handleFiles?.[name]).toBeGreaterThan(0);
    }

    // Realm neuf : le handle survit au cycle IndexedDB ↔ rechargement et relit
    // les fichiers — c'est exactement ce sur quoi l'export du lot 1 s'appuie.
    await page.reload();
    await expect
      .poll(async () => (await readStoredLocalSources(page))[0]?.handleName, {
        message: 'la source locale doit être relisible après rechargement',
        timeout: 10_000,
      })
      .toBe(E2E_OUTPUT_FOLDER);
    const afterReload = await readStoredLocalSources(page);
    expect(afterReload[0]).toMatchObject(expected);
    for (const name of CONVERTED_FILE_NAMES) {
      expect(afterReload[0]?.handleFiles?.[name]).toBeGreaterThan(0);
    }
  });
});
