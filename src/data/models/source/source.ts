import { Manifest } from '@iiif/presentation-3';
import z from 'zod';
import { TimeStampSchema } from '../timeStampSchema';

const SourceTypeSchema = z.enum(['local', 'remote']);

const StoredBlobSchema = TimeStampSchema.extend({
  blob: z.instanceof(Blob),
}).strict();

export type StoredBlob = z.infer<typeof StoredBlobSchema>;

const SourceSchema = TimeStampSchema.extend({
  name: z.string(),
  type: SourceTypeSchema,
  pageCount: z.number().int().nonnegative(),
  thumbnailBlobId: z.string(),
}).strict();

export type Source = z.infer<typeof SourceSchema>;

export const ManifestSchema = z.custom<Manifest>();

// Schéma PERSISTÉ : c'est la forme d'une source locale en base (poignée réelle
// obligatoire). Inchangé par l'issue #4 ; seul le schéma de transfert en
// dessous s'en distingue.
export const LocalFileSchema = z
  .object({
    outputDirectoryHandle: z.instanceof(FileSystemDirectoryHandle),
    timestamp: z.number(),
    manifestName: z.string(),
    folderName: z.string(),
  })
  .strict();

const RemoteSourceContentSchema = TimeStampSchema.extend({
  type: z.literal('remote'),
  manifest: ManifestSchema,
});

const LocalSourceContentSchema = TimeStampSchema.extend({
  type: z.literal('local'),
  manifest: ManifestSchema,
  localFile: LocalFileSchema,
  githubManifestUrl: z.string().optional(),
});

export const SourceContentSchema = z.discriminatedUnion('type', [
  RemoteSourceContentSchema,
  LocalSourceContentSchema,
]);

export type SourceContent = z.infer<typeof SourceContentSchema>;

export const SourceWithContentSchema = SourceSchema.extend({
  content: SourceContentSchema,
});

export type SourceWithContent = z.infer<typeof SourceWithContentSchema>;

export const SourceWithContentAndThumbnailSchema = SourceWithContentSchema.extend({
  thumbnailBase64: z.string(),
});

export type SourceWithContentAndThumbnail = z.infer<typeof SourceWithContentAndThumbnailSchema>;

/*
  Schémas de TRANSFERT (issue #4, docs/plan-issue-4.md §3) : forme du JSON de
  source locale dans une archive d'export. La poignée ne se sérialise pas, donc
  elle est absente du JSON transféré et remplacée par l'inventaire `files[]`
  des fichiers embarqués (présence validée par taille ; pas de checksum en v1).
  La branche distante est inchangée. Ces schémas ne valident jamais une ligne
  de base : c'est le rôle des schémas persistés ci-dessus.
*/

/** Référence à un fichier embarqué : nom relatif à `folderName`, taille en octets. */
export const TransferredLocalFileEntrySchema = z
  .object({
    path: z.string(),
    size: z.number().int().nonnegative(),
  })
  .strict();

export type TransferredLocalFileEntry = z.infer<typeof TransferredLocalFileEntrySchema>;

export const TransferredLocalFileSchema = z
  .object({
    folderName: z.string(),
    manifestName: z.string(),
    timestamp: z.number(),
    files: z.array(TransferredLocalFileEntrySchema),
  })
  .strict();

export type TransferredLocalFile = z.infer<typeof TransferredLocalFileSchema>;

const TransferredLocalSourceContentSchema = LocalSourceContentSchema.extend({
  localFile: TransferredLocalFileSchema,
});

export const TransferredSourceContentSchema = z.discriminatedUnion('type', [
  RemoteSourceContentSchema,
  TransferredLocalSourceContentSchema,
]);

export type TransferredSourceContent = z.infer<typeof TransferredSourceContentSchema>;

export const TransferredSourceWithContentSchema = SourceSchema.extend({
  content: TransferredSourceContentSchema,
});

export type TransferredSourceWithContent = z.infer<typeof TransferredSourceWithContentSchema>;

export const TransferredSourceWithContentAndThumbnailSchema =
  TransferredSourceWithContentSchema.extend({
    thumbnailBase64: z.string(),
  });

export type TransferredSourceWithContentAndThumbnail = z.infer<
  typeof TransferredSourceWithContentAndThumbnailSchema
>;
