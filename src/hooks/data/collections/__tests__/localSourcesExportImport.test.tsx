/**
 * Issue #4 (docs/issues/4.md) — reproduction du parcours réel export → import
 * d'une collection créée à partir d'un fichier local (conversion PDF).
 *
 * Ce fichier verrouille l'État ACTUEL cassé (règle 7 : caractérisé, documenté,
 * pas corrigé) pour figer le premier échec observé avant toute conception de la
 * résolution. À l'implémentation du fix, ces assertions sont à inverser vers le
 * contrat v1 (ZIP avec octets + `formatVersion`, restauration lisible) — le test
 * doit alors passer vert sur le comportement portable, pas sur celui-ci.
 *
 * Parcours caractérisé (lecture de `usePdfConverter.ts` : pages PNG + manifeste
 * écrits dans le répertoire choisi, ids de canvas `<dossier>/<page>.png`) :
 * - source `type: 'local'` créée par le VRAI repository, poignée représentée
 *   par `{}` — c'est exactement ce que `JSON.stringify` produit d'une
 *   `FileSystemDirectoryHandle` (aucune propriété énumérable propre), donc le
 *   JSON du ZIP est fidèle à l'export réel ;
 * - EXPORT : le ZIP ne contient qu'un JSON — aucun octet local n'est jamais
 *   ajouté (`useCollectionIO` ne lit jamais la poignée) — et l'export se
 *   termine sur « succès » sans aucun avertissement sur les fichiers locaux ;
 * - IMPORT : `ExportedCollectionSchema` exige `z.instanceof(FileSystemDirectoryHandle)`
 *   (`LocalFileSchema`) → rejet du schéma courant, puis du schéma legacy
 *   (la collection a des `sources`) → `importCollection` loggue
 *   `error_import_collection` et ABANDONNE la collection entière : la base
 *   vierge ne reçoit ni collection ni source, pendant que le pipeline termine
 *   avec le statut `'done'` (fin trompeuse caractérisée par les lots 1–2).
 *
 * Frontières (mêmes raisons que `useCollectionIO.test.tsx`) :
 * - `file-saver` mocké à la frontière navigateur ; le blob capturé est relu par
 *   le JSZip réel ;
 * - `blobToBase64` stubbée à la frontière d'environnement (fake-indexeddb ne
 *   fait pas revivre le Blob vignette jsdom) ; `base64ToBlob` reste réel ;
 * - `fetch` stubbé bruyamment : le cycle local ne doit solliciter AUCUNE URL
 *   (le re-fetch des manifestes d'`importCollection` n'est jamais atteint,
 *   l'échec de schéma étant antérieur) ;
 * - base Dexie réelle via le harnais ; écritures par les vrais repositories.
 *
 * À la différence des tests des lots 1–3, aucune source distante n'intervient :
 * c'est le premier test du dépôt à exercer une source `local` dans le pipeline
 * collections ↔ ZIP (le trou caractérisé par la fiche #4, ligne 13).
 */
import { ExportedCollectionSchema } from '@/data/models/collection/collection';
import { LocalFileSchema } from '@/data/models/source/source';
import { db } from '@/data/repositories/indexeddb/db';
import {
  getCollectionRepository,
  getSourceRepository,
} from '@/data/repositories/indexeddb/dbFactory';
import {
  makeCollection,
  makeCollectionElement,
  renderHookWithHarness,
  resetTestDbBeforeEach,
  seedCollection,
} from '@/hooks/__tests__/harness';
import useProgressLogger from '@/hooks/ui/useLogger';
import JSZip from 'jszip';
import { act, useCallback, useRef } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionImporter } from '../useCollectionImporter';
import { useCollectionIO } from '../useCollectionIO';

// Frontière navigateur : `FileSaver.saveAs` espionné (cf. en-tête).
const { saveAsMock } = vi.hoisted(() => ({
  saveAsMock: vi.fn<(blob: Blob, filename?: string) => void>(),
}));
vi.mock('file-saver', () => ({ default: { saveAs: saveAsMock } }));

// Frontière d'environnement : seule `blobToBase64` est stubbée (cf. en-tête).
const { blobToBase64Mock } = vi.hoisted(() => ({
  blobToBase64Mock: vi.fn<(blob: Blob) => Promise<string>>(),
}));
vi.mock('@/utils/images', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/images')>()),
  blobToBase64: blobToBase64Mock,
}));

// Aucune URL réseau dans ce cycle : tout appel est une régression.
const fetchMock = vi.fn<(input: RequestInfo | URL) => Promise<Response>>();
beforeAll(() => {
  vi.stubGlobal('fetch', fetchMock);
});
beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input) => {
    throw new Error(`réseau inattendu dans les tests : ${String(input)}`);
  });
});

resetTestDbBeforeEach();
beforeEach(() => {
  saveAsMock.mockReset();
  blobToBase64Mock.mockReset();
  blobToBase64Mock.mockImplementation(
    async (blob) => `data:${blob?.type ?? 'application/octet-stream'};base64,ZXhwb3J0LXRlc3Q=`,
  );
});

/* ------------------------------------------------------------------ */
/* Fabriques locales (miroir de `usePdfConverter` : 2 pages)            */
/* ------------------------------------------------------------------ */

const FOLDER_NAME = 'converted-document';
const MANIFEST_NAME = 'doc_manifest.json';
const LOCAL_CANVAS_IDS = [`${FOLDER_NAME}/doc_page_000.png`, `${FOLDER_NAME}/doc_page_001.png`];

const localManifest = {
  id: MANIFEST_NAME,
  type: 'Manifest',
  label: { none: ['Document converti'] },
  items: LOCAL_CANVAS_IDS.map((canvasId) => ({ id: canvasId, type: 'Canvas', items: [] })),
};

/**
 * Crée une source locale par le VRAI repository (aucune validation zod dans
 * `add()` : c'est ainsi qu'une collection locale arrive en base, la poignée
 * étant vivante en production, `{}` ici — cf. en-tête).
 */
async function seedLocalSource() {
  const result = await getSourceRepository().add({
    type: 'local',
    name: 'Document local de test',
    pageCount: LOCAL_CANVAS_IDS.length,
    thumbnailBlob: new Blob(['vignette de test'], { type: 'image/png' }),
    manifest: localManifest,
    localFile: {
      outputDirectoryHandle: {} as FileSystemDirectoryHandle,
      timestamp: 1_762_000_000_000,
      manifestName: MANIFEST_NAME,
      folderName: FOLDER_NAME,
    },
  } as Parameters<ReturnType<typeof getSourceRepository>['add']>[0]);
  if (!result.ok) throw result.error;
  return result.value;
}

/** Collection locale prête pour le cycle, avec ses deux canevas référencés. */
async function seedLocalRoundTrip() {
  const source = await seedLocalSource();
  const collection = await seedCollection(
    makeCollection({
      id: 'issue4-collection',
      name: 'Issue 4 locale',
      content: LOCAL_CANVAS_IDS.map((canvasId) =>
        makeCollectionElement({ canvasId, sourceId: source.id, manifestId: MANIFEST_NAME }),
      ),
    }),
  );
  return { source, collection };
}

/* ------------------------------------------------------------------ */
/* Montage export + import sur les setters RÉELS de `useLogger`         */
/* ------------------------------------------------------------------ */

function renderIOWithImporter() {
  return renderHookWithHarness(() => {
    const logger = useProgressLogger();
    const statusCalls = useRef<string[]>([]);
    const setStatus = useCallback(
      (value: string) => {
        statusCalls.current.push(value);
        logger.setStatus(value as ReturnType<typeof useProgressLogger>['status']);
      },
      [logger.setStatus],
    );
    const io = useCollectionIO({
      setStatus,
      setProgress: logger.setProgress,
      addLog: logger.addLog,
    });
    const importer = useCollectionImporter({
      setStatus,
      setProgress: logger.setProgress,
      addLog: logger.addLog,
    });
    return { logger, io, importer, statusCalls };
  });
}

const errorLogs = (rendered: ReturnType<typeof renderIOWithImporter>) =>
  rendered.result.current.logger.logs
    .filter((log) => log.type === 'error')
    .map((log) => log.message);

/* ------------------------------------------------------------------ */

describe('issue #4 — export d’une collection à source locale', () => {
  it('produit un ZIP sans AUCUN octet local et un JSON dont la poignée sérialisée est vide', async () => {
    const { source, collection } = await seedLocalRoundTrip();
    const rendered = renderIOWithImporter();

    await act(async () => {
      await rendered.result.current.io.exportCollections([collection.id], {});
    });

    // Un seul ZIP ; le nom de fichier est celui d'un export réussi (cf. en-tête).
    expect(saveAsMock).toHaveBeenCalledTimes(1);
    const zip = await JSZip.loadAsync(saveAsMock.mock.calls[0][0]);

    // SEULE entrée du ZIP : le JSON de collection. Ni PNG, ni manifeste disque.
    expect(Object.keys(zip.files).sort()).toEqual(['Issue 4 locale.json']);

    const exported = JSON.parse(await zip.file('Issue 4 locale.json')!.async('string')) as Record<
      string,
      unknown
    >;

    // Le heart de la reproduction : la source locale est bien présente au JSON,
    // avec ses canvas référencés…
    const sources = exported.sources as Record<string, unknown>[];
    expect(sources).toHaveLength(1);
    expect(sources[0].type).toBe('local');
    const localFile = (sources[0].content as Record<string, unknown>).localFile as Record<
      string,
      unknown
    >;
    expect(localFile.folderName).toBe(FOLDER_NAME);
    expect(localFile.manifestName).toBe(MANIFEST_NAME);
    // …mais sa poignée est réduite à `{}` : ni chemin, ni contenu, rien de
    // reconstruisable. C'est la perte de l'unique référence au fichier.
    expect(localFile.outputDirectoryHandle).toEqual({});

    // Statique : c'est bien CE champ qui ferait échouer toute validation, pas
    // un autre (`z.instanceof(FileSystemDirectoryHandle)` dans `LocalFileSchema`).
    expect(LocalFileSchema.safeParse(localFile).success).toBe(false);
    expect(ExportedCollectionSchema.safeParse(exported).success).toBe(false);

    // Caractérisation du faux succès : l'export n'a loggé AUCUNE erreur ni
    // avertissement sur les fichiers locaux abandonnés.
    expect(errorLogs(rendered)).toEqual([]);
    expect(rendered.result.current.logger.logs.map((log) => log.message)).toEqual([
      'Exporting collection Issue 4 locale (1/1)',
      'Collection Issue 4 locale added to export.',
      'Export completed successfully.',
    ]);
    // (la relure repo n'est pas nécessaire ici : la fabrique seedée via le vrai
    // repository, la comparaison ZIP ↔ base porte sur la poignée perdue)
    expect(source.id).toBeTruthy();

    rendered.unmount();
  });
});

describe('issue #4 — import de ce ZIP dans une base vierge', () => {
  it('ne crée NI collection NI source (rejet au schéma) et termine malgré tout en statut done', async () => {
    const { source, collection } = await seedLocalRoundTrip();
    const rendered = renderIOWithImporter();

    // Export réel d'abord — le ZIP importé est celui que l'utilisateur transporterai.
    await act(async () => {
      await rendered.result.current.io.exportCollections([collection.id], {});
    });
    const zip = await JSZip.loadAsync(saveAsMock.mock.calls[0][0]);
    const zipBuffer = await zip.generateAsync({ type: 'arraybuffer' });

    // Base « profil vierge » : on vide ce que l'export a lu, puis on importe.
    await db.collections.clear();
    await db.sources.clear();
    await db.sourceContents.clear();
    await db.storedBlobs.clear();

    const mark = rendered.result.current.logger.logs.length;
    await act(async () => {
      await rendered.result.current.importer.importCollections(zipBuffer);
    });

    // Premier échec du parcours : la validation d'`importCollection` rejette
    // la collection ENTIÈRE (pas seulement la source locale).
    expect(
      rendered.result.current.logger.logs
        .slice(mark)
        .filter((log) => log.message === 'error_import_collection')
        .map((log) => log.type),
    ).toEqual(['error']);

    // Aucune écriture : ni la collection, ni la source, ni le fallback legacy.
    expect(await db.collections.count()).toBe(0);
    expect(await db.sources.count()).toBe(0);
    expect((await getCollectionRepository().getById(collection.id)).ok).toBe(false);
    expect((await getSourceRepository().getSourceWithContentAndThumbnailById(source.id)).ok).toBe(
      false,
    );
    // Pas de re-fetch de manifestes (l'échec est antérieur), donc pas de réseau.
    expect(fetchMock).not.toHaveBeenCalled();

    // Fin trompeuse caractérisée (lots 1–2) : le pipeline se déclare `done`.
    expect(rendered.result.current.logger.status).toBe('done');
    expect(rendered.result.current.statusCalls.current.slice(-1)).toEqual(['done']);

    rendered.unmount();
  });
});
