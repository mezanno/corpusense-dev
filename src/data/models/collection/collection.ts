import z from 'zod';
import { AnnotationDTO } from '../annotations/annotation.dto';
import { CollectionElementSchema, LegacyCollectionElementSchema } from '../collectionElement';
import { DataModelSchema } from '../dataModel/dataModel';
import { ObjectWithStringIdSchema } from '../objectWithStringId';
import { ImportedResultSchema } from '../result/result';
import {
  SourceWithContentAndThumbnail,
  SourceWithContentAndThumbnailSchema,
  TransferredSourceWithContentAndThumbnail,
  TransferredSourceWithContentAndThumbnailSchema,
} from '../source/source';
import { TagSchema } from '../tag/tag';
import { TimeStampSchema } from '../timeStampSchema';
import { WorkerSchema } from '../worker/worker';

const CollectionDetailsSchema = TimeStampSchema.extend({
  name: z.string(),
  about: z.string().optional(),
  tags: z.array(z.string()),
  modelId: z.string().optional(),
  contentSize: z.number(),
  postLayoutModifierChainId: z.string().optional(),
  postOcrModifierChainId: z.string().optional(),
});

export type CollectionDetails = z.infer<typeof CollectionDetailsSchema>;

const CollectionContentSchema = TimeStampSchema.extend({
  content: z.array(CollectionElementSchema),
});

export type CollectionContent = z.infer<typeof CollectionContentSchema>;

export const CollectionSchema = CollectionDetailsSchema.extend(CollectionContentSchema.shape);

export type Collection = z.infer<typeof CollectionSchema>;

// Issue #4 (plan §3) : source telle qu'elle voyage dans le JSON d'export.
// Soit la forme persistée (v0 : seule la branche distante est atteignable
// depuis un JSON, la poignée locale ne se sérialise pas), soit la forme
// transférée (v1 : locale sans poignée, avec `files[]`). L'annotation explicite
// évite d'inliniser l'union des deux branches IIIF/locale dans le type de la
// collection exportée (TS7056).
export type ExportedSource =
  | SourceWithContentAndThumbnail
  | TransferredSourceWithContentAndThumbnail;

const ExportedSourceSchema: z.ZodType<ExportedSource> = z.union([
  SourceWithContentAndThumbnailSchema,
  TransferredSourceWithContentAndThumbnailSchema,
]);

export const ExportedCollectionSchema = z.object({
  collection: CollectionSchema,
  sources: z.array(ExportedSourceSchema),
  tags: z.array(TagSchema).optional(),
  annotations: z.array(z.custom<AnnotationDTO>()).optional(),
  model: DataModelSchema.optional(),
  workers: z.array(WorkerSchema).optional(),
  results: z.array(ImportedResultSchema).optional(),
  // Absent = v0 (format historique) ; v1 porte 1 (plan §3).
  formatVersion: z.number().int().optional(),
});

export type ExportedCollection = z.infer<typeof ExportedCollectionSchema>;

/*
  LEGACY COLLECTION SCHEMA
  This schema is used to validate the legacy collection that were used in the past.
  It is kept for backward compatibility and should be removed in the future when all collections have been migrated to the new schema.
*/
const LegacyCollectionContentSchema = ObjectWithStringIdSchema.extend({
  content: z.array(LegacyCollectionElementSchema),
});

const LegacyCollectionSchema = CollectionDetailsSchema.extend(LegacyCollectionContentSchema.shape);

export const LegacyExportedCollectionSchema = z.object({
  collection: LegacyCollectionSchema,
  tags: z.array(TagSchema).optional(),
  annotations: z.array(z.custom<AnnotationDTO>()).optional(),
  model: DataModelSchema.optional(),
  workers: z.array(WorkerSchema).optional(),
  results: z.array(ImportedResultSchema).optional(),
});

export type LegacyExportedCollection = z.infer<typeof LegacyExportedCollectionSchema>;
