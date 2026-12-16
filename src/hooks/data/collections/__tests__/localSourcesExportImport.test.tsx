/**
 * Issue #4 (docs/issues/4.md, plan §3–4) — lot 1 : export d'une collection à
 * source locale au format v1.
 *
 * Le premier describe de la caractérisation est INVERSÉ ici (cf. lots-issue-4.md,
 * lot 1) : le ZIP contient désormais les entrées binaires des fichiers
 * référencés par chaque source locale (pages et vignettes du manifeste sous la
 * forme `<folderName>/<fichier>.png`, plus le manifeste disque), le JSON ne
 * porte plus de poignée (`files[]` avec tailles s'y substitue) et TOUT export
 * horodate `formatVersion: 1`. Le repli sans octets (`includeLocalFiles: false`)
 * garde la forme historique du ZIP — une seule entrée JSON, `files[]` vide — avec
 * `formatVersion` conservé et avertissement loggé ; dépassement du plafond
 * (§4.4) et refus de permission (§4.2) sont des échecs bloquants respectivement
 * de l'export entier et de la collection.
 *
 * Le second describe (import) n'est PAS encore inversé : l'importateur ne
 * consomme que le v0 et le serait au lot 2 (plan §5). Il est `it.skip` — rouge
 * assumé de sortie du lot 1, conformément à la carte « Vérifier ».
 *
 * Frontières (héritées de la caractérisation) :
 * - `file-saver` mocké à la frontière navigateur ; le blob capturé est relu par
 *   le JSZip réel ;
 * - `blobToBase64` stubbée à la frontière d'environnement (fake-indexeddb ne
 *   fait pas revivre le Blob vignette jsdom) ; `base64ToBlob` reste réel ;
 * - `fetch` stubbé bruyamment : le cycle local ne doit solliciter AUCUNE URL ;
 * - base Dexie réelle via le harnais ; écritures par les vrais repositories ;
 * - API File System stubbée au bord par le REPLI EN MÉMOIRE de `getFile`
 *   (`data/utils/canvas.ts`) : fake-indexeddb ne clone pas les fonctions, donc
 *   la poignée stockée en base reste inertée (`{}`, cf. lot 8 de
 *   `useRepository.test.tsx`) et le stub fonctionnel est enregistré dans
 *   `useFSHandleStore` sous le `folderName`, comme `localObjectUrls.test.tsx` et
 *   `useThumbnail.test.tsx`. La voie lue en production (poignée réelle du
 *   content) est inchangée.
 */
import { useTranslation as i18nTestStub } from '@/__tests__/react-i18next';
import { ExportedCollectionSchema } from '@/data/models/collection/collection';
import { LocalFileSchema, TransferredLocalFileSchema } from '@/data/models/source/source';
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
import { useFSHandleStore } from '@/state/zustand/useFSHandleStore';
import JSZip from 'jszip';
import { act, useCallback, useRef } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionImporter } from '../useCollectionImporter';
import { MAX_LOCAL_FILES_SIZE, useCollectionIO } from '../useCollectionIO';

// Le i18n de test rend la CLÉ NUE (frontière du stub `t`, cf. developpement.md §3) :
// les nouveaux messages sont assertés par leur clé, interpolation vérifiée à part.
interface StubTranslate {
  (key: string, options?: Record<string, unknown>): string;
  mock: { calls: Array<[key: string, options?: Record<string, unknown>]> };
  mockClear: () => void;
}
const translateMock = i18nTestStub().t as unknown as StubTranslate;

/** Options passées au stub `t` pour la dernière occurrence d'une clé donnée. */
function lastTOptions(key: string): Record<string, unknown> | undefined {
  const calls = translateMock.mock.calls.filter(([calledKey]) => calledKey === key);
  return calls.at(-1)?.[1];
}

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
  // Le store de poignées est un singleton de module : isolement par test, comme
  // dans `useThumbnail.test.tsx`.
  useFSHandleStore.setState({ directoryHandles: [] });
  translateMock.mockClear();
});

/* ------------------------------------------------------------------ */
/* Fabriques locales (miroir de `usePdfConverter` : 2 pages)            */
/* ------------------------------------------------------------------ */

const FOLDER_NAME = 'converted-document';
const MANIFEST_NAME = 'doc_manifest.json';
const SEEDED_TIMESTAMP = 1_762_000_000_000;
const LOCAL_CANVAS_IDS = [`${FOLDER_NAME}/doc_page_000.png`, `${FOLDER_NAME}/doc_page_001.png`];

const localManifest = {
  id: MANIFEST_NAME,
  type: 'Manifest',
  label: { none: ['Document converti'] },
  items: LOCAL_CANVAS_IDS.map((canvasId) => ({ id: canvasId, type: 'Canvas', items: [] })),
};

/** Octets fixture, nom de fichier relatif → contenu (miroir du disque d'origine). */
const FIXTURE_FILES = new Map<string, string>([
  ['doc_page_000.png', 'octets PNG simulés — page 0 (fixture issue #4)'],
  ['doc_page_001.png', 'octets PNG simulés — page 1 (fixture issue #4, plus longs)'],
  [MANIFEST_NAME, JSON.stringify(localManifest, null, 2)],
]);

/**
 * Faux `FileSystemDirectoryHandle` (frontière File System Access, cf. en-tête) :
 * SEULES les méthodes consommées par `getFileFromHandle` (`name`,
 * `queryPermission`, `requestPermission`, `getFileHandle` → `getFile`).
 * `permission` simule le refus ; `sizes` surcharge la taille déclarée de
 * certains fichiers (test du plafond §4.4 — les octets restent ceux de la
 * fixture, le refus intervient avant toute écriture dans le ZIP).
 */
function makeStubDirectoryHandle(options?: {
  permission?: 'granted' | 'denied';
  sizes?: Record<string, number>;
}) {
  const permission = options?.permission ?? 'granted';
  return {
    kind: 'directory' as const,
    name: FOLDER_NAME,
    queryPermission: vi.fn(async () => permission),
    requestPermission: vi.fn(async () => permission),
    getFileHandle: vi.fn(async (fileName: string) => {
      const content = FIXTURE_FILES.get(fileName);
      if (content === undefined) throw new Error(`stub : fichier inconnu ${fileName}`);
      return {
        kind: 'file' as const,
        name: fileName,
        getFile: async () => {
          const file = new File([content], fileName, { type: 'application/octet-stream' });
          const size = options?.sizes?.[fileName];
          if (size !== undefined) Object.defineProperty(file, 'size', { value: size });
          return file;
        },
      };
    }),
  };
}

/** Enregistre le stub dans le store en mémoire (seule poignée fonctionnelle lisible). */
function installStubHandle(handle: ReturnType<typeof makeStubDirectoryHandle>) {
  useFSHandleStore.setState({
    directoryHandles: [handle as unknown as FileSystemDirectoryHandle],
  });
  return handle;
}

/**
 * Crée une source locale par le VRAI repository (aucune validation zod dans
 * `add()` : c'est ainsi qu'une collection locale arrive en base). La poignée
 * persistée est inertée (`{}`) car fake-indexeddb ne clone pas les fonctions ;
 * la lecture effective passe par le repli store de `getFile` (cf. en-tête).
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
      timestamp: SEEDED_TIMESTAMP,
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

/** Entrées NON-directory du ZIP (JSZip matérialise les dossiers intermédiaires). */
async function zipFileNames(blob: Blob): Promise<string[]> {
  const zip = await JSZip.loadAsync(blob);
  return Object.keys(zip.files)
    .filter((name) => !zip.files[name].dir)
    .sort();
}

async function zipJson(blob: Blob, name: string): Promise<Record<string, unknown>> {
  const zip = await JSZip.loadAsync(blob);
  return JSON.parse(await zip.file(name)!.async('string')) as Record<string, unknown>;
}

/** Les noms demandés au stub de dossier, dans l'ordre des lectures. */
function readNames(handle: ReturnType<typeof makeStubDirectoryHandle>): string[] {
  return handle.getFileHandle.mock.calls.map(([name]) => name);
}

/** Taille en OCTETS (ce que déclare `File.size`), les fixtures contenant des accents. */
function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/* ------------------------------------------------------------------ */

describe('issue #4, lot 1 — export v1 d’une collection à source locale', () => {
  it('embarque les octets référencés, remplace la poignée par files[] et horodate formatVersion: 1', async () => {
    const { source, collection } = await seedLocalRoundTrip();
    const handle = installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();

    await act(async () => {
      await rendered.result.current.io.exportCollections([collection.id], {});
    });

    // Un seul ZIP ; le cycle réussit se termine comme avant (pas de bruit ajouté).
    expect(saveAsMock).toHaveBeenCalledTimes(1);
    const blob = saveAsMock.mock.calls[0][0];
    expect(await zipFileNames(blob)).toEqual(
      [
        'Issue 4 locale.json',
        ...[...FIXTURE_FILES.keys()].map((name) => `sources/${source.id}/${FOLDER_NAME}/${name}`),
      ].sort(),
    );

    // Round-trip octet↔fixture : chaque entrée binaire porte EXACTEMENT les
    // octets d'origine, sous le chemin ZIP contractuel `sources/<id>/<dossier>/<fichier>`.
    const zip = await JSZip.loadAsync(blob);
    for (const [name, bytes] of FIXTURE_FILES) {
      const entry = await zip.file(`sources/${source.id}/${FOLDER_NAME}/${name}`)!.async('string');
      expect(entry).toBe(bytes);
    }

    // Le JSON ne porte plus de poignée : la branche TRANSFÉRÉE du schéma passe.
    const exported = await zipJson(blob, 'Issue 4 locale.json');
    expect(exported.formatVersion).toBe(1);
    const sources = exported.sources as Record<string, unknown>[];
    expect(sources).toHaveLength(1);
    expect(sources[0].type).toBe('local');
    const localFile = (sources[0].content as Record<string, unknown>).localFile as Record<
      string,
      unknown
    >;
    expect('outputDirectoryHandle' in localFile).toBe(false);
    expect(localFile.folderName).toBe(FOLDER_NAME);
    expect(localFile.manifestName).toBe(MANIFEST_NAME);
    expect(localFile.timestamp).toBe(SEEDED_TIMESTAMP);
    // Taille déclarée = taille réelle des octets embarqués ; ordre = parcours du
    // manifeste (pages), puis le manifeste disque.
    expect(localFile.files).toEqual([
      { path: 'doc_page_000.png', size: byteLength(FIXTURE_FILES.get('doc_page_000.png')!) },
      { path: 'doc_page_001.png', size: byteLength(FIXTURE_FILES.get('doc_page_001.png')!) },
      { path: MANIFEST_NAME, size: byteLength(FIXTURE_FILES.get(MANIFEST_NAME)!) },
    ]);

    // Statique : le JSON valide désormais l'`ExportedCollectionSchema` (branche
    // transférée) et reste rejeté par le schéma PERSISTÉ (pas de poignée).
    expect(ExportedCollectionSchema.safeParse(exported).success).toBe(true);
    expect(LocalFileSchema.safeParse(localFile).success).toBe(false);
    expect(TransferredLocalFileSchema.safeParse(localFile).success).toBe(true);

    // Les fichiers lus sont exactement les référencés — jamais le dossier entier.
    expect(readNames(handle).sort()).toEqual([...FIXTURE_FILES.keys()].sort());

    expect(errorLogs(rendered)).toEqual([]);
    expect(rendered.result.current.logger.logs.map((log) => log.message)).toEqual([
      'Exporting collection Issue 4 locale (1/1)',
      'Collection Issue 4 locale added to export.',
      'Export completed successfully.',
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rendered.result.current.logger.status).toBe('done');

    rendered.unmount();
  });

  it('repli includeLocalFiles: false : ZIP sur la forme historique (JSON seul, files[] vide), avertissement loggé', async () => {
    const { collection } = await seedLocalRoundTrip();
    const handle = installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();

    await act(async () => {
      await rendered.result.current.io.exportCollections([collection.id], {
        includeLocalFiles: false,
      });
    });

    expect(saveAsMock).toHaveBeenCalledTimes(1);
    const blob = saveAsMock.mock.calls[0][0];
    // Forme historique du ZIP v0 : une seule entrée JSON, AUCUN octet local.
    expect(await zipFileNames(blob)).toEqual(['Issue 4 locale.json']);
    // Et aucune lecture de fichier n'a été tentée.
    expect(handle.getFileHandle).not.toHaveBeenCalled();

    // `formatVersion` est CONSERVÉ ; la source locale voyage en forme transférée
    // sans embarqué (`files: []`), jamais avec une poignée sérialisée.
    const exported = await zipJson(blob, 'Issue 4 locale.json');
    expect(exported.formatVersion).toBe(1);
    const localFile = (
      (exported.sources as Record<string, unknown>[])[0].content as Record<string, unknown>
    ).localFile as Record<string, unknown>;
    expect(localFile.files).toEqual([]);
    expect('outputDirectoryHandle' in localFile).toBe(false);
    expect(ExportedCollectionSchema.safeParse(exported).success).toBe(true);

    const warnings = rendered.result.current.logger.logs
      .filter((log) => log.type === 'warning')
      .map((log) => log.message);
    expect(warnings).toEqual(['log_local_files_excluded']);
    expect(lastTOptions('log_local_files_excluded')).toEqual({ name: collection.name });
    expect(errorLogs(rendered)).toEqual([]);

    rendered.unmount();
  });

  it('refus de permission : échec bloquant de la collection, log d’erreur nommant le dossier', async () => {
    const { collection } = await seedLocalRoundTrip();
    const handle = installStubHandle(makeStubDirectoryHandle({ permission: 'denied' }));
    const rendered = renderIOWithImporter();

    await act(async () => {
      await rendered.result.current.io.exportCollections([collection.id], {});
    });

    // Rien n'est ajouté au ZIP pour la collection en échec — pas même le JSON.
    expect(saveAsMock).toHaveBeenCalledTimes(1);
    expect(await zipFileNames(saveAsMock.mock.calls[0][0])).toEqual([]);

    // La permission a bien été DEMANDÉE puis refusée (requiert → bloque), dès
    // le premier fichier : l'échec est bloquant pour toute la collection.
    expect(handle.queryPermission).toHaveBeenCalledTimes(1);
    expect(handle.requestPermission).toHaveBeenCalledTimes(1);
    expect(handle.getFileHandle).not.toHaveBeenCalled();

    expect(errorLogs(rendered)).toEqual(['error_export_local_permission']);
    expect(lastTOptions('error_export_local_permission')).toEqual({
      name: collection.name,
      folder: FOLDER_NAME,
    });
    // L'export du reste continue : le pipeline se termine (le ZIP peut être vide).
    expect(rendered.result.current.logger.status).toBe('done');

    rendered.unmount();
  });

  it('dépassement du plafond de taille (§4.4) : export refusé, aucun ZIP écrit, statut error', async () => {
    const { collection } = await seedLocalRoundTrip();
    const handle = installStubHandle(
      makeStubDirectoryHandle({
        sizes: { 'doc_page_000.png': MAX_LOCAL_FILES_SIZE + 1 },
      }),
    );
    const rendered = renderIOWithImporter();

    await act(async () => {
      await rendered.result.current.io.exportCollections([collection.id], {});
    });

    // Refus de l'export ENTIER : pas de téléchargement, statut d'erreur.
    expect(saveAsMock).not.toHaveBeenCalled();
    expect(errorLogs(rendered)).toEqual(['error_export_size_limit']);
    expect(lastTOptions('error_export_size_limit')).toEqual({
      limit: MAX_LOCAL_FILES_SIZE / 1_000_000,
    });
    expect(rendered.result.current.logger.status).toBe('error');
    // Le fichier incriminé a été lu (la taille se découvre à la lecture), le
    // suivant ne l'est pas : l'abandon est immédiat.
    expect(readNames(handle)).toEqual(['doc_page_000.png']);

    rendered.unmount();
  });
});

describe('issue #4 — import du ZIP dans une base vierge', () => {
  // Lot 1 : ce describe caractérisait le comportement v0 de l'importateur face à
  // un export local. Depuis l'inversion de l'export (v1 avec octets), il est
  // structurellement rouge et le rester jusqu'à l'import v1 — LOT 2
  // (docs/lots-issue-4.md, « Vérifier » du lot 1 : rouge temporaire assumé).
  // Il est remplacé au lot 2 par le round-trip complet.
  it.skip('ne crée NI collection NI source (rejet au schéma) et termine malgré tout en statut done', async () => {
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
