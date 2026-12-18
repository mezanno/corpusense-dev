import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { E2E_ORIGIN } from './helpers/config';
import { readStoredAnnotations, readStoredLocalSources } from './helpers/indexeddb';
import {
  convertFixturePdf,
  createCollectionFromLocalSource,
  drawControlRectangle,
  importCollectionsZip,
  openCollectionInspector,
  openExportDialog,
  saveAnnotationValue,
} from './helpers/journeys';
import {
  E2E_DEST_FOLDER,
  E2E_OUTPUT_FOLDER,
  E2E_PDF_PAGE_COUNT,
  installLocalFilePickers,
  listOpfsDirectory,
  pdfManifestFileName,
  pdfPageFileName,
  readOpfsFileDigest,
  type OpfsFileDigest,
} from './helpers/local-files';
import { installE2ENetwork } from './helpers/network';
import { countDistinctColors, screenshotCenter } from './helpers/screenshots';
import {
  BTN_EXPORT,
  BTN_EXPORT_WITHOUT_LOCAL_FILES,
  ERROR_LOADING_CANVAS,
  INCLUDE_ANNOTATIONS,
  LOG_COLLECTION_IMPORTED,
  LOG_EXPORT_COMPLETED,
  logLocalFilesRestored,
  OSD_CONTAINER,
  TITLE_EXPORT_LOCAL_FILES,
} from './helpers/selectors';

// Scénario aller-retour de l'issue #4 (lot 6) — critère n°1 de la fiche
// `docs/issues/4.md` dans un navigateur réel : le ZIP d'une collection locale
// multipage, importé dans un PROFIL VIERGE, doit rouvrir images et vignettes
// sans le répertoire d'origine ni réseau (plan §7).
//
// Le socle du lot 5 fait la transparence : les pickers natifs sont substitués
// par des handles OPFS (`e2e/helpers/local-files.ts`), et un contexte neuf a un
// OPFS vide — c'est la porte d'entrée du profil vierge.
//
// Déroulé (deux tests séquentiels) :
// 1. profil source : conversion du PDF de fixture → collection des deux pages
//    → annotation de contrôle → export chaîné (sélection par défaut : tout
//    embarqué, plan §4.1) → capture du ZIP en mémoire + empreintes des octets
//    d'origine ;
// 2. profil vierge : CONTEXTE NEUF (IndexedDB et OPFS neufs) → import du ZIP
//    (picker de destination substitué sur `e2e-dest/`) → preuves sur disque, en
//    base, puis dans l'UI : vignettes et canevas rendus, annotations et
//    références intactes. Le réseau est abandonné par `installE2ENetwork` sur
//    les deux contextes : aucune donnée locale ne transite par le réseau.
//
// Deux écarts aux conventions, documentés : le champ `input[type=file]` du
// dialogue d'import est la seule cible non fondée sur un rôle — le picker natif
// de fichiers n'est pas pilotable par Playwright (constat lot 5) et
// `setInputFiles` en est l'équivalent documenté du geste utilisateur ; et la
// preuve que le visualiseur AFFICHE l'image du canevas est pixel (helper
// `screenshots`) — le drawer de l'app n'émet aucun événement DOM pour une image
// servie par `blob:` (constat Q9 de `developpement.md`), et l'`aria-label` que
// `CanvasViewerOSDContent` passe à `OpenSeadragonViewer` n'est pas rendu (constat
// spike lot 6) : la zone d'écran est ciblée par la classe de contrat de la
// librairie. Tout le reste du scénario est asserté par rôles accessibles et
// libellés FR.

const COLLECTION_NAME = 'Collection locale E2E';
const ANNOTATION_VALUE = 'Annonce locale E2E';

/** Fichiers référencés par le manifeste (ceux que le ZIP doit embarquer, §3). */
const REFERENCED_FILE_NAMES = [
  ...Array.from({ length: E2E_PDF_PAGE_COUNT }, (_, i) => pdfPageFileName(i + 1)),
  pdfManifestFileName(),
];

/** Ce qui voyage du test 1 (profil source) au test 2 (profil vierge). */
const shared: {
  zip: Buffer;
  /** Empreintes des octets d'origine, par fichier référencé (comparaison §7). */
  digests: Record<string, OpfsFileDigest>;
  sourceId: string;
  collectionId: string;
  canvasId: string;
} = { zip: Buffer.alloc(0), digests: {}, sourceId: '', collectionId: '', canvasId: '' };

test.describe.serial('aller-retour export/import d’une collection locale', () => {
  test.describe.configure({ timeout: 90_000 });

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

  test('profil source — la collection locale annotée s’exporte en ZIP v1 avec ses octets', async () => {
    await convertFixturePdf(page);
    await createCollectionFromLocalSource(page, COLLECTION_NAME);
    await openCollectionInspector(page, COLLECTION_NAME);

    // Matière d'export : le canvas de page 1 affiché (preuve UI : la vignette,
    // lue par la poignée d'origine, est décodée), puis l'annotation de contrôle.
    await page.getByRole('listitem').filter({ hasText: 'Page 1' }).first().click();
    const thumb = page.getByRole('img', { name: 'Page 1' }).first();
    await expect
      .poll(async () => await thumb.evaluate((el) => (el as HTMLImageElement).naturalWidth), {
        message: 'la vignette lue depuis le disque doit être décodée avant le dessin',
        timeout: 15_000,
      })
      .toBeGreaterThan(0);
    await drawControlRectangle(page);
    await saveAnnotationValue(page, ANNOTATION_VALUE);
    const storedAnnotations = await readStoredAnnotations(page);
    expect(storedAnnotations).toHaveLength(1);
    shared.canvasId = storedAnnotations[0].canvasId;
    shared.collectionId = storedAnnotations[0].collectionId;

    // Empreinte des octets d'origine dans l'OPFS (avant export) : la référence
    // de comparaison de l'étape « profil vierge ».
    for (const name of REFERENCED_FILE_NAMES) {
      const digest = await readOpfsFileDigest(page, [E2E_OUTPUT_FOLDER, name]);
      expect(digest, `fichier d’origine absent : ${name}`).toBeDefined();
      shared.digests[name] = digest!;
    }

    // Le chaînage est déclenché par la seule présence de sources locales ; les
    // options d'export restent aux valeurs par défaut (annotations incluses).
    await openExportDialog(page);
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByRole('checkbox', { name: INCLUDE_ANNOTATIONS })).toBeChecked();
    await dialog.getByRole('button', { name: BTN_EXPORT, exact: true }).click();

    // Le dialogue chaîné REMPLACE le précédent (slot unique de l'AlertDialogContext).
    await expect(dialog.getByRole('heading', { name: TITLE_EXPORT_LOCAL_FILES })).toBeVisible();
    // Tous cochés par défaut (§4.1), dossier source nommé, repli proposé.
    for (const name of REFERENCED_FILE_NAMES) {
      await expect(dialog.getByRole('checkbox', { name: new RegExp(name) })).toBeChecked();
    }
    await expect(dialog.getByText(`Dossier : ${E2E_OUTPUT_FOLDER}`, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: BTN_EXPORT_WITHOUT_LOCAL_FILES })).toBeVisible();

    // Confirmation de la sélection complète → téléchargement du ZIP v1 ; la
    // résolution rouvre le dialogue d'export en voie différée (lot 4), où vit
    // le bilan (`closeOnAction: false`).
    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: BTN_EXPORT, exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('exported_collections.zip');
    await expect(page.getByText(LOG_EXPORT_COMPLETED)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Le ZIP en mémoire (pattern `export.spec.ts` : `path()` puis flux tamponné).
    await download.path();
    shared.zip = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      download
        .createReadStream()
        .then((stream) => {
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => resolve(Buffer.concat(chunks)));
          stream.on('error', reject);
        })
        .catch(reject);
    });

    // —— Inspection de l'archive (plan §3) ——————————————————————————————————
    const zip = await JSZip.loadAsync(shared.zip);
    const entryNames = zip
      .file(/.*/)
      .filter((entry) => !entry.dir)
      .map((entry) => entry.name);

    const jsonName = `${COLLECTION_NAME}.json`;
    expect(entryNames).toContain(jsonName);

    const exported = JSON.parse(await zip.file(jsonName)!.async('string')) as {
      formatVersion?: number;
      collection: { id: string; name: string };
      sources: {
        id: string;
        content: {
          type: string;
          localFile?: {
            folderName: string;
            manifestName: string;
            files?: { path: string; size: number }[];
          } & Record<string, unknown>;
        };
      }[];
      annotations?: { canvasId: string; collectionId: string }[];
    };
    expect(exported.formatVersion).toBe(1);
    expect(exported.collection.name).toBe(COLLECTION_NAME);
    expect(exported.collection.id).toBe(shared.collectionId);
    expect(exported.annotations?.length).toBe(1);
    expect(exported.annotations?.[0]?.canvasId).toBe(shared.canvasId);

    const localSource = exported.sources.find((source) => source.content.type === 'local');
    expect(localSource, 'la source locale doit être présente dans le JSON').toBeDefined();
    shared.sourceId = localSource!.id;
    const localFile = localSource!.content.localFile!;
    // Forme TRANSFÉRÉE : pas de poignée, inventaire `files[]` complet et tailles
    // égales aux octets embarqués (§3).
    expect('outputDirectoryHandle' in localFile).toBe(false);
    expect(localFile.folderName).toBe(E2E_OUTPUT_FOLDER);
    expect(localFile.manifestName).toBe(pdfManifestFileName());
    const inventory = [...(localFile.files ?? [])].sort((a, b) => a.path.localeCompare(b.path));
    expect(inventory.map((file) => file.path)).toEqual([...REFERENCED_FILE_NAMES].sort());

    // Les binaires sont à la disposition contractuelle
    // `sources/<idSource>/<folderName>/<fichier>`, et EUX SEULS : la vignette
    // non référencée et le PDF d'origine restent hors archive (§3).
    const zipBinaries = entryNames.filter((name) => name.startsWith(`sources/${shared.sourceId}/`));
    expect(
      zipBinaries
        .map((name) => name.replace(`sources/${shared.sourceId}/${E2E_OUTPUT_FOLDER}/`, ''))
        .sort(),
    ).toEqual([...REFERENCED_FILE_NAMES].sort());
    for (const file of inventory) {
      const bytes = await zip
        .file(`sources/${shared.sourceId}/${E2E_OUTPUT_FOLDER}/${file.path}`)!
        .async('nodebuffer');
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(
        shared.digests[file.path].sha256,
      );
      expect(file.size).toBe(bytes.byteLength);
    }
    // Rien d'autre que du JSON et les PNG embarqués : pas de PDF dans l'archive.
    expect(entryNames.filter((name) => !name.endsWith('.json')).sort()).toEqual(
      Array.from(
        { length: E2E_PDF_PAGE_COUNT },
        (_, i) => `sources/${shared.sourceId}/${E2E_OUTPUT_FOLDER}/${pdfPageFileName(i + 1)}`,
      ).sort(),
    );
  });

  test('profil vierge — le ZIP s’importe sans le dossier d’origine ni réseau, images et canevas rouvrent', async ({
    browser,
  }) => {
    // Contexte neuf : IndexedDB et OPFS vierges (isolation vérifiée au lot 5).
    const freshContext = await browser.newContext({
      baseURL: E2E_ORIGIN,
      locale: 'fr',
      viewport: { width: 1280, height: 720 },
    });
    await installLocalFilePickers(freshContext);
    const fresh = await freshContext.newPage();
    await installE2ENetwork(fresh); // toute sortie non locale est abandonnée

    await fresh.goto('/');
    expect(
      await listOpfsDirectory(fresh, []),
      'le profil vierge ne connaît pas le dossier d’origine',
    ).toEqual([]);

    await importCollectionsZip(fresh, shared.zip);
    // Bilan honnête (§5.6) dans le LoggerPanel du dialogue, qui reste ouvert.
    await expect(
      fresh.getByText(logLocalFilesRestored(REFERENCED_FILE_NAMES.length, E2E_DEST_FOLDER)),
    ).toBeVisible();
    await expect(fresh.getByText(LOG_COLLECTION_IMPORTED)).toBeVisible();
    await fresh.keyboard.press('Escape');

    // Preuve disque : les octets restaurés sont IDENTIQUES à l'origine ; le
    // dossier d'origine (racine OPFS, créé par le seed du stub) reste vide —
    // l'app n'y a jamais touché ; la destination reçue par le picker porte le
    // sous-dossier re-créé au nom d'origine (§5.3).
    expect(await listOpfsDirectory(fresh, [E2E_OUTPUT_FOLDER])).toEqual([]);
    expect(await listOpfsDirectory(fresh, [E2E_DEST_FOLDER])).toEqual([`${E2E_OUTPUT_FOLDER}/`]);
    const restored = await listOpfsDirectory(fresh, [E2E_DEST_FOLDER, E2E_OUTPUT_FOLDER]);
    expect(restored?.sort()).toEqual([...REFERENCED_FILE_NAMES].sort());
    for (const name of REFERENCED_FILE_NAMES) {
      expect(await readOpfsFileDigest(fresh, [E2E_DEST_FOLDER, E2E_OUTPUT_FOLDER, name])).toEqual(
        shared.digests[name],
      );
    }

    // Preuve base (D-004) : après rechargement (realm neuf), la source
    // restaurée porte la MÊME identité (ids intacts, §3) et une poignée réelle
    // sur le dossier restauré, lisible sans le dossier d'origine. La vignette
    // non référencée n'est pas restaurée : `handleFiles` = les embarqués.
    await fresh.reload();
    await expect
      .poll(async () => (await readStoredLocalSources(fresh))[0]?.handleName, {
        message: 'la poignée restaurée doit survivre au rechargement',
        timeout: 15_000,
      })
      .toBe(E2E_OUTPUT_FOLDER);
    const sources = await readStoredLocalSources(fresh);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      id: shared.sourceId,
      pageCount: E2E_PDF_PAGE_COUNT,
      folderName: E2E_OUTPUT_FOLDER,
      manifestName: pdfManifestFileName(),
      hasRealHandle: true,
      permission: 'granted',
    });
    for (const name of REFERENCED_FILE_NAMES) {
      expect(sources[0]?.handleFiles?.[name]).toBe(shared.digests[name].size);
    }
    // Références et annotations conservées (critère « octets comparés, ids
    // intacts ») : l'annotation de contrôle est revenue sur son canevas.
    const annotations = await readStoredAnnotations(fresh);
    expect(annotations).toHaveLength(1);
    expect(annotations[0]).toMatchObject({
      canvasId: shared.canvasId,
      collectionId: shared.collectionId,
      value: ANNOTATION_VALUE,
    });

    // ——— Preuves UI, par rôles accessibles —————————————————————————————————
    await openCollectionInspector(fresh, COLLECTION_NAME);
    // Vignettes affichées : chaque img est décodée depuis les octets restaurés.
    for (let i = 1; i <= E2E_PDF_PAGE_COUNT; i++) {
      const img = fresh.getByRole('img', { name: `Page ${String(i)}` }).first();
      await expect
        .poll(async () => await img.evaluate((el) => (el as HTMLImageElement).naturalWidth), {
          message: `la vignette de la page ${String(i)} doit être décodée`,
          timeout: 15_000,
        })
        .toBeGreaterThan(0);
    }

    // Canevas ouverts et rendus : aucune erreur de chargement, et la zone
    // centrale du visualiseur (hors contrôles OSD) n'est pas uniforme — les
    // aplats de la fixture sont peints. Les deux pages rendent DIFFÉREMMENT :
    // c'est bien l'image de chaque canevas, pas une restauration croisée.
    const viewer = fresh.locator(OSD_CONTAINER);
    const renderedOf = async (canvasLabel: string): Promise<Buffer> => {
      await fresh.getByRole('listitem').filter({ hasText: canvasLabel }).first().click();
      await expect(fresh.getByText(ERROR_LOADING_CANVAS)).toHaveCount(0);
      await expect
        .poll(async () => countDistinctColors(await screenshotCenter(viewer, 60, 40)), {
          message: `le canevas ${canvasLabel} doit afficher du contenu`,
          timeout: 15_000,
        })
        .toBeGreaterThanOrEqual(4);
      return screenshotCenter(viewer, 60, 40);
    };
    const page1 = await renderedOf('Page 1');
    const page2 = await renderedOf('Page 2');
    expect(page1.equals(page2)).toBe(false);

    await freshContext.close();
  });
});
