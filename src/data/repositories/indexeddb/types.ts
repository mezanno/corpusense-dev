import { Annotation, ElementType } from '@/data/models/annotations/annotation';
import { AnnotationDTO, AnnotationDraft } from '@/data/models/annotations/annotation.dto';
import { Collection, CollectionDetails } from '@/data/models/collection/collection';
import { CollectionCreateDTO } from '@/data/models/collection/collection.dto';
import { CollectionElement } from '@/data/models/collectionElement';
import { DataModel } from '@/data/models/dataModel/dataModel';
import { DataModelDTO } from '@/data/models/dataModel/dataModel.dto';
import { FSHandle } from '@/data/models/fSHandle/fSHandle';
import { FSHandleDTO } from '@/data/models/fSHandle/fSHandle.dto';
import { ModifierChain } from '@/data/models/modifiers/Modifier';
import { ModifierChainDTO } from '@/data/models/modifiers/modifierChain.dto';
import { NamedEntity } from '@/data/models/namedEntity/namedEntity';
import { NamedEntityDTO } from '@/data/models/namedEntity/namedEntity.dto';
import { Project } from '@/data/models/project/project';
import { ProjectDTO } from '@/data/models/project/project.dto';
import { Result } from '@/data/models/result/result';
import { ResultCreateDTO } from '@/data/models/result/result.dto';
import { AnnotationScope, CanvasScope, Scope } from '@/data/models/scope/scope';
import {
  Source,
  SourceContent,
  SourceWithContent,
  SourceWithContentAndThumbnail,
  StoredBlob,
} from '@/data/models/source/source';
import { AddSourceDTO } from '@/data/models/source/source.dto';
import { Tag } from '@/data/models/tag/tag';
import { TagDTO } from '@/data/models/tag/tag.dto';
import { Task, Worker } from '@/data/models/worker/worker';
import { WorkerCreateDTO } from '@/data/models/worker/worker.dto';
import {
  StatusChangeError,
  TaskEvent,
  WorkerLifecycleEvent,
} from '@/data/models/worker/workerStatusLaw';
import {
  DBError,
  InvalidImportedDatesError,
  PartialSourceDeletionError,
  SourceAlreadyInProjectError,
  SourceIdConflictError,
} from '@/data/utils/errors';
import { CanvasWithSourceId } from '@/hooks/data/collections/useCollectionContent';
import { FunctionResult } from '@/utils/functionResult';
import { NotFoundError } from '@/utils/NotFoundError';
import { Canvas } from '@iiif/presentation-3';
import { EntityNotFoundError } from '../EntityNotFoundError';

export interface AnnotationRepository {
  getById(id: string): Promise<FunctionResult<Annotation, EntityNotFoundError>>;
  getByScope(scope: Scope): Promise<Annotation[]>;
  getByScopeAndTypes(scope: Scope, types: ElementType[]): Promise<Annotation[]>;
  getNextOrderByScopeAndType(scope: Scope, type: ElementType): Promise<number>;
  getParent(annotation: Annotation): Promise<FunctionResult<Annotation, EntityNotFoundError>>;

  addAll(annotations: AnnotationDTO[]): Promise<Annotation[]>;

  importWithDates(
    annotations: AnnotationDTO[],
  ): Promise<FunctionResult<Annotation[], InvalidImportedDatesError>>;

  deleteById(id: string): Promise<void>;
  deleteByIds(ids: string[]): Promise<string[]>;
  deleteByScope(scope: Scope): Promise<string[]>;
  deleteByScopeAndType(scope: Scope, types?: ElementType[]): Promise<string[]>;

  update(annotation: AnnotationDraft): Promise<Annotation[]>;
  updateOrder(annotationId: string, order: number): Promise<Annotation[]>;
}

export interface AnnotationTempRepository {
  getAll(): Promise<Annotation[]>;
  getByCanvas(scope: CanvasScope): Promise<Annotation[]>;
  addAll(annotations: AnnotationDraft[]): Promise<Annotation[]>;
  importWithDates(
    annotations: Annotation[],
  ): Promise<FunctionResult<Annotation[], InvalidImportedDatesError>>;
  deleteByCollection(collectionId: string): Promise<void>;
}

export interface CollectionRepository {
  getAllDetails(): Promise<CollectionDetails[]>;
  getById(id: string): Promise<FunctionResult<Collection, EntityNotFoundError>>;
  getTagsByCollectionId(collectionId: string): Promise<FunctionResult<Tag[], EntityNotFoundError>>;
  getCanvasesByCollectionId(
    collectionId: string,
  ): Promise<FunctionResult<Canvas[], EntityNotFoundError>>;
  getCanvasByScope(
    scope: CanvasScope | AnnotationScope,
  ): Promise<FunctionResult<CanvasWithSourceId, EntityNotFoundError>>;
  getSourceIdsByCollectionId(
    collectionId: string,
  ): Promise<FunctionResult<string[], EntityNotFoundError>>;
  getCollectionIdsBySourceId(sourceId: string): Promise<string[]>;
  exists(id: string): Promise<boolean>;

  create(collectionDTO: CollectionCreateDTO): Promise<FunctionResult<Collection, DBError>>;
  add(collection: Collection): Promise<FunctionResult<void, DBError>>;
  addContentToCollection(collection: Collection): Promise<void>;
  duplicate(
    collectionId: string,
    newName: string,
  ): Promise<FunctionResult<CollectionDetails, EntityNotFoundError>>;

  update(
    id: string,
    { name, tags, content }: { name: string; tags: string[]; content: CollectionElement[] },
  ): Promise<void>;
  updateTags(id: string, tags: string[]): Promise<void>;
  shiftCollectionElements(
    collectionId: string,
    sourcePosition: number,
    targetPosition: number,
  ): Promise<FunctionResult<void, EntityNotFoundError>>;

  delete(
    collectionToRemove: Collection,
  ): Promise<FunctionResult<{ workersIds: string[]; collectionId: string }, DBError>>;
  deleteMultiple(collectionsToRemoveIds: string[]): Promise<FunctionResult<void, DBError>>;
  deleteById(
    collectionId: string,
  ): Promise<FunctionResult<{ workersIds: string[]; collectionId: string }, DBError>>;
  deleteElement(
    collectionId: string,
    canvasId: string,
  ): Promise<FunctionResult<Collection, EntityNotFoundError>>;
}

export interface SourceRepository {
  add(source: AddSourceDTO): Promise<FunctionResult<SourceWithContent, DBError>>;
  addSourceWithContentAndThumbnail(
    source: SourceWithContentAndThumbnail,
  ): Promise<FunctionResult<boolean, DBError>>;
  restoreForImport(
    source: SourceWithContentAndThumbnail,
  ): Promise<FunctionResult<'created' | 'reused', DBError | SourceIdConflictError>>;

  getBlob(blobId: string): Promise<FunctionResult<StoredBlob, EntityNotFoundError>>;
  getById(sourceId: string): Promise<FunctionResult<Source, EntityNotFoundError>>;
  getByUrl(url: string): Promise<FunctionResult<Source, NotFoundError>>;
  getContentById(sourceId: string): Promise<FunctionResult<SourceContent, EntityNotFoundError>>;
  getSourceWithContentById(
    sourceId: string,
  ): Promise<FunctionResult<SourceWithContent, EntityNotFoundError>>;
  getSourceWithContentAndThumbnailById(
    sourceId: string,
  ): Promise<FunctionResult<SourceWithContentAndThumbnail, EntityNotFoundError>>;
  getContentByManifestUrl(
    manifestUrl: string,
  ): Promise<FunctionResult<SourceContent, EntityNotFoundError>>;
  getCanvasById(
    sourceId: string,
    canvasId: string,
  ): Promise<FunctionResult<Canvas, EntityNotFoundError>>;

  updateName(sourceId: string, name: string): Promise<void>;
  update(
    id: string,
    changes: Partial<Omit<Source, 'thumbnailBlob' | 'outputDirectoryHandle'>> & {
      githubManifestUrl?: string;
    },
  ): Promise<void>;

  deleteById(sourceId: string): Promise<FunctionResult<void, NotFoundError>>;
  deleteByIds(sourceIds: string[]): Promise<FunctionResult<void, PartialSourceDeletionError>>;
  deleteAll(): Promise<void>;

  getPendingMigrationCount(): Promise<number>;
  migrateAllSources(): Promise<void>;
}

export interface TagRepository {
  getByIds(ids: string[]): Promise<Tag[]>;
  getAll(): Promise<Tag[]>;

  add(tag: TagDTO): Promise<Tag>;

  importWithDates(tags: Tag[]): Promise<FunctionResult<void, InvalidImportedDatesError>>;
}

export interface ModelRepository {
  getById(id: string): Promise<FunctionResult<DataModel, EntityNotFoundError>>;
  getAll(): Promise<DataModel[]>;
  getByName(name: string): Promise<FunctionResult<DataModel, EntityNotFoundError>>;

  add(model: DataModelDTO): Promise<DataModel>;

  update(model: DataModelDTO): Promise<DataModel>;

  importWithDates(model: DataModel): Promise<FunctionResult<void, InvalidImportedDatesError>>;

  deleteById(id: string): Promise<void>;
}

export interface NamedEntityRepository {
  getByAnnotationId(annotationId: string): Promise<NamedEntity[]>;
  getByAnnotationIds(annotationIds: string[]): Promise<NamedEntity[]>;

  add(entity: NamedEntityDTO): Promise<NamedEntity>;

  deleteByAnnotationIds(annotationIds: string[]): Promise<void>;
}

export interface ResultRepository {
  getAll(): Promise<Result[]>;
  getAllByWorkerId(workerId: string): Promise<Result[]>;
  getByScopeAndWorkerName(
    scope: Scope,
    workerName: string,
  ): Promise<FunctionResult<Result, EntityNotFoundError>>;
  getResultByWorkerIdAndTaskId(
    workerId: string,
    taskId: number,
  ): Promise<FunctionResult<Result, EntityNotFoundError>>;

  add(result: ResultCreateDTO): Promise<Result>;
  addAll(results: Result[]): Promise<void>;
}

export interface WorkerRepository {
  getAll(): Promise<Worker[]>;
  getById(id: string): Promise<FunctionResult<Worker, EntityNotFoundError>>;
  getByScope(scope: Scope, subScope: boolean): Promise<Worker[]>;
  getByNamesAndScope(workerName: string[], scope: Scope): Promise<Worker[]>;

  add(worker: WorkerCreateDTO, queue?: Task[]): Promise<Worker>;
  addAll(workers: Worker[]): Promise<void>;

  patch(id: string, changes: Partial<Omit<Worker, 'status' | 'queue'>>): Promise<void>;
  updateWorkerStatus(
    workerId: string,
    event: WorkerLifecycleEvent,
  ): Promise<FunctionResult<Worker, EntityNotFoundError | StatusChangeError>>;
  updateTaskStatus(
    workerId: string,
    taskId: number,
    event: TaskEvent,
    statusMessage?: string,
  ): Promise<FunctionResult<Task, EntityNotFoundError | StatusChangeError>>;

  deleteById(workerId: string): Promise<void>;
  deleteByScope(scope: Scope): Promise<string[]>;
  deleteResultById(workerId: string, taskId: number): Promise<void>;
}

export interface FSHandleRepository {
  getAll(): Promise<FSHandle[]>;
  put(handle: FSHandleDTO): Promise<FSHandle>;
}

export interface ModifierChainRepository {
  getAll(): Promise<ModifierChain[]>;
  getById(id: string): Promise<FunctionResult<ModifierChain, EntityNotFoundError>>;
  getByName(name: string): Promise<FunctionResult<ModifierChain, EntityNotFoundError>>;

  add(chain: ModifierChainDTO): Promise<ModifierChain>;

  put(chain: ModifierChainDTO): Promise<ModifierChain>;

  delete(id: string): Promise<void>;
}

export interface ProjectRepository {
  getAll(): Promise<Project[]>;
  getById(id: string): Promise<FunctionResult<Project, EntityNotFoundError>>;

  add(project: ProjectDTO): Promise<Project>;

  addSource(
    projectId: string,
    sourceId: string,
  ): Promise<FunctionResult<void, NotFoundError | SourceAlreadyInProjectError>>;
}
