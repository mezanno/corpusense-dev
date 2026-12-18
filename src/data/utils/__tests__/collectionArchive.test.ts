/**
 * Issue #4, lot 2 — utilitaires du format d'archive v1, testés seuls
 * (plan d'exécution, lot 2 : « Assainissement : fonction dédiée testée seule »).
 *
 * - `sanitizeArchiveSegment` (plan §5.5, anti zip-slip) : le chemin écrit est
 *   reconstruit depuis des segments validés ; sont rejetés séparateurs,
 *   traversements, chemins absolus, octet nul, vide et non-chaîne.
 * - `zipEntryKey` : disposition contractuelle `sources/<idSource>/<folderName>/<fichier>` (plan §3).
 * - `collectReferencedLocalFiles` : inventaire référencé par le manifeste
 *   (partagé export/import depuis le lot 2 ; comportement d'export verrouillé
 *   par `localSourcesRoundTrip.test.tsx` et les tests du lot 1).
 */
import { UnsafeArchivePathError } from '@/data/utils/errors';
import type { Manifest } from '@iiif/presentation-3';
import { describe, expect, it } from 'vitest';
import {
  collectReferencedLocalFiles,
  sanitizeArchiveSegment,
  zipEntryKey,
} from '../collectionArchive';

describe('sanitizeArchiveSegment — assainissement d’un segment de chemin d’archive (plan §5.5)', () => {
  it.each([
    'document.pdf',
    'converted-document',
    'doc_page_000.png',
    'doc_manifest.json',
    'avec espace',
    'accentué-é.png',
  ])('accepte un nom de fichier ou de dossier sans séparateur : %s', (raw) => {
    expect(sanitizeArchiveSegment(raw)).toBe(raw);
  });

  it.each([
    ['dossier racine parent', '..'],
    ['dossier courant', '.'],
    ['chemin absolu POSIX', '/etc/passwd'],
    ['chemin absolu Windows (barre oblique)', 'C:/windows/system32'],
    ['chemin absolu Windows (antislash)', 'C:\\windows\\system32'],
    ['slash intérieur (traversée)', '../../evil.png'],
    ['slash simple', 'a/b.png'],
    ['antislash intérieur', 'a\\b.png'],
    ['chaîne vide', ''],
    ['null bytes', 'evil\0.png'],
  ])('rejette : %s', (_label, raw) => {
    expect(() => sanitizeArchiveSegment(raw)).toThrow(UnsafeArchivePathError);
  });

  it.each([[undefined], [null], [42], [{ folderName: 'x' }], [['a']]])(
    'rejette un non-chaîne %s',
    (raw) => {
      expect(() => sanitizeArchiveSegment(raw)).toThrow(UnsafeArchivePathError);
    },
  );

  it('nomme le segment rejeté dans le contexte de l’erreur', () => {
    try {
      sanitizeArchiveSegment('../evil');
      expect.unreachable('aurait dû rejeter');
    } catch (error) {
      expect(error).toBeInstanceOf(UnsafeArchivePathError);
      expect((error as UnsafeArchivePathError).message).toContain('../evil');
    }
  });
});

describe('zipEntryKey — disposition contractuelle des octets embarqués (plan §3)', () => {
  it('construit sources/<idSource>/<folderName>/<fichier>', () => {
    expect(zipEntryKey('src-1', 'converted-doc', 'doc_page_000.png')).toBe(
      'sources/src-1/converted-doc/doc_page_000.png',
    );
  });
});

describe('collectReferencedLocalFiles — fichiers référencés par un manifeste local (plan §3)', () => {
  it('retient les ids préfixés par le dossier (dédupliqués), puis ferme sur le manifeste disque', () => {
    const manifest = {
      id: 'doc_manifest.json',
      type: 'Manifest',
      items: [
        {
          id: 'converted-doc/doc_page_000.png',
          type: 'Canvas',
          items: [
            {
              type: 'AnnotationPage',
              items: [
                {
                  type: 'Image',
                  id: 'converted-doc/doc_page_000.png',
                  service: [{ id: 'converted-doc/doc_page_000.png' }],
                },
              ],
            },
          ],
        },
        { id: 'https://example.org/other.png', type: 'Canvas', items: [] },
      ],
    } as unknown as Manifest;

    expect(collectReferencedLocalFiles(manifest, 'converted-doc', 'doc_manifest.json')).toEqual([
      'doc_page_000.png',
      'doc_manifest.json',
    ]);
  });

  it('ajoute le manifeste disque même quand le manifeste ne le référence pas en préfixe', () => {
    const manifest = {
      id: 'doc_manifest.json',
      type: 'Manifest',
      items: [],
    } as unknown as Manifest;
    expect(collectReferencedLocalFiles(manifest, 'converted-doc', 'doc_manifest.json')).toEqual([
      'doc_manifest.json',
    ]);
  });
});
