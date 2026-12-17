/**
 * Issue #4 (docs/lots-issue-4.md lot 3) — tests de composant d'`ExportLocalFilesForm`.
 *
 * Frontières (cf. docs/developpement.md) :
 * - le hook de données `useCollectionLocalSources` est mocké à sa frontière
 *   (pattern des tests de composants, cf. `CollectionMetadataForm.test.tsx`) :
 *   la liste des sources locales vient déjà filtrée/dédupliquée de la base ;
 * - l'API File System est stubbée AU BORD : fausses poignées de dossier
 *   portant `queryPermission`/`requestPermission`/`getFileHandle` — la chaîne
 *   de permission réellement exercée est celle de `getFile` (`canvas.ts`),
 *   incluant son rejet en `FilePermissionDeniedError` (plan §4.2).
 *
 * Verrous de la carte : état par défaut tout coché avec tailles affichées,
 * décochage (sélection soumise + total recalculé), bouton de repli, ouverture
 * avec permission refusée → état d'erreur bloquant + repli, groupement par
 * source, absence de source locale. Depuis le lot 4, une sélection partielle
 * passe par la confirmation unique du « partiel déclaré » (§4.3) avant `onConfirm`.
 * Ajoutés au lot 8 : variante « fichier illisible » de l'état bloquant et
 * avertissement de prévention au-delà du plafond §4.4 (branches livrées au
 * lot 3 sans test nominatif).
 */
import manifestFixture from '@/__tests__/manifest.json';
import { useTranslation as i18nTestStub } from '@/__tests__/react-i18next';
import { SourceWithContent } from '@/data/models/source/source';
import { MAX_LOCAL_FILES_SIZE } from '@/hooks/data/collections/useCollectionIO';
import { Manifest } from '@iiif/presentation-3';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExportLocalFilesForm from '../ExportLocalFilesForm';

// Le i18n de test rend la CLÉ NUE : les libellés sont assertés par clé, les
// valeurs interpolées par `mock.calls` (pattern `localSourcesRoundTrip`).
interface StubTranslate {
  (key: string, options?: Record<string, unknown>): string;
  mock: { calls: Array<[key: string, options?: Record<string, unknown>]> };
  mockClear: () => void;
}
const translateMock = i18nTestStub().t as unknown as StubTranslate;

type LocalSourcesResult = { localSources: SourceWithContent[]; isLoading: boolean };
const { mockUseLocalSources } = vi.hoisted(() => ({
  mockUseLocalSources: vi.fn(),
}));
vi.mock('@/hooks/data/collections/useCollectionLocalSources', () => ({
  useCollectionLocalSources: (collectionIds: string[]): LocalSourcesResult =>
    mockUseLocalSources(collectionIds) as LocalSourcesResult,
}));
function lastTOptions(key: string): Record<string, unknown> | undefined {
  return translateMock.mock.calls.filter(([calledKey]) => calledKey === key).at(-1)?.[1];
}
function tCalls(key: string): Array<Record<string, unknown> | undefined> {
  return translateMock.mock.calls.filter(([calledKey]) => calledKey === key).map(([, o]) => o);
}

const FIXED_DATE = '2026-01-01T00:00:00.000Z';
const MANIFEST_NAME = 'doc_manifest.json';
// Le formatage des nombres suit la locale de l'environnement (comme dans le
// composant) : le test compare des chaînes produites par le même call.
const numberFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

const fileOfSize = (name: string, bytes: number): File =>
  new File(['x'.repeat(Math.max(0, bytes))], name, { type: 'image/png' });

/** Faux `File` déclarant `bytes` sans les porter (le `File.size` seul est exercé). */
const fileDeclaringSize = (name: string, bytes: number): File => {
  const file = new File(['x'], name, { type: 'image/png' });
  Object.defineProperty(file, 'size', { value: bytes });
  return file;
};

/** Inventaire d'une source : 2 pages, une vignette commune, le manifeste disque. */
const PAGE_FILES = { 'doc_page_01.png': 1200, 'doc_page_02.png': 4800 };
const THUMB_FILE = 'doc_thumbnail.png';
const MANIFEST_FILE_BYTES = 200;

const makeManifest = (folderName: string): Manifest =>
  ({
    // Miroir de `generateManifest` (isFileSystem) : ids de fichiers préfixés
    // par le dossier, canvas/thumbnails pointant dessus.
    ...(structuredClone(manifestFixture) as object),
    id: MANIFEST_NAME,
    items: Object.keys(PAGE_FILES).map((file, index) => ({
      id: `/canvas/p${index + 1}`,
      type: 'Canvas',
      label: { fr: [`Page ${index + 1}`] },
      thumbnail: [{ id: `${folderName}/${THUMB_FILE}`, type: 'Image' }],
      items: [
        {
          id: `/page/p${index + 1}/1`,
          type: 'AnnotationPage',
          items: [
            {
              id: `/annotation/p${index + 1}/1-image`,
              type: 'Annotation',
              motivation: 'painting',
              body: { id: `${folderName}/${file}`, type: 'Image' },
            },
          ],
        },
      ],
    })),
  }) as unknown as Manifest;

const makeHandle = (
  folderName: string,
  permission: 'granted' | 'denied',
  options?: { sizes?: Record<string, number>; unreadable?: string[] },
): FileSystemDirectoryHandle => {
  const files: Record<string, File> = {
    ...Object.fromEntries(
      Object.entries(PAGE_FILES).map(([name, size]) => [name, fileOfSize(name, size)]),
    ),
    [THUMB_FILE]: fileOfSize(THUMB_FILE, 300),
    [MANIFEST_NAME]: fileOfSize(MANIFEST_NAME, MANIFEST_FILE_BYTES),
  };
  for (const [name, size] of Object.entries(options?.sizes ?? {})) {
    files[name] = fileDeclaringSize(name, size);
  }
  return {
    name: folderName,
    queryPermission: vi.fn(() =>
      Promise.resolve(permission === 'granted' ? ('granted' as const) : ('prompt' as const)),
    ),
    requestPermission: vi.fn(() =>
      Promise.resolve(permission === 'granted' ? ('granted' as const) : ('denied' as const)),
    ),
    getFileHandle: vi.fn((filename: string) =>
      options?.unreadable?.includes(filename) === true
        ? Promise.resolve({
            // Échec de lecture en frontière API navigateur : `getFile()` rejette
            // comme le fait l'implémentation réelle (DOMException `NotReadableError`).
            getFile: () =>
              Promise.reject(
                new DOMException(`stub : fichier illisible ${filename}`, 'NotReadableError'),
              ),
          })
        : Promise.resolve({ getFile: () => Promise.resolve(files[filename]) }),
    ),
  } as unknown as FileSystemDirectoryHandle;
};

const makeLocalSource = (
  sourceId: string,
  name: string,
  folderName: string,
  permission: 'granted' | 'denied' = 'granted',
  options?: { sizes?: Record<string, number>; unreadable?: string[] },
): SourceWithContent => ({
  id: sourceId,
  createdAt: FIXED_DATE,
  updatedAt: FIXED_DATE,
  name,
  type: 'local',
  pageCount: 2,
  thumbnailBlobId: `blob-${sourceId}`,
  content: {
    id: sourceId,
    createdAt: FIXED_DATE,
    updatedAt: FIXED_DATE,
    type: 'local',
    manifest: makeManifest(folderName),
    localFile: {
      folderName,
      manifestName: MANIFEST_NAME,
      timestamp: 1,
      outputDirectoryHandle: makeHandle(folderName, permission, options),
    },
  },
});

const setup = (sources: SourceWithContent[]) => {
  mockUseLocalSources.mockReturnValue({ localSources: sources, isLoading: false });
  const formRef = createRef<HTMLFormElement>();
  const setCanSubmit = vi.fn();
  const closeDialog = vi.fn();
  const onConfirm = vi.fn();
  const onFallback = vi.fn();
  render(
    <ExportLocalFilesForm
      formRef={formRef}
      setCanSubmit={setCanSubmit}
      closeDialog={closeDialog}
      collectionIds={['collection-1']}
      onConfirm={onConfirm}
      onFallback={onFallback}
    />,
  );
  return { formRef, setCanSubmit, closeDialog, onConfirm, onFallback };
};

const SOURCE_A = makeLocalSource('source-a', 'Document A', 'converted-a');
// Ordre de l'inventaire référencé : vignette (première rencontrée), pages, puis manifeste.
const ALL_A = [THUMB_FILE, ...Object.keys(PAGE_FILES).map((file) => file), MANIFEST_NAME];
// 300 + 1200 + 4800 + 200 = 6500 octets.
const TOTAL_A_KB = numberFormatter.format(6.5);

beforeEach(() => {
  translateMock.mockClear();
});

describe('ExportLocalFilesForm', () => {
  it('affiche tous les fichiers référencés cochés par défaut, avec tailles et canevas', async () => {
    setup([SOURCE_A]);

    // Un role='group' par source (fieldset + legend nommée).
    const group = await screen.findByRole('group', { name: 'Document A' });
    for (const path of ALL_A) {
      const checkbox = within(group).getByRole('checkbox', { name: new RegExp(path) });
      expect(checkbox).toBeChecked();
    }
    // Taille par fichier : chaque ligne interpole une clé d'unité.
    expect(tCalls('label_export_local_files_total').at(-1)).toEqual({
      size: 'unit_size_kb',
    });
    expect(tCalls('unit_size_kb')).toContainEqual({ size: TOTAL_A_KB });
    expect(tCalls('unit_size_kb')).toContainEqual({ size: numberFormatter.format(1.2) });
    expect(tCalls('unit_size_kb')).toContainEqual({ size: numberFormatter.format(4.8) });
    expect(tCalls('unit_size_bytes')).toContainEqual({ size: String(MANIFEST_FILE_BYTES) });
    // Indication des canevas : la vignette est partagée par les deux pages.
    const indications = within(group).getAllByText(/form_label_export_local_file_canvases/);
    expect(indications).toHaveLength(3);
    expect(indications[0]).toHaveTextContent('Page 1, Page 2');
    expect(indications[1]).toHaveTextContent('Page 1');
    expect(indications[2]).toHaveTextContent('Page 2');
  });

  it('confirme la sélection complète soumise dans l’ordre de l’inventaire', async () => {
    const { formRef, onConfirm } = setup([SOURCE_A]);
    await screen.findByRole('group', { name: 'Document A' });

    fireEvent.submit(formRef.current!);

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledWith({ 'source-a': ALL_A });
  });

  it('décocher un fichier l’exclut de la sélection, recalcule le total et exige une confirmation', async () => {
    const user = userEvent.setup();
    const { formRef, onConfirm } = setup([SOURCE_A]);
    const group = await screen.findByRole('group', { name: 'Document A' });

    await user.click(within(group).getByRole('checkbox', { name: /doc_page_02\.png/ }));
    expect(within(group).getByRole('checkbox', { name: /doc_page_02\.png/ })).not.toBeChecked();
    // 6500 − 4800 = 1700 octets restants.
    expect(tCalls('unit_size_kb')).toContainEqual({
      size: numberFormatter.format(1.7),
    });

    // Premier essai de soumission : la confirmation unique du partiel déclaré
    // s'affiche (lot 4, §4.3) ; rien n'est confirmé.
    fireEvent.submit(formRef.current!);
    expect(await screen.findByText('warning_export_local_partial')).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'btn_confirm_partial_export' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledWith({
      'source-a': [THUMB_FILE, 'doc_page_01.png', MANIFEST_NAME],
    });
  });

  it('la confirmation nomme les canevas exclus et une seconde soumission équivaut au bouton', async () => {
    const { formRef, onConfirm } = setup([SOURCE_A]);
    const group = await screen.findByRole('group', { name: 'Document A' });

    fireEvent.click(within(group).getByRole('checkbox', { name: /doc_thumbnail\.png/ }));
    fireEvent.submit(formRef.current!);
    await screen.findByText('warning_export_local_partial');
    // La vignette est partagée par les deux pages (cf. inventaire).
    expect(lastTOptions('warning_export_local_partial')).toEqual({ canvases: 'Page 1, Page 2' });

    // Seconde soumission (le bouton « Exporter » du dialogue) : même issue que
    // le bouton de confirmation — une confirmation UNIQUE.
    fireEvent.submit(formRef.current!);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledWith({
      'source-a': ['doc_page_01.png', 'doc_page_02.png', MANIFEST_NAME],
    });
  });

  it('le bouton de repli confirme l’export sans fichiers locaux et ferme le dialogue', async () => {
    const user = userEvent.setup();
    const { onConfirm, onFallback, closeDialog } = setup([SOURCE_A]);

    await user.click(await screen.findByRole('button', { name: 'btn_export_without_local_files' }));

    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(closeDialog).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('permission refusée à l’ouverture : état d’erreur bloquant nommant le dossier, repli proposé', async () => {
    const user = userEvent.setup();
    const source = makeLocalSource('source-a', 'Document A', 'converted-a', 'denied');
    const { setCanSubmit, onConfirm, onFallback } = setup([source]);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('error_export_local_files_permission');
    expect(lastTOptions('error_export_local_files_permission')).toEqual({
      folder: 'converted-a',
    });
    // La chaîne de permission a été exercée à l'ouverture (§4.2).
    const handle =
      source.content.type === 'local'
        ? (source.content.localFile.outputDirectoryHandle as unknown as {
            queryPermission: () => unknown;
            requestPermission: () => unknown;
          })
        : undefined;
    expect(handle).toBeDefined();
    expect(handle?.queryPermission).toHaveBeenCalledTimes(1);
    expect(handle?.requestPermission).toHaveBeenCalledTimes(1);

    // Bloquant : ni liste, ni confirmation possible.
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(setCanSubmit).toHaveBeenLastCalledWith(false);

    await user.click(screen.getByRole('button', { name: 'btn_export_without_local_files' }));
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('fichier illisible à l’ouverture : état d’erreur bloquant nommant le dossier (variante _read), repli proposé', async () => {
    const user = userEvent.setup();
    const source = makeLocalSource('source-a', 'Document A', 'converted-a', 'granted', {
      unreadable: [THUMB_FILE],
    });
    const { setCanSubmit, onConfirm, onFallback } = setup([source]);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('error_export_local_files_read');
    // Message porté par la phase d'erreur : `getErrorMessage` de la DOMException
    // (préfixage dépend de l'implémentation — on assert le contenu, pas la forme).
    expect(lastTOptions('error_export_local_files_read')).toMatchObject({
      folder: 'converted-a',
    });
    expect(String(lastTOptions('error_export_local_files_read')?.['error'])).toContain(
      `illisible ${THUMB_FILE}`,
    );
    // Bloquant au même titre que le refus de permission : ni liste, ni confirmation.
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(setCanSubmit).toHaveBeenLastCalledWith(false);

    await user.click(screen.getByRole('button', { name: 'btn_export_without_local_files' }));
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('somme cochée au-delà du plafond §4.4 : avertissement de prévention nommant la limite, sans blocage ; disparaît au décochage', async () => {
    const user = userEvent.setup();
    const source = makeLocalSource('source-a', 'Document A', 'converted-a', 'granted', {
      sizes: { 'doc_page_02.png': MAX_LOCAL_FILES_SIZE + 1 },
    });
    const { formRef, onConfirm } = setup([source]);

    const group = within(await screen.findByRole('group', { name: 'Document A' }));
    expect(await screen.findByText('warning_export_local_files_size')).toBeInTheDocument();
    expect(lastTOptions('warning_export_local_files_size')).toEqual({
      limit: numberFormatter.format(MAX_LOCAL_FILES_SIZE / 1_000_000),
    });
    expect(group.getByRole('checkbox', { name: /doc_page_02\.png/ })).toBeChecked();

    // Sans blocage ici (le refus est porté par l'export — écart du lot 1) :
    // tout coché, pas d'étape de confirmation, la sélection est soumise.
    fireEvent.submit(formRef.current!);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));

    // Décocher le fichier démesuré recalcul le total et fait lever l'avertissement.
    await user.click(group.getByRole('checkbox', { name: /doc_page_02\.png/ }));
    expect(screen.queryByText('warning_export_local_files_size')).not.toBeInTheDocument();
  });

  it('groupne par source et sélectionne indépendamment', async () => {
    const user = userEvent.setup();
    const sourceB = makeLocalSource('source-b', 'Document B', 'converted-b');
    const { formRef, onConfirm } = setup([SOURCE_A, sourceB]);

    const groupA = await screen.findByRole('group', { name: 'Document A' });
    const groupB = within(await screen.findByRole('group', { name: 'Document B' }));

    await user.click(within(groupA).getByRole('checkbox', { name: /doc_page_01\.png/ }));
    expect(groupB.getByRole('checkbox', { name: /doc_page_01\.png/ })).toBeChecked();
    // Le total cumule les deux sources : 6500 − 1200 + 6500 = 11800 octets.
    expect(tCalls('unit_size_kb')).toContainEqual({
      size: numberFormatter.format(11.8),
    });

    // Partiel déclaré (un seul fichier décoché) : confirmation avant génération.
    fireEvent.submit(formRef.current!);
    await screen.findByText('warning_export_local_partial');
    await user.click(screen.getByRole('button', { name: 'btn_confirm_partial_export' }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledWith({
      'source-a': ['doc_thumbnail.png', 'doc_page_02.png', MANIFEST_NAME],
      'source-b': ALL_A,
    });
  });

  it('aucune source locale : inventaire vide annoncé, confirmation sans sélection', async () => {
    const { formRef, onConfirm } = setup([]);

    expect(await screen.findByText('info_export_local_files_none')).toBeInTheDocument();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);

    fireEvent.submit(formRef.current!);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledWith({});
  });

  it('charge en patientant puis déverrouille la confirmation', async () => {
    mockUseLocalSources.mockReturnValue({ localSources: [], isLoading: true });
    const setCanSubmit = vi.fn();
    render(
      <ExportLocalFilesForm
        formRef={createRef<HTMLFormElement>()}
        setCanSubmit={setCanSubmit}
        collectionIds={['collection-1']}
        onConfirm={vi.fn()}
        onFallback={vi.fn()}
      />,
    );

    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(setCanSubmit).toHaveBeenLastCalledWith(false);
  });
});
