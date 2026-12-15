/**
 * Issue #4 (docs/lots-issue-4.md, lot 0) — `ExportedCollectionSchema` accepté
 * par les deux branches du schéma transféré et champ `formatVersion` optionnel
 * (docs/plan-issue-4.md §3). Aucun comportement d'export/import n'est encore
 * concerné : ces unités verrouillent la validation du seul JSON.
 *
 * Garde-fous nommés par la carte : les v0 distants existants valident tels
 * quels ; le v0 local à poignée sérialisée `{}` est toujours rejeté (la voie
 * d'import v0 des locales se traite au lot 2).
 */
import { describe, expect, it } from 'vitest';
import { ExportedCollectionSchema } from '../collection';

const STAMPS = {
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
};

const collectionFixture = {
  id: 'collection-1',
  ...STAMPS,
  name: 'Collection de test',
  tags: [],
  contentSize: 0,
  content: [],
};

const remoteSource = {
  id: 'source-distante',
  ...STAMPS,
  name: 'Manifeste distant',
  type: 'remote',
  pageCount: 1,
  thumbnailBlobId: 'blob-distante',
  content: {
    id: 'source-distante',
    ...STAMPS,
    type: 'remote',
    manifest: { id: 'https://example.org/manifest.json', type: 'Manifest' },
  },
  thumbnailBase64: 'data:image/png;base64,AAAA',
};

/** Source locale au format transféré v1 : pas de poignée, `files[]` rempli. */
const transferredLocalSource = {
  id: 'source-locale',
  ...STAMPS,
  name: 'Document local',
  type: 'local',
  pageCount: 2,
  thumbnailBlobId: 'blob-locale',
  content: {
    id: 'source-locale',
    ...STAMPS,
    type: 'local',
    manifest: { id: 'doc_manifest.json', type: 'Manifest' },
    localFile: {
      folderName: 'converted-document',
      manifestName: 'doc_manifest.json',
      timestamp: 1_762_000_000_000,
      files: [
        { path: 'doc_page_000.png', size: 10_000 },
        { path: 'doc_page_001.png', size: 12_000 },
      ],
    },
  },
  thumbnailBase64: 'data:image/png;base64,AAAA',
};

const exported = (sources: unknown[], formatVersion?: number) => ({
  collection: collectionFixture,
  sources,
  ...(formatVersion === undefined ? {} : { formatVersion }),
});

describe('ExportedCollectionSchema — formatVersion (issue #4, plan §3)', () => {
  it('valide un export v0 distant tel quel (champ absent)', () => {
    expect(ExportedCollectionSchema.safeParse(exported([remoteSource])).success).toBe(true);
  });

  it('valide le même export v0 portant explicitement formatVersion: 1', () => {
    expect(ExportedCollectionSchema.safeParse(exported([remoteSource], 1)).success).toBe(true);
  });

  it('rejette un formatVersion non entier', () => {
    expect(ExportedCollectionSchema.safeParse(exported([remoteSource], 1.5)).success).toBe(false);
  });
});

describe('ExportedCollectionSchema — branches du schéma transféré', () => {
  it('accepte une collection v1 mélangeant source distante et source locale transférée', () => {
    const result = ExportedCollectionSchema.safeParse(
      exported([remoteSource, transferredLocalSource], 1),
    );
    expect(result.success).toBe(true);
  });

  it('rejette toujours le v0 local dont la poignée sérialisée est {} (caractérisation statique)', () => {
    const v0LocalSource = {
      ...transferredLocalSource,
      content: {
        ...transferredLocalSource.content,
        localFile: {
          outputDirectoryHandle: {},
          timestamp: transferredLocalSource.content.localFile.timestamp,
          manifestName: transferredLocalSource.content.localFile.manifestName,
          folderName: transferredLocalSource.content.localFile.folderName,
        },
      },
    };
    expect(ExportedCollectionSchema.safeParse(exported([v0LocalSource])).success).toBe(false);
  });
});
