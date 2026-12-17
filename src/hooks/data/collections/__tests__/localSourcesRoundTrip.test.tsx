/**
 * Issue #4 (docs/issues/4.md, plan §5, docs/lots-issue-4.md lot 2) — round-trip
 * réel export v1 → import avec restauration sur disque.
 *
 * Ce fichier REMPLACE la caractérisation `localSourcesExportImport.test.tsx` :
 * les deux describes d'origine (export et import) sont inversés vers le nouveau
 * contrat — le ZIP porte les octets référencés, l'importateur les restaure dans
 * un dossier choisi, et le bilan est honnête (par collection et par source ;
 * le statut final n'est jamais `done` après un échec déclaré des voies v1 ou
 * v0-locale). La matrice §5 est couverte ici : round-trip octet↔fixture,
 * partiel déclaré, `files[]` en défaut, zip-slip, collisions fichiers
 * (écrasement + comptage), collisions d'ids source (réutilisation sans picker
 * ni réécriture ; incohérence = échec), picker annulé et écriture refusée
 * (échecs propres, sans semi-état), échec DB après disque (tout-ou-rien),
 * archive v0 à source locale (échec par source nommant le dossier), version
 * d'archive inconnue, collections mixtes (locale + distante + legacy). Le lot 4
 * ajoute la voie « sélection honorée » (§4.3) : le partiel déclaré provient alors
 * de l'export réel (`localFilesSelection`), plus d'une archive éditée. Rétablis
 * au lot 8 : les trois réflexions d'export du lot 1 (repli `includeLocalFiles:
 * false`, refus de permission bloquant, plafond de taille §4.4) que la réécriture
 * du lot 2 n'avait pas reportées.
 *
 * Frontières (cf. docs/developpement.md §3) :
 * - `file-saver` mocké à la frontière navigateur ; le blob capturé est relu par
 *   le JSZip réel ;
 * - `blobToBase64` stubbée à la frontière d'environnement ; `base64ToBlob` réel ;
 * - `fetch` stubbé bruyamment — sauf là où le chemin distant/legacy exerce
 *   réellement la passerelle (fixture de `useCollectionImporter.test.tsx`) ;
 * - base Dexie réelle via le harnais ; écritures par les vrais repositories ;
 *   faute DB injectée par collision de ligne (aucun mock de Dexie) ;
 * - API File System stubbée AU BORD des deux côtés : la SOURCE se lit par le
 *   repli en mémoire de `getFile` (`useFSHandleStore`, poignée persistée
 *   inertée — lot 8 de `useRepository.test.tsx`), la DESTINATION est l'arbre
 *   en mémoire retourné par le stub de `window.showDirectoryPicker` (pattern
 *   d'écriture de `usePdfConverter.test.tsx` : `getDirectoryHandle` /
 *   `getFileHandle` → `createWritable` → `write`/`close`). Le stub REJETTE
 *   lui-même tout nom illégal (`/`, `\\`, `..`, vide) : un chemin brut de
 *   l'archive qui atteindrait l'API est une régression visible.
 */
import manifestFixture from '@/__tests__/manifest.json';
import { useTranslation as i18nTestStub } from '@/__tests__/react-i18next';
import { LegacyExportedCollection } from '@/data/models/collection/collection';
import { db } from '@/data/repositories/indexeddb/db';
import {
  getCollectionRepository,
  getSourceRepository,
  getTagRepository,
} from '@/data/repositories/indexeddb/dbFactory';
import { getFile } from '@/data/utils/canvas';
import {
  FIXTURE_CANVAS_IDS,
  makeCollection,
  makeCollectionElement,
  makeRemoteSource,
  makeTag,
  renderHookWithHarness,
  resetTestDbBeforeEach,
  seedCollection,
  seedRemoteSource,
} from '@/hooks/__tests__/harness';
import useProgressLogger from '@/hooks/ui/useLogger';
import { initializePluginRegistries } from '@/state/sagas/plugins/registry';
import { useFSHandleStore } from '@/state/zustand/useFSHandleStore';
import JSZip from 'jszip';
import { act, useCallback, useRef } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCollectionImporter } from '../useCollectionImporter';
import { ExportCollectionOptions, MAX_LOCAL_FILES_SIZE, useCollectionIO } from '../useCollectionIO';

// Le i18n de test rend la CLÉ NUE (frontière du stub `t`) : les messages sont
// assertés par leur clé, l'interpolation vérifiée à part.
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

// Réseau : tripwire par défaut (toute URL inattendue fait échouer le test) ;
// les parcours legacy/distants remplacent l'implémentation par la fixture.
const fetchMock = vi.fn<(input: RequestInfo | URL) => Promise<Response>>();
beforeAll(() => {
  vi.stubGlobal('fetch', fetchMock);
  // Le registre des plugins d'import (`fetchManifest → importer`) est peuplé
  // par `main.tsx` en production : le test « collections mixtes » l'exerce.
  initializePluginRegistries();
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
  useFSHandleStore.setState({ directoryHandles: [] });
  translateMock.mockClear();
});

const pickerHolder = window as unknown as { showDirectoryPicker?: unknown };
afterEach(() => {
  delete pickerHolder.showDirectoryPicker;
});

/* ------------------------------------------------------------------ */
/* Fabriques locales (miroir de `usePdfConverter` : 2 pages)            */
/* ------------------------------------------------------------------ */

const FOLDER_NAME = 'converted-document';
const MANIFEST_NAME = 'doc_manifest.json';
const SEEDED_TIMESTAMP = 1_762_000_000_000;
const LOCAL_CANVAS_IDS = [`${FOLDER_NAME}/doc_page_000.png`, `${FOLDER_NAME}/doc_page_001.png`];
const DESTINATION_NAME = 'destination';
const ZIP_JSON_NAME = 'Issue 4 locale.json';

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

const encoder = new TextEncoder();
const fixtureBytes = (name: string): Uint8Array => encoder.encode(FIXTURE_FILES.get(name));
const zipLocalPath = (sourceId: string, name: string): string =>
  `sources/${sourceId}/${FOLDER_NAME}/${name}`;

/**
 * Faux `FileSystemDirectoryHandle` de LA SOURCE (frontière File System Access,
 * cf. en-tête) : SEULES les méthodes consommées par `getFileFromHandle` côté
 * lecture — identique au lot 1. La poignée persistée en base est inertée
 * (fake-indexeddb ne clone pas les fonctions), la lecture effective passe par
 * le repli `useFSHandleStore`. `permission` simule le refus ; `sizes` surcharge
 * la taille DÉCLARÉE (`File.size`) de certains fichiers (test du plafond §4.4 —
 * les octets restent ceux de la fixture, le refus intervient avant écriture) ;
 * `readFailures` fait échouer l'ouverture des fichiers nommés (variante
 * « illisible » de l'échec bloquant §4.2).
 */
function makeStubDirectoryHandle(options?: {
  permission?: 'granted' | 'denied';
  sizes?: Record<string, number>;
  readFailures?: string[];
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
      if (options?.readFailures?.includes(fileName) === true) {
        throw Object.assign(new Error(`stub : fichier illisible ${fileName}`), {
          name: 'NotReadableError',
        });
      }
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

function installStubHandle(handle: ReturnType<typeof makeStubDirectoryHandle>) {
  useFSHandleStore.setState({
    directoryHandles: [handle as unknown as FileSystemDirectoryHandle],
  });
  return handle;
}

/** Source locale en base par le VRAI repository (aucune validation zod dans `add`). */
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
/* Faux système de fichiers de DESTINATION (stubbé au bord, cf. en-tête) */
/* ------------------------------------------------------------------ */

interface FsDirNode {
  name: string;
  dirs: Map<string, FsDirNode>;
  files: Map<string, Uint8Array>;
  handle: FakeDirectoryHandle;
  /** Crochet de faute à la frontière d'écriture (permission/quota simulés). */
  onWrite?: (directory: string, fileName: string) => void;
}

interface FakeDirectoryHandle {
  kind: 'directory';
  name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FakeDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<unknown>;
}

const notFound = (what: string): Error =>
  Object.assign(new Error(`NotFoundError: no such ${what}`), { name: 'NotFoundError' });

/** Garde du stub : un nom avec séparateur/traversée est une régression AMONT. */
function assertLegalName(raw: unknown): string {
  if (
    typeof raw !== 'string' ||
    raw === '' ||
    raw === '.' ||
    raw === '..' ||
    raw.includes('/') ||
    raw.includes('\\')
  ) {
    throw Object.assign(new Error(`TypeError: nom de fichier/dossier illégal : ${String(raw)}`), {
      name: 'TypeError',
    });
  }
  return raw;
}

function makeFakeDirNode(name: string, onWrite?: (d: string, f: string) => void): FsDirNode {
  const node: FsDirNode = { name, dirs: new Map(), files: new Map(), handle: undefined as never };
  if (onWrite !== undefined) node.onWrite = onWrite;
  // Comme une VRAIE instance de `FileSystemDirectoryHandle`, les méthodes sont
  // non énumérables (portées par le prototype) : le clone de structured-clone
  // (fake-indexeddb) ne voit que `{ kind, name }` — une méthode énumérable
  // lèverait `DataCloneError`, ce qui fidèlement documenterait un faux handle.
  const handle = { kind: 'directory' as const, name } as FakeDirectoryHandle;
  // Permission de lecture accordée par le picker `readwrite` : les lecteurs
  // (`canvas.getFileFromHandle`) interrogent le handle avant de lire.
  Object.defineProperty(handle, 'queryPermission', {
    value: async () => 'granted',
  });
  Object.defineProperty(handle, 'requestPermission', {
    value: async () => 'granted',
  });
  Object.defineProperty(handle, 'getDirectoryHandle', {
    value: async (childName: string, options?: { create?: boolean }) => {
      const clean = assertLegalName(childName);
      let child = node.dirs.get(clean);
      if (child === undefined) {
        if (options?.create !== true) throw notFound(`dossier ${clean}`);
        child = makeFakeDirNode(clean, node.onWrite);
        node.dirs.set(clean, child);
      }
      return child.handle;
    },
  });
  Object.defineProperty(handle, 'getFileHandle', {
    value: async (fileName: string, _options?: { create?: boolean }) => {
      const clean = assertLegalName(fileName);
      return {
        kind: 'file' as const,
        name: clean,
        getFile: async () => {
          const bytes = node.files.get(clean);
          if (bytes === undefined) throw notFound(`fichier ${clean}`);
          // jsdom 27 n'implémente pas `Blob.arrayBuffer` : le faux File rend une
          // COPIE à chaque lecture, comme un vrai File (usePdfConverter.test.tsx).
          return {
            name: clean,
            size: bytes.byteLength,
            arrayBuffer: async () => bytes.slice().buffer,
            text: async () => new TextDecoder().decode(bytes),
          };
        },
        createWritable: async () => {
          const chunks: Uint8Array[] = [];
          return {
            write: async (chunk: Uint8Array | string) => {
              node.onWrite?.(node.name, clean);
              chunks.push(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
            },
            close: async () => {
              const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
              const merged = new Uint8Array(total);
              let offset = 0;
              for (const chunk of chunks) {
                merged.set(chunk, offset);
                offset += chunk.byteLength;
              }
              node.files.set(clean, merged);
            },
          };
        },
      };
    },
  });
  node.handle = handle;
  return node;
}

const makeFakeTree = (): FsDirNode => makeFakeDirNode(DESTINATION_NAME);

/** Contenu textuel d'un fichier restauré dans `<destination>/<FOLDER_NAME>/`. */
function restoredText(tree: FsDirNode, fileName: string): string | undefined {
  const bytes = tree.dirs.get(FOLDER_NAME)?.files.get(fileName);
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
}

/** Installe la frontière picker ; `abort` simule l'annulation (Échap) du dossier. */
function stubDirectoryPicker(
  tree: FsDirNode,
  options?: { abort?: boolean; onWrite?: (directory: string, fileName: string) => void },
) {
  if (options?.onWrite !== undefined) tree.onWrite = options.onWrite;
  const showDirectoryPicker = vi.fn(async (pickerOptions?: { mode?: string }) => {
    expect(pickerOptions).toEqual({ mode: 'readwrite' });
    if (options?.abort === true) {
      throw Object.assign(new Error('user cancelled'), { name: 'AbortError' });
    }
    return tree.handle as unknown as FileSystemDirectoryHandle;
  });
  pickerHolder.showDirectoryPicker = showDirectoryPicker;
  return showDirectoryPicker;
}

/* ------------------------------------------------------------------ */
/* Outillage export → ZIP → import                                     */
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

const messagesSince = (rendered: ReturnType<typeof renderIOWithImporter>, since: number) =>
  rendered.result.current.logger.logs.slice(since).map((log) => log.message);

const messageTypesSince = (rendered: ReturnType<typeof renderIOWithImporter>, since: number) =>
  rendered.result.current.logger.logs
    .slice(since)
    .map((log) => [log.message, log.type] as [string, string]);

/** Export réel ; retourne le buffer ZIP tel que l'utilisateur le transporterait. */
async function exportZip(
  rendered: ReturnType<typeof renderIOWithImporter>,
  collectionIds: string[],
  options: ExportCollectionOptions = {},
): Promise<ArrayBuffer> {
  await act(async () => {
    await rendered.result.current.io.exportCollections(collectionIds, options);
  });
  expect(saveAsMock).toHaveBeenCalledTimes(1);
  const zip = await JSZip.loadAsync(saveAsMock.mock.calls[0][0]);
  return zip.generateAsync({ type: 'arraybuffer' });
}

/** Recharge un ZIP, modifie le JSON nommé, retire des entrées, régénère. */
async function editedZip(
  data: ArrayBuffer,
  jsonName: string,
  mutate: (body: Record<string, unknown>) => void,
  removeEntryPaths: string[] = [],
): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(data);
  const jsonEntry = zip.file(jsonName);
  if (jsonEntry === null) throw new Error(`entrée ${jsonName} absente du ZIP de test`);
  const body = JSON.parse(await jsonEntry.async('string')) as Record<string, unknown>;
  mutate(body);
  zip.file(jsonName, JSON.stringify(body));
  for (const path of removeEntryPaths) {
    zip.remove(path);
  }
  return zip.generateAsync({ type: 'arraybuffer' });
}

/** Accès au `localFile` TRANSFÉRÉ de la première source du corps exporté. */
function transferredLocalFile(body: Record<string, unknown>): Record<string, unknown> {
  const sources = body.sources as Record<string, unknown>[];
  const content = sources[0].content as Record<string, unknown>;
  return content.localFile as Record<string, unknown>;
}

/** Import du buffer via le pipeline ; rend l'index des logs d'avant-import. */
async function importZip(
  rendered: ReturnType<typeof renderIOWithImporter>,
  data: ArrayBuffer,
): Promise<number> {
  const mark = rendered.result.current.logger.logs.length;
  await act(async () => {
    await rendered.result.current.importer.importCollections(data);
  });
  return mark;
}

/** « Profil vierge » : vide tout ce que l'export a lu (comme la caractérisation). */
async function wipeLocalProfile(): Promise<void> {
  await db.collections.clear();
  await db.collectionContents.clear();
  await db.sources.clear();
  await db.sourceContents.clear();
  await db.storedBlobs.clear();
  await db.handles.clear();
  useFSHandleStore.setState({ directoryHandles: [] });
}

/* ------------------------------------------------------------------ */

describe('issue #4, lot 2 — round-trip v1 complet dans un profil vierge', () => {
  it("importe le ZIP : octets restaurés comparés à l'origine, ids de canevas intacts, poignée réelle restaurée", async () => {
    const { source, collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();

    const zip = await exportZip(rendered, [collection.id]);
    await wipeLocalProfile();
    const tree = makeFakeTree();
    const showDirectoryPicker = stubDirectoryPicker(tree);

    const mark = await importZip(rendered, zip);

    // Octets restaurés COMPARÉS à l'origine, sous `<destination>/<folderName>/…`
    // — jamais le dossier entier (plan §3).
    expect([...(tree.dirs.get(FOLDER_NAME)?.files.keys() ?? [])].sort()).toEqual(
      [...FIXTURE_FILES.keys()].sort(),
    );
    for (const [name, bytes] of FIXTURE_FILES) {
      expect(restoredText(tree, name)).toBe(bytes);
    }
    expect(showDirectoryPicker).toHaveBeenCalledTimes(1);

    // Collection recréée telle quelle : ids et canevas INTACTS (§3).
    const imported = await getCollectionRepository().getById(collection.id);
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.value.name).toBe(collection.name);
      expect(imported.value.content).toEqual(collection.content);
    }

    // Source locale restaurée avec sa NOUVELLE POIGNÉE RÉELLE dans le content
    // PERSISTÉ (schéma persisté inchangé). fake-indexeddb inertant les
    // fonctions du clone, l'identité de la poignée est vérifiée via le store.
    const storedSource = await db.sources.get(source.id);
    expect(storedSource?.name).toBe('Document local de test');
    expect(storedSource?.type).toBe('local');
    expect(storedSource?.pageCount).toBe(LOCAL_CANVAS_IDS.length);
    const storedContent = await db.sourceContents.get(source.id);
    if (storedContent?.type !== 'local') throw new Error('content local attendu en base');
    expect(storedContent.localFile.folderName).toBe(FOLDER_NAME);
    expect(storedContent.localFile.manifestName).toBe(MANIFEST_NAME);
    expect(storedContent.localFile.timestamp).toBe(SEEDED_TIMESTAMP);
    expect(
      (storedContent.localFile.outputDirectoryHandle as { kind?: string; name?: string }).name,
    ).toBe(FOLDER_NAME);
    // Les ids de canevas voyagent intacts : annotations, workers et modèles se
    // rattachent sans aucune réécriture (§3).
    expect(
      (storedContent.manifest as unknown as { items: { id: string }[] }).items.map(
        (item) => item.id,
      ),
    ).toEqual(LOCAL_CANVAS_IDS);

    // La poignée restaurée EST le sous-dossier de l'arbre de destination
    // (identité via le store de poignées) et rejoint la table persistée.
    const restoredHandle = useFSHandleStore.getState().getDirectoryHandle(FOLDER_NAME);
    expect(restoredHandle).toBeDefined();
    expect(restoredHandle).toBe(tree.dirs.get(FOLDER_NAME)?.handle);
    const persistedHandle = await db.handles.get(FOLDER_NAME);
    expect((persistedHandle?.handle as unknown as { name?: string }).name).toBe(FOLDER_NAME);

    // Vignette restaurée par la voie réelle base64 → blob.
    expect((await getSourceRepository().getBlob(source.thumbnailBlobId)).ok).toBe(true);

    // Bilan (§5.6) : séquence propre, aucun avertissement, statut `done`.
    expect(messagesSince(rendered, mark)).toEqual([
      'log_starting_import_zip',
      'log_importing_collection_from_file',
      'log_fetching_manifest',
      'log_importing_sources',
      'log_collection_created',
      'log_local_files_restored',
      'log_source_imported',
      'log_collection_imported_success',
    ]);
    expect(lastTOptions('log_local_files_restored')).toEqual({
      count: FIXTURE_FILES.size,
      folder: DESTINATION_NAME,
    });
    expect(lastTOptions('log_source_imported')).toEqual({
      sourceId: source.id,
      collectionId: collection.id,
    });
    expect(errorLogs(rendered)).toEqual([]);
    expect(rendered.result.current.logger.status).toBe('done');
    expect(fetchMock).not.toHaveBeenCalled();

    rendered.unmount();
  });

  it('relit les pages restaurées par le chemin de lecture des canevas (repli en mémoire, octets comparés)', async () => {
    const { collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, [collection.id]);
    await wipeLocalProfile();
    stubDirectoryPicker(makeFakeTree());
    await importZip(rendered, zip);

    // La voie de production (poignée réelle du content) est couverte aux lots
    // 5–6 (E2E OPFS). Ici la poignée clonée en base est inertée par fake-indexeddb :
    // la lecture effectuelle passe par le repli `useFSHandleStore`, posé à
    // l'import — même contrat d'octets pour les canevas.
    const inertHandle = {} as FileSystemDirectoryHandle;
    for (const [name, bytes] of FIXTURE_FILES) {
      const file = await getFile(`${FOLDER_NAME}/${name}`, inertHandle);
      expect(await file.text()).toBe(bytes);
    }
    rendered.unmount();
  });

  it('ZIP v1 purement distant : import par la voie v1, sans phase octets ni picker', async () => {
    const remote = await seedRemoteSource(makeRemoteSource({ name: 'Source distante v1' }));
    await seedCollection(
      makeCollection({
        id: 'issue4-remote',
        name: 'Issue 4 distante',
        content: [
          makeCollectionElement({
            canvasId: FIXTURE_CANVAS_IDS[0],
            sourceId: remote.id,
            manifestId: undefined,
          }),
        ],
      }),
    );
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, ['issue4-remote']);
    await wipeLocalProfile();
    const showDirectoryPicker = stubDirectoryPicker(makeFakeTree());

    const mark = await importZip(rendered, zip);

    expect(showDirectoryPicker).not.toHaveBeenCalled();
    expect((await getCollectionRepository().getById('issue4-remote')).ok).toBe(true);
    expect((await getSourceRepository().getById(remote.id)).ok).toBe(true);
    expect(messagesSince(rendered, mark)).toEqual([
      'log_starting_import_zip',
      'log_importing_collection_from_file',
      'log_importing_sources',
      'log_collection_created',
      'log_source_imported',
      'log_collection_imported_success',
    ]);
    expect(errorLogs(rendered)).toEqual([]);
    expect(rendered.result.current.logger.status).toBe('done');
    rendered.unmount();
  });
});

describe('issue #4, lot 2 — validation et assainissement avant écriture (plan §5.1, §5.5)', () => {
  it('partiel déclaré (§4.3) : fichier référencé retiré de files[] → succès, avertissement nommant le canevas absent', async () => {
    const { source, collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, [collection.id]);
    const partial = await editedZip(
      zip,
      ZIP_JSON_NAME,
      (body) => {
        const localFile = transferredLocalFile(body);
        localFile.files = (localFile.files as { path: string }[]).filter(
          (file) => file.path !== 'doc_page_001.png',
        );
      },
      [zipLocalPath(source.id, 'doc_page_001.png')],
    );
    await wipeLocalProfile();
    const tree = makeFakeTree();
    stubDirectoryPicker(tree);

    const mark = await importZip(rendered, partial);

    // Un partiel déclaré n'EST JAMAIS un échec (§4.3) : import complet.
    expect((await getCollectionRepository().getById(collection.id)).ok).toBe(true);
    expect((await getSourceRepository().getById(source.id)).ok).toBe(true);
    expect(restoredText(tree, 'doc_page_000.png')).toBe(FIXTURE_FILES.get('doc_page_000.png'));
    expect(restoredText(tree, 'doc_page_001.png')).toBeUndefined();
    expect(restoredText(tree, MANIFEST_NAME)).toBe(FIXTURE_FILES.get(MANIFEST_NAME));

    const since = messageTypesSince(rendered, mark);
    expect(since).toContainEqual(['warning_import_local_partial', 'warning']);
    expect(lastTOptions('warning_import_local_partial')).toEqual({
      sourceId: source.id,
      canvases: `${FOLDER_NAME}/doc_page_001.png`,
    });
    expect(since.filter(([, type]) => type === 'error')).toEqual([]);
    expect(rendered.result.current.logger.status).toBe('done');
    rendered.unmount();
  });

  it('files[] en défaut : entrée annoncée absente du ZIP → échec AVANT écriture, rien en base, statut error', async () => {
    const { source, collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, [collection.id]);
    const broken = await editedZip(zip, ZIP_JSON_NAME, () => {}, [
      zipLocalPath(source.id, 'doc_page_000.png'),
    ]);
    await wipeLocalProfile();
    const tree = makeFakeTree();
    const showDirectoryPicker = stubDirectoryPicker(tree);

    const mark = await importZip(rendered, broken);

    // Validation de présence AVANT toute écriture (§5.5).
    expect(showDirectoryPicker).not.toHaveBeenCalled();
    expect(tree.dirs.size).toBe(0);
    expect((await getCollectionRepository().getById(collection.id)).ok).toBe(false);
    expect((await getSourceRepository().getById(source.id)).ok).toBe(false);
    expect(messagesSince(rendered, mark)).toContain('error_import_local_missing_file');
    expect(lastTOptions('error_import_local_missing_file')).toEqual({
      sourceId: source.id,
      file: `${FOLDER_NAME}/doc_page_000.png`,
    });
    expect(errorLogs(rendered)).toEqual(['error_import_local_missing_file']);
    expect(rendered.result.current.logger.status).toBe('error');
    rendered.unmount();
  });

  describe('zip-slip (§5.5) : chemins malveillants rejetés, AUCUNE écriture', () => {
    it('folderName traversant (../evil)', async () => {
      const { source, collection } = await seedLocalRoundTrip();
      installStubHandle(makeStubDirectoryHandle());
      const rendered = renderIOWithImporter();
      const zip = await exportZip(rendered, [collection.id]);
      const evil = await editedZip(zip, ZIP_JSON_NAME, (body) => {
        transferredLocalFile(body).folderName = '../evil';
      });
      await wipeLocalProfile();
      const tree = makeFakeTree();
      const showDirectoryPicker = stubDirectoryPicker(tree);

      await importZip(rendered, evil);

      expect(showDirectoryPicker).not.toHaveBeenCalled();
      expect(tree.dirs.size).toBe(0);
      expect(tree.files.size).toBe(0);
      expect((await getCollectionRepository().getById(collection.id)).ok).toBe(false);
      expect((await getSourceRepository().getById(source.id)).ok).toBe(false);
      expect(errorLogs(rendered)).toEqual(['error_import_local_unsafe_path']);
      expect(lastTOptions('error_import_local_unsafe_path')).toEqual({
        sourceId: source.id,
        path: '../evil',
      });
      expect(rendered.result.current.logger.status).toBe('error');
      rendered.unmount();
    });

    it('nom de fichier avec séparateur (pages/doc_page_000.png)', async () => {
      const { collection } = await seedLocalRoundTrip();
      installStubHandle(makeStubDirectoryHandle());
      const rendered = renderIOWithImporter();
      const zip = await exportZip(rendered, [collection.id]);
      const evil = await editedZip(zip, ZIP_JSON_NAME, (body) => {
        const localFile = transferredLocalFile(body);
        localFile.files = [
          { path: 'pages/doc_page_000.png', size: 10 },
          ...(localFile.files as { path: string; size: number }[]).slice(1),
        ];
      });
      await wipeLocalProfile();
      const tree = makeFakeTree();
      stubDirectoryPicker(tree);

      await importZip(rendered, evil);

      expect(tree.dirs.size).toBe(0);
      expect((await getCollectionRepository().getById(collection.id)).ok).toBe(false);
      expect(errorLogs(rendered)).toEqual(['error_import_local_unsafe_path']);
      expect(rendered.result.current.logger.status).toBe('error');
      rendered.unmount();
    });

    it('folderName absolu (/etc/cron.d)', async () => {
      const { collection } = await seedLocalRoundTrip();
      installStubHandle(makeStubDirectoryHandle());
      const rendered = renderIOWithImporter();
      const zip = await exportZip(rendered, [collection.id]);
      const evil = await editedZip(zip, ZIP_JSON_NAME, (body) => {
        transferredLocalFile(body).folderName = '/etc/cron.d';
      });
      await wipeLocalProfile();
      const tree = makeFakeTree();
      stubDirectoryPicker(tree);

      await importZip(rendered, evil);

      expect(tree.dirs.size).toBe(0);
      expect(tree.files.size).toBe(0);
      expect((await getCollectionRepository().getById(collection.id)).ok).toBe(false);
      expect(errorLogs(rendered)).toEqual(['error_import_local_unsafe_path']);
      rendered.unmount();
    });
  });

  it("version d'archive inconnue (formatVersion > 1) : échec déclaré, rien n'est écrit", async () => {
    const { source, collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, [collection.id]);
    const future = await editedZip(zip, ZIP_JSON_NAME, (body) => {
      body.formatVersion = 2;
    });
    await wipeLocalProfile();
    const tree = makeFakeTree();
    stubDirectoryPicker(tree);

    const mark = await importZip(rendered, future);

    expect(messagesSince(rendered, mark)).toContain('error_import_format_unsupported');
    expect(lastTOptions('error_import_format_unsupported')).toEqual({
      file: ZIP_JSON_NAME,
      version: 2,
    });
    expect((await getCollectionRepository().getById(collection.id)).ok).toBe(false);
    expect((await getSourceRepository().getById(source.id)).ok).toBe(false);
    expect(tree.dirs.size).toBe(0);
    expect(rendered.result.current.logger.status).toBe('error');
    rendered.unmount();
  });
});

describe('issue #4, lot 2 — collisions (plan §5.3–5.4)', () => {
  it('écrase les fichiers présents et signale au bilan ceux de contenu DIFFÉRENT', async () => {
    const { collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, [collection.id]);
    await wipeLocalProfile();

    // Destination déjà peuplée : un homonyme de contenu DIFFÉRENT, un identique
    // (fusion dans le sous-dossier homonyme — §5.3).
    const tree = makeFakeTree();
    const existing = makeFakeDirNode(FOLDER_NAME);
    existing.files.set('doc_page_000.png', encoder.encode('PUSIEN — ancien contenu'));
    existing.files.set('doc_page_001.png', fixtureBytes('doc_page_001.png'));
    tree.dirs.set(FOLDER_NAME, existing);
    stubDirectoryPicker(tree);

    const mark = await importZip(rendered, zip);

    // Écrasement systématique : l'octet importé gagne (artefact de conversion, §5.4).
    expect(restoredText(tree, 'doc_page_000.png')).toBe(FIXTURE_FILES.get('doc_page_000.png'));
    expect(restoredText(tree, 'doc_page_001.png')).toBe(FIXTURE_FILES.get('doc_page_001.png'));
    expect(restoredText(tree, MANIFEST_NAME)).toBe(FIXTURE_FILES.get(MANIFEST_NAME));

    const since = messageTypesSince(rendered, mark);
    expect(since).toContainEqual(['log_local_files_restored', 'success']);
    expect(since).toContainEqual(['warning_import_local_files_overwritten', 'warning']);
    expect(lastTOptions('warning_import_local_files_overwritten')).toEqual({
      count: 1,
      folder: DESTINATION_NAME,
    });
    expect(since.filter(([, type]) => type === 'error')).toEqual([]);
    expect(rendered.result.current.logger.status).toBe('done');
    rendered.unmount();
  });

  it("collision d'id de source cohérente : réutilisation SANS picker, sans écriture disque, sans réécriture en base", async () => {
    const { source, collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, [collection.id]);

    // « Toutes les sources locales existent déjà en base » : seuls les lignes
    // collection disparaissent — la règle dérivée §5.3 interdit le picker.
    await db.collections.clear();
    await db.collectionContents.clear();

    const tree = makeFakeTree();
    const showDirectoryPicker = stubDirectoryPicker(tree);

    const mark = await importZip(rendered, zip);

    expect(showDirectoryPicker).not.toHaveBeenCalled();
    expect(tree.dirs.size).toBe(0);
    expect(await db.handles.count()).toBe(0);
    expect((await getCollectionRepository().getById(collection.id)).ok).toBe(true);
    expect(await db.sourceContents.count()).toBe(1);
    // Le content d'origine (poignée d'origine) n'est PAS réécrit (§5.4).
    const storedContent = await db.sourceContents.get(source.id);
    if (storedContent?.type !== 'local') throw new Error('content local attendu');
    expect(storedContent.localFile.folderName).toBe(FOLDER_NAME);

    const since = messageTypesSince(rendered, mark);
    expect(since).toContainEqual(['warning_import_source_reused', 'warning']);
    expect(lastTOptions('warning_import_source_reused')).toEqual({
      sourceId: source.id,
      collectionId: collection.id,
    });
    expect(since.filter(([, type]) => type === 'error')).toEqual([]);
    expect(rendered.result.current.logger.status).toBe('done');
    rendered.unmount();
  });

  it("collision d'id de source INCOHÉRENTE (nom divergent) : échec déclaré, aucune écriture, source intacte", async () => {
    const { source, collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, [collection.id]);
    // La même source, renommée dans l'archive : le contrôle name/type/pageCount
    // (§5.4) refuse de trancher — échec déclaré, jamais une réécriture.
    const conflicting = await editedZip(zip, ZIP_JSON_NAME, (body) => {
      (body.sources as Record<string, unknown>[])[0].name = 'Document détourné';
    });
    await db.collections.clear();
    await db.collectionContents.clear();

    const tree = makeFakeTree();
    const showDirectoryPicker = stubDirectoryPicker(tree);
    await importZip(rendered, conflicting);

    expect(showDirectoryPicker).not.toHaveBeenCalled();
    expect(tree.dirs.size).toBe(0);
    expect(errorLogs(rendered)).toEqual(['error_import_source_conflict']);
    expect(lastTOptions('error_import_source_conflict')).toEqual({
      sourceId: source.id,
      collectionId: collection.id,
    });
    expect((await getCollectionRepository().getById(collection.id)).ok).toBe(false);
    expect((await db.sources.get(source.id))?.name).toBe('Document local de test');
    expect(rendered.result.current.logger.status).toBe('error');
    rendered.unmount();
  });
});

describe('issue #4, lot 2 — tout-ou-rien et échecs propres (plan §5.5)', () => {
  it('picker annulé : échec propre — rien en base, rien sur disque, statut error', async () => {
    const { source, collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, [collection.id]);
    await wipeLocalProfile();
    const tree = makeFakeTree();
    stubDirectoryPicker(tree, { abort: true });

    const mark = await importZip(rendered, zip);

    expect(messagesSince(rendered, mark)).toContain('error_import_local_picker_denied');
    expect(lastTOptions('error_import_local_picker_denied')).toEqual({ name: collection.name });
    expect(tree.dirs.size).toBe(0);
    expect((await getCollectionRepository().getById(collection.id)).ok).toBe(false);
    expect((await getSourceRepository().getById(source.id)).ok).toBe(false);
    expect(rendered.result.current.logger.status).toBe('error');
    rendered.unmount();
  });

  it("écriture refusée en cours de route : fichiers laissés en place, AUCUNE ligne en base, bilan d'échec nommant le dossier", async () => {
    const { source, collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, [collection.id]);
    await wipeLocalProfile();
    const tree = makeFakeTree();
    // La faute frappe la DEUXIÈME écriture : la première est déjà posée.
    stubDirectoryPicker(tree, {
      onWrite: (directory, fileName) => {
        if (directory === FOLDER_NAME && fileName === 'doc_page_001.png') {
          throw Object.assign(new Error('permission denied'), { name: 'NotAllowedError' });
        }
      },
    });

    const mark = await importZip(rendered, zip);

    // Jamais de suppression des données de l'utilisateur : le fichier posé
    // RESTE ; la base, elle, ne porte aucune ligne de cette collection (§5.5).
    expect(restoredText(tree, 'doc_page_000.png')).toBe(FIXTURE_FILES.get('doc_page_000.png'));
    expect((await getCollectionRepository().getById(collection.id)).ok).toBe(false);
    expect((await getSourceRepository().getById(source.id)).ok).toBe(false);
    expect(await db.handles.count()).toBe(0);
    expect(errorLogs(rendered)).toEqual(['error_import_local_write_failed']);
    expect(lastTOptions('error_import_local_write_failed')).toEqual({
      name: collection.name,
      folder: DESTINATION_NAME,
      error: expect.stringContaining('permission denied') as string,
    });
    expect(messagesSince(rendered, mark)).not.toContain('log_collection_imported_success');
    expect(rendered.result.current.logger.status).toBe('error');
    rendered.unmount();
  });

  it("échec DB après écriture disque : transaction annulée, rien n'est importé, rapport nommant le dossier", async () => {
    const { source, collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, [collection.id]);
    await wipeLocalProfile();

    // Faute dans la phase base SANS mock de Dexie : la vignette de la source
    // est PRÉ-POSÉE (id de blob déjà pris) — `restoreForImport` échoue en
    // contrainte APRÈS l'ajout de la collection, dans la transaction unique.
    await db.storedBlobs.add({
      id: source.thumbnailBlobId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      blob: new Blob(['collision de vignette']),
    });
    const tree = makeFakeTree();
    stubDirectoryPicker(tree);

    const mark = await importZip(rendered, zip);

    // Disque laissé en place, base entièrement annulée (§5.5).
    expect([...(tree.dirs.get(FOLDER_NAME)?.files.keys() ?? [])].sort()).toEqual(
      [...FIXTURE_FILES.keys()].sort(),
    );
    expect((await getCollectionRepository().getById(collection.id)).ok).toBe(false);
    expect((await getSourceRepository().getById(source.id)).ok).toBe(false);
    expect((await db.sourceContents.get(source.id))?.id).toBeUndefined();
    expect(errorLogs(rendered)).toEqual(['error_import_local_db_failed']);
    expect(lastTOptions('error_import_local_db_failed')).toEqual({
      name: collection.name,
      folder: DESTINATION_NAME,
      error: expect.any(String) as string,
    });
    expect(messagesSince(rendered, mark)).not.toContain('log_collection_created');
    expect(rendered.result.current.logger.status).toBe('error');
    rendered.unmount();
  });

  it('collection déjà présente en base (v1) : échec déclaré, aucune écriture — la branche morte du v0 est réévaluée (§5.6)', async () => {
    const { collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, [collection.id]);
    // La collection et sa source restent en base : seul l'id de la COLLECTION
    // se heurte au réimport.
    const tree = makeFakeTree();
    const showDirectoryPicker = stubDirectoryPicker(tree);

    const mark = await importZip(rendered, zip);

    expect(showDirectoryPicker).not.toHaveBeenCalled();
    expect(tree.dirs.size).toBe(0);
    expect(errorLogs(rendered)).toEqual(['error_import_collection_already_exists']);
    expect(messagesSince(rendered, mark)).toContain('error_import_collection_already_exists');
    expect(rendered.result.current.logger.status).toBe('error');
    rendered.unmount();
  });
});

describe('issue #4, lot 2 — archive v0 à source locale (plan §5.2)', () => {
  it("source locale sans octets (v0) : échec PAR SOURCE nommant le dossier attendu, rien n'est écrit", async () => {
    const { source, collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zip = await exportZip(rendered, [collection.id]);

    // Retour à la forme d'un ANCIEN export : pas de formatVersion, poignée
    // sérialisée `{}` (aucune propriété énumérable), zéro octet dans l'archive.
    const v0 = await editedZip(
      zip,
      ZIP_JSON_NAME,
      (body) => {
        delete body.formatVersion;
        const localFile = transferredLocalFile(body);
        const content = (body.sources as Record<string, unknown>[])[0].content as Record<
          string,
          unknown
        >;
        body.sources = [
          {
            ...(body.sources as Record<string, unknown>[])[0],
            content: {
              ...content,
              localFile: {
                outputDirectoryHandle: {},
                timestamp: localFile.timestamp,
                manifestName: localFile.manifestName,
                folderName: localFile.folderName,
              },
            },
          },
        ];
      },
      [...FIXTURE_FILES.keys()].map((name) => zipLocalPath(source.id, name)),
    );
    await wipeLocalProfile();
    const tree = makeFakeTree();
    const showDirectoryPicker = stubDirectoryPicker(tree);

    const mark = await importZip(rendered, v0);

    // Le faux succès caractérisé est mort : message dédié NOMMANT LE DOSSIER,
    // aucune écriture, statut cohérent, et AUCUN picker (rien à écrire).
    expect(showDirectoryPicker).not.toHaveBeenCalled();
    expect(tree.dirs.size).toBe(0);
    expect((await getCollectionRepository().getById(collection.id)).ok).toBe(false);
    expect((await getSourceRepository().getById(source.id)).ok).toBe(false);
    expect(messagesSince(rendered, mark)).toContain('error_import_local_legacy');
    expect(lastTOptions('error_import_local_legacy')).toEqual({
      sourceId: source.id,
      folder: FOLDER_NAME,
    });
    expect(errorLogs(rendered)).toEqual(['error_import_local_legacy', 'error_import_collection']);
    expect(rendered.result.current.logger.status).toBe('error');
    rendered.unmount();
  });
});

describe('issue #4, lot 2 — collections mixtes dans un même ZIP', () => {
  it('v1 locale + v0 distante + legacy : un seul picker (la voie v1), trois imports distincts, statut done', async () => {
    const FIXED_DATE = '2026-01-01T00:00:00.000Z';

    // 1) Collection locale v1 — export réel.
    const { source, collection: localCollection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();
    const zipV1 = await JSZip.loadAsync(await exportZip(rendered, [localCollection.id]));

    // 2) Collection distante v0 — export réel puis retrait du formatVersion.
    const remote = await seedRemoteSource(makeRemoteSource({ name: 'Source distante mixte' }));
    await seedCollection(
      makeCollection({
        id: 'mixte-remote',
        name: 'Mixte distante',
        content: [
          makeCollectionElement({
            canvasId: FIXTURE_CANVAS_IDS[0],
            sourceId: remote.id,
            manifestId: undefined,
          }),
        ],
      }),
    );
    saveAsMock.mockClear();
    const zipRemote = await JSZip.loadAsync(await exportZip(rendered, ['mixte-remote']));
    const remoteBody = JSON.parse(
      await (zipRemote.file('Mixte distante.json') as JSZip.JSZipObject).async('string'),
    ) as Record<string, unknown>;
    delete remoteBody.formatVersion;

    // 3) Collection legacy — sans `sources`, content par manifestId.
    const legacyBody: LegacyExportedCollection = {
      collection: {
        id: 'mixte-legacy',
        name: 'Mixte legacy',
        tags: [],
        contentSize: 1,
        createdAt: FIXED_DATE,
        updatedAt: FIXED_DATE,
        content: [
          {
            canvasId: manifestFixture.items[0].id,
            position: 1,
            manifestId: manifestFixture.id,
          },
        ],
      },
      tags: [makeTag({ id: 'tag-mixte' })],
    };

    // Frontière réseau : la fixture répond pour le legacy (pattern
    // `useCollectionImporter.test.tsx`).
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('.thumbnail')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          blob: async () => new Blob(['vignette de test']),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => structuredClone(manifestFixture),
      } as unknown as Response;
    });

    // ZIP unique : JSON + octets de la v1, puis les deux JSON du reste.
    const merged = new JSZip();
    for (const [name, entry] of Object.entries(zipV1.files)) {
      if (!entry.dir) merged.file(name, await entry.async('uint8array'));
    }
    merged.file('Mixte distante.json', JSON.stringify(remoteBody));
    merged.file('Mixte legacy.json', JSON.stringify(legacyBody));

    await wipeLocalProfile();
    const tree = makeFakeTree();
    const showDirectoryPicker = stubDirectoryPicker(tree);
    const mark = rendered.result.current.logger.logs.length;
    await act(async () => {
      await rendered.result.current.importer.importCollections(
        await merged.generateAsync({ type: 'arraybuffer' }),
      );
    });

    // Le picker ne s'ouvre QUE pour la voie v1 avec octets à écrire.
    expect(showDirectoryPicker).toHaveBeenCalledTimes(1);
    expect([...(tree.dirs.get(FOLDER_NAME)?.files.keys() ?? [])].sort()).toEqual(
      [...FIXTURE_FILES.keys()].sort(),
    );

    expect((await getCollectionRepository().getById(localCollection.id)).ok).toBe(true);
    expect((await getCollectionRepository().getById('mixte-remote')).ok).toBe(true);
    expect((await getCollectionRepository().getById('mixte-legacy')).ok).toBe(true);
    expect((await getSourceRepository().getById(source.id)).ok).toBe(true);
    expect(await getTagRepository().getByIds(['tag-mixte'])).toHaveLength(1);

    const messages = messagesSince(rendered, mark);
    expect(messages).toContain('log_local_files_restored'); // voie v1
    expect(messages).toContain('log_legacy_collection_detected'); // legacy (§5.2 : le chemin actuel survit)
    expect(messages.filter((m) => m === 'log_collection_imported_success')).toHaveLength(3);
    expect(errorLogs(rendered)).toEqual([]);
    expect(rendered.result.current.logger.status).toBe('done');
    rendered.unmount();
  });
});

describe('issue #4, lot 4 — partiel déclaré produit par l’export réel (plan §4.3)', () => {
  /** Taille UTF-8 des octets fixture, telle que la lit le stub de `getFile`. */
  const byteLength = (name: string): number => new File([FIXTURE_FILES.get(name) ?? ''], name).size;

  it('sélection partielle honorée : files[] et binaires limités au retenu, le décoché ni lu ni compté ; import en avertissement', async () => {
    const { source, collection } = await seedLocalRoundTrip();
    const handle = installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();

    // Carte de sélection façon dialogue du lot 3 : chemins relatifs au dossier.
    const zip = await exportZip(rendered, [collection.id], {
      localFilesSelection: { [source.id]: ['doc_page_000.png', MANIFEST_NAME] },
    });

    const loaded = await JSZip.loadAsync(zip);
    const entries = Object.keys(loaded.files)
      .filter((name) => !loaded.files[name].dir)
      .sort();
    expect(entries).toEqual(
      [
        zipLocalPath(source.id, 'doc_page_000.png'),
        zipLocalPath(source.id, MANIFEST_NAME),
        ZIP_JSON_NAME,
      ].sort(),
    );
    const body = JSON.parse(
      await (loaded.file(ZIP_JSON_NAME) as JSZip.JSZipObject).async('string'),
    ) as Record<string, unknown>;
    expect(body.formatVersion).toBe(1);
    // `files[]` = sous-ensemble coché, dans l'ordre de l'inventaire référencé.
    expect(transferredLocalFile(body).files).toEqual([
      { path: 'doc_page_000.png', size: byteLength('doc_page_000.png') },
      { path: MANIFEST_NAME, size: byteLength(MANIFEST_NAME) },
    ]);
    // Le fichier décoché n'est JAMAIS ouvert (pas de lecture, pas de plafond).
    expect(handle.getFileHandle.mock.calls.map(([name]) => name)).not.toContain('doc_page_001.png');

    // Round-trip dans un profil vierge : partiel déclaré = avertissement, jamais
    // échec (§4.3), canevas absent nommé.
    await wipeLocalProfile();
    const tree = makeFakeTree();
    stubDirectoryPicker(tree);
    const mark = await importZip(rendered, zip);

    expect((await getCollectionRepository().getById(collection.id)).ok).toBe(true);
    expect((await getSourceRepository().getById(source.id)).ok).toBe(true);
    expect(restoredText(tree, 'doc_page_000.png')).toBe(FIXTURE_FILES.get('doc_page_000.png'));
    expect(restoredText(tree, 'doc_page_001.png')).toBeUndefined();
    const since = messageTypesSince(rendered, mark);
    expect(since).toContainEqual(['warning_import_local_partial', 'warning']);
    expect(lastTOptions('warning_import_local_partial')).toEqual({
      sourceId: source.id,
      canvases: `${FOLDER_NAME}/doc_page_001.png`,
    });
    expect(since.filter(([, type]) => type === 'error')).toEqual([]);
    expect(rendered.result.current.logger.status).toBe('done');
    rendered.unmount();
  });

  it('tout décoché pour la source : ZIP sans aucune binaire, files[] vide ; import restaurable avec avertissement (écart lot 2, pas de reliaison)', async () => {
    const { source, collection } = await seedLocalRoundTrip();
    const handle = installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();

    const zip = await exportZip(rendered, [collection.id], {
      localFilesSelection: { [source.id]: [] },
    });

    const loaded = await JSZip.loadAsync(zip);
    expect(Object.keys(loaded.files).filter((name) => !loaded.files[name].dir)).toEqual([
      ZIP_JSON_NAME,
    ]);
    const body = JSON.parse(
      await (loaded.file(ZIP_JSON_NAME) as JSZip.JSZipObject).async('string'),
    ) as Record<string, unknown>;
    expect(body.formatVersion).toBe(1);
    expect(transferredLocalFile(body).files).toEqual([]);
    expect(handle.getFileHandle).not.toHaveBeenCalled();

    await wipeLocalProfile();
    const tree = makeFakeTree();
    // Écart lot 2 : source à restaurer sans octets → picker pour créer le
    // sous-dossier et donner une poignée réelle ; rien n'est écrit dessus.
    const showDirectoryPicker = stubDirectoryPicker(tree);
    const mark = await importZip(rendered, zip);

    expect(showDirectoryPicker).toHaveBeenCalledTimes(1);
    expect(tree.dirs.get(FOLDER_NAME)?.files.size ?? 0).toBe(0);
    expect((await getCollectionRepository().getById(collection.id)).ok).toBe(true);
    expect((await getSourceRepository().getById(source.id)).ok).toBe(true);
    const since = messageTypesSince(rendered, mark);
    expect(since).toContainEqual(['warning_import_local_partial', 'warning']);
    expect(since.filter(([, type]) => type === 'error')).toEqual([]);
    expect(rendered.result.current.logger.status).toBe('done');
    rendered.unmount();
  });

  it('carte définie mais source absente de la carte = tout référencé (comportement du lot 1 intact)', async () => {
    const { source, collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();

    const zip = await exportZip(rendered, [collection.id], {
      localFilesSelection: { 'source-inconnue-de-la-carte': ['jamais-embarque.png'] },
    });

    const loaded = await JSZip.loadAsync(zip);
    const body = JSON.parse(
      await (loaded.file(ZIP_JSON_NAME) as JSZip.JSZipObject).async('string'),
    ) as Record<string, unknown>;
    expect(
      (transferredLocalFile(body).files as { path: string }[]).map((file) => file.path),
    ).toEqual(['doc_page_000.png', 'doc_page_001.png', MANIFEST_NAME]);
    expect(
      Object.keys(loaded.files)
        .filter((name) => !loaded.files[name].dir)
        .sort(),
    ).toEqual(
      [...FIXTURE_FILES.keys()]
        .map((name) => zipLocalPath(source.id, name))
        .concat(ZIP_JSON_NAME)
        .sort(),
    );
    rendered.unmount();
  });
});

/* ------------------------------------------------------------------ */
/* Issue #4, lot 1 — réflexions du comportement d'export côté hook. Ces */
/* trois garde-fous étaient dans la caractérisation inversée du lot 1 et*/
/* n'ont pas été reportés lors de la réécriture en round-trip du lot 2 ;*/
/* le lot 8 les rétablit (exigés par la matrice du plan §7 : repli,    */
/* permission refusée, plafond de taille).                              */
/* ------------------------------------------------------------------ */

describe("issue #4, lot 1 — réflexions du comportement d'export côté hook (rétablis au lot 8)", () => {
  /** Entrées NON-directory du ZIP (JSZip matérialise les dossiers intermédiaires). */
  async function zipEntries(data: Blob | ArrayBuffer): Promise<string[]> {
    const zip = await JSZip.loadAsync(data);
    return Object.keys(zip.files)
      .filter((name) => !zip.files[name].dir)
      .sort();
  }

  it('repli includeLocalFiles: false : ZIP sur la forme historique (JSON seul, files[] vide), avertissement loggé', async () => {
    const { collection } = await seedLocalRoundTrip();
    const handle = installStubHandle(makeStubDirectoryHandle());
    const rendered = renderIOWithImporter();

    const zip = await exportZip(rendered, [collection.id], { includeLocalFiles: false });

    // Forme historique du ZIP v0 : une seule entrée JSON, AUCUN octet local,
    // et aucune lecture de fichier tentée.
    expect(await zipEntries(zip)).toEqual([ZIP_JSON_NAME]);
    expect(handle.getFileHandle).not.toHaveBeenCalled();

    // `formatVersion` est CONSERVÉ ; la source locale voyage en forme
    // transférée sans embarqué (`files: []`), jamais avec une poignée sérialisée.
    const loaded = await JSZip.loadAsync(zip);
    const body = JSON.parse(
      await (loaded.file(ZIP_JSON_NAME) as JSZip.JSZipObject).async('string'),
    ) as Record<string, unknown>;
    expect(body.formatVersion).toBe(1);
    const localFile = transferredLocalFile(body);
    expect(localFile.files).toEqual([]);
    expect('outputDirectoryHandle' in localFile).toBe(false);

    // Repli déclaré (§4.2) : avertissement par collection, aucune erreur.
    const warnings = rendered.result.current.logger.logs
      .filter((log) => log.type === 'warning')
      .map((log) => log.message);
    expect(warnings).toEqual(['log_local_files_excluded']);
    expect(lastTOptions('log_local_files_excluded')).toEqual({ name: collection.name });
    expect(errorLogs(rendered)).toEqual([]);
    expect(rendered.result.current.logger.status).toBe('done');

    rendered.unmount();
  });

  it("refus de permission à l'export : échec bloquant de la collection, log d'erreur nommant le dossier", async () => {
    const { collection } = await seedLocalRoundTrip();
    const handle = installStubHandle(makeStubDirectoryHandle({ permission: 'denied' }));
    const rendered = renderIOWithImporter();

    await act(async () => {
      await rendered.result.current.io.exportCollections([collection.id], {});
    });

    // Rien n'est ajouté au ZIP pour la collection en échec — pas même le JSON.
    expect(saveAsMock).toHaveBeenCalledTimes(1);
    expect(await zipEntries(saveAsMock.mock.calls[0][0])).toEqual([]);

    // La permission a bien été DEMANDÉE puis refusée (requiert → bloque), dès
    // le premier fichier : l'échec est bloquant pour toute la collection (§4.2).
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

  it("fichier illisible à l'export : échec bloquant variante « illisible », log nommant le dossier", async () => {
    const { collection } = await seedLocalRoundTrip();
    installStubHandle(makeStubDirectoryHandle({ readFailures: ['doc_page_001.png'] }));
    const rendered = renderIOWithImporter();

    await act(async () => {
      await rendered.result.current.io.exportCollections([collection.id], {});
    });

    // Même blocage que le refus de permission (§4.2) : la collection sort du ZIP,
    // avec un message d'erreur sans permission.
    expect(saveAsMock).toHaveBeenCalledTimes(1);
    expect(await zipEntries(saveAsMock.mock.calls[0][0])).toEqual([]);

    expect(errorLogs(rendered)).toEqual(['error_export_local_read']);
    expect(lastTOptions('error_export_local_read')).toEqual({
      name: collection.name,
      folder: FOLDER_NAME,
      error: 'stub : fichier illisible doc_page_001.png',
    });
    expect(rendered.result.current.logger.status).toBe('done');

    rendered.unmount();
  });

  it('dépassement du plafond de taille (§4.4) : export entier refusé, aucun ZIP, statut error', async () => {
    const { collection } = await seedLocalRoundTrip();
    const handle = installStubHandle(
      makeStubDirectoryHandle({ sizes: { 'doc_page_000.png': MAX_LOCAL_FILES_SIZE + 1 } }),
    );
    const rendered = renderIOWithImporter();

    await act(async () => {
      await rendered.result.current.io.exportCollections([collection.id], {});
    });

    // Refus de l'export ENTIER (plafond porté par l'export — écart du lot 1) :
    // pas de téléchargement, statut d'erreur.
    expect(saveAsMock).not.toHaveBeenCalled();
    expect(errorLogs(rendered)).toEqual(['error_export_size_limit']);
    expect(lastTOptions('error_export_size_limit')).toEqual({
      limit: MAX_LOCAL_FILES_SIZE / 1_000_000,
    });
    expect(rendered.result.current.logger.status).toBe('error');
    // Le fichier incriminé a été lu (la taille se découvre à la lecture), le
    // suivant ne l'est pas : l'abandon est immédiat.
    expect(handle.getFileHandle.mock.calls.map(([name]) => name)).toEqual(['doc_page_000.png']);

    rendered.unmount();
  });
});
