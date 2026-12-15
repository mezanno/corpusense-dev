/**
 * Issue #4 (docs/lots-issue-4.md, lot 0) — schémas persisté et transféré de la
 * source locale (docs/plan-issue-4.md §3).
 *
 * Le format v1 n'est encore utilisé ni par l'export ni par l'import : ces
 * unités verrouillent la séparation des deux schémas. La seconde assertion du
 * describe « poignée sérialisée » est la référence statique déjà verrouillée
 * par la caractérisation `localSourcesExportImport.test.tsx` (poignée réduite à
 * `{}` par `JSON.stringify`) — reproduite ici au niveau schéma, sans pipeline.
 */
import { describe, expect, it } from 'vitest';
import {
  LocalFileSchema,
  SourceWithContentAndThumbnailSchema,
  TransferredLocalFileSchema,
  TransferredSourceWithContentAndThumbnailSchema,
} from '../source';

const STAMPS = {
  id: 'source-locale',
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
};

const FOLDER_NAME = 'converted-document';
const MANIFEST_NAME = 'doc_manifest.json';

const manifestFixture = {
  id: MANIFEST_NAME,
  type: 'Manifest',
  items: [
    { id: `${FOLDER_NAME}/doc_page_000.png`, type: 'Canvas' },
    { id: `${FOLDER_NAME}/doc_page_001.png`, type: 'Canvas' },
  ],
};

/** JSON sérialisable d'une source locale v1 : poignée retirée, `files[]` rempli. */
const transferredLocalFile = {
  folderName: FOLDER_NAME,
  manifestName: MANIFEST_NAME,
  timestamp: 1_762_000_000_000,
  files: [
    { path: 'doc_page_000.png', size: 10_000 },
    { path: 'doc_page_001.png', size: 12_000 },
    { path: MANIFEST_NAME, size: 340 },
  ],
};

const transferredLocalSource = {
  ...STAMPS,
  name: 'Document local',
  type: 'local',
  pageCount: 2,
  thumbnailBlobId: 'blob-locale',
  content: {
    ...STAMPS,
    type: 'local',
    manifest: manifestFixture,
    localFile: transferredLocalFile,
  },
  thumbnailBase64: 'data:image/png;base64,AAAA',
};

/** Source distante : sa branche est commune aux schémas persisté et transféré. */
const remoteSource = {
  ...STAMPS,
  id: 'source-distante',
  name: 'Manifeste distant',
  type: 'remote',
  pageCount: 1,
  thumbnailBlobId: 'blob-distante',
  content: {
    id: 'source-distante',
    createdAt: STAMPS.createdAt,
    updatedAt: STAMPS.updatedAt,
    type: 'remote',
    manifest: { id: 'https://example.org/manifest.json', type: 'Manifest' },
  },
  thumbnailBase64: 'data:image/png;base64,AAAA',
};

describe('schéma transféré de la source locale (issue #4, plan §3)', () => {
  it('valide le JSON sérialisable d’une source locale (poignée retirée, files[] rempli)', () => {
    expect(TransferredLocalFileSchema.safeParse(transferredLocalFile).success).toBe(true);
    expect(
      TransferredSourceWithContentAndThumbnailSchema.safeParse(transferredLocalSource).success,
    ).toBe(true);
  });

  it('accepte la branche distante, inchangée par rapport au schéma persisté', () => {
    expect(SourceWithContentAndThumbnailSchema.safeParse(remoteSource).success).toBe(true);
    expect(TransferredSourceWithContentAndThumbnailSchema.safeParse(remoteSource).success).toBe(
      true,
    );
  });

  it('rejette un localFile portant une poignée, même sérialisée {}', () => {
    // La poignée n'a pas sa place dans le JSON transféré (schéma strict).
    expect(
      TransferredLocalFileSchema.safeParse({
        ...transferredLocalFile,
        outputDirectoryHandle: {},
      }).success,
    ).toBe(false);
    // Sans files[], la forme n'est pas davantage le transféré.
    expect(
      TransferredLocalFileSchema.safeParse({
        folderName: FOLDER_NAME,
        manifestName: MANIFEST_NAME,
        timestamp: transferredLocalFile.timestamp,
      }).success,
    ).toBe(false);
  });
});

describe('schéma persisté de la source locale (inchangé par l’issue #4)', () => {
  it('accepte une vraie instance de FileSystemDirectoryHandle', () => {
    const handle = Object.create(FileSystemDirectoryHandle.prototype) as FileSystemDirectoryHandle;
    expect(
      LocalFileSchema.safeParse({
        outputDirectoryHandle: handle,
        timestamp: 1_762_000_000_000,
        manifestName: MANIFEST_NAME,
        folderName: FOLDER_NAME,
      }).success,
    ).toBe(true);
  });

  it('rejette la version avec poignée sérialisée {} — référence statique de la caractérisation', () => {
    // Miroir exact de ce que JSON.stringify produit d'une poignée (aucune
    // propriété énumérable) : c'est ce champ qui ferait échouer toute
    // validation, verrouillé à l'exécution dans
    // localSourcesExportImport.test.tsx (deux tests de caractérisation).
    expect(
      LocalFileSchema.safeParse({
        outputDirectoryHandle: {},
        timestamp: 1_762_000_000_000,
        manifestName: MANIFEST_NAME,
        folderName: FOLDER_NAME,
      }).success,
    ).toBe(false);
    // La forme transférée (files[] sans poignée) ne passe PAS le schéma persisté.
    expect(LocalFileSchema.safeParse(transferredLocalFile).success).toBe(false);
  });
});
