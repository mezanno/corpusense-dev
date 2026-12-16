/**
 * Issue #4 (docs/plan-issue-4.md §4.1–4.3, docs/lots-issue-4.md lots 3–4) —
 * dialogue « Quels fichiers locaux embarquer ? », monté via le registre de
 * `useDialog` et chaîné depuis `ExportCollectionForm` depuis le lot 4 (les
 * exports purement distants ne le voient jamais).
 *
 * Comportement verrouillé ici :
 * - liste des fichiers RÉFÉRENCÉS par les manifestes des sources locales des
 *   collections sélectionnées (collecte non réécrite :
 *   `collectReferencedLocalFiles`), groupée par source, tous cochés par défaut ;
 * - taille par fichier et taille totale sélectionnée (la somme sert
 *   d'avertissement de prévention du plafond §4.4) ;
 * - indication des canevas impactés par ligne (canvas dont le body ou la
 *   vignette pointe sur le fichier) ;
 * - permission de lecture demandée à l'ouverture (chaîne `queryPermission` →
 *   `requestPermission` de `getFile`, cf. `data/utils/canvas.ts`) ; refus →
 *   état d'erreur bloquant avec repli « exporter sans les fichiers locaux »
 *   (§4.2). Échap/fermeture = même repli côté appeleur (lot 4, §6).
 *
 * Surface de callbacks (fixée au lot 3, consommée au lot 4) : `onConfirm(selection)`
 * avec, par source locale, les chemins retenus relatifs à `<folderName>/`
 * (tableau vide = tout décoché, « partiel déclaré » §4.3) ; `onFallback()` pour
 * le repli, qui ferme aussi le dialogue (pas de soumission de formulaire).
 * Depuis le lot 4, soumettre une sélection partielle exige une **confirmation
 * unique avant génération** (§4.3) : le premier clic mène un avertissement
 * inline nommant les canevas exclus, la confirmation (bouton ou seconde
 * soumission) produit le ZIP ; le dialogue ne se rouvrant pas à l'identique
 * (slot unique de l'`AlertDialogContext`), cette confirmation est inline et non
 * un dialogue de plus.
 */
import Loading from '@/components/common/Loading';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { getFile, getLabel } from '@/data/utils/canvas';
import { collectReferencedLocalFiles, LocalFilesSelection } from '@/data/utils/collectionArchive';
import { FilePermissionDeniedError } from '@/data/utils/errors';
import { MAX_LOCAL_FILES_SIZE } from '@/hooks/data/collections/useCollectionIO';
import { useCollectionLocalSources } from '@/hooks/data/collections/useCollectionLocalSources';
import { FormProps } from '@/hooks/ui/useDialog';
import { getErrorMessage } from '@/utils/utils';
import { AnnotationPage, Canvas, Manifest } from '@iiif/presentation-3';
import { FormEvent, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Résultat du dialogue dans le registre (`expectsResult`), consommé au lot 4. */
export type ExportLocalFilesDialogResult =
  | { includeLocalFiles: true; selection: LocalFilesSelection }
  | { includeLocalFiles: false };

type ExportLocalFilesFormProps = FormProps<ExportLocalFilesDialogResult> & {
  collectionIds: string[];
  /** Confirmation de la sélection (dialogue fermé par l'appelant via la soumission). */
  onConfirm: (selection: LocalFilesSelection) => void;
  /** Repli « exporter sans les fichiers locaux » (plan §4.2). */
  onFallback: () => void;
};

type LocalFileRow = { path: string; size: number; canvases: string[] };
type LocalSourceRow = {
  sourceId: string;
  sourceName: string;
  folderName: string;
  files: LocalFileRow[];
};

type Phase =
  | { kind: 'loading' }
  | { kind: 'ready'; sources: LocalSourceRow[] }
  | { kind: 'permission-error'; folderName: string }
  | { kind: 'read-error'; folderName: string; message: string };

// Unités de taille en base 10, cohérentes avec le plafond §4.4 documenté en Mo
// (`MAX_LOCAL_FILES_SIZE / 1_000_000`) ; la valeur numérique est localisée,
// l'unité porte une clé i18n fr/en.
const SIZE_UNITS = [
  { key: 'unit_size_gb', divisor: 1_000_000_000 },
  { key: 'unit_size_mb', divisor: 1_000_000 },
  { key: 'unit_size_kb', divisor: 1_000 },
  { key: 'unit_size_bytes', divisor: 1 },
] as const;
const numberFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

/**
 * Par fichier référencé (nom relatif à `<folderName>/), les libellés des
 * canevas qui y pointent — body des annotations de peinture ou vignette
 * (ids `<folderName>/<fichier>`, cf. `usePdfConverter.generateManifest`).
 */
const referencedCanvasesByFile = (
  manifest: Manifest,
  folderName: string,
): Map<string, string[]> => {
  const prefix = `${folderName}/`;
  const byFile = new Map<string, string[]>();
  const add = (resourceId: unknown, canvasLabel: string): void => {
    if (typeof resourceId !== 'string' || !resourceId.startsWith(prefix)) {
      return;
    }
    const relative = resourceId.slice(prefix.length);
    if (relative.length === 0) {
      return;
    }
    const labels = byFile.get(relative) ?? [];
    if (!labels.includes(canvasLabel)) {
      labels.push(canvasLabel);
      byFile.set(relative, labels);
    }
  };
  const resourceIdOf = (node: unknown): unknown =>
    typeof node === 'object' && node !== null ? (node as { id?: unknown }).id : undefined;
  for (const canvas of manifest.items ?? []) {
    const label = getLabel(canvas);
    for (const page of (canvas as Partial<Canvas>).items ?? []) {
      for (const annotation of (page as Partial<AnnotationPage>).items ?? []) {
        const body = annotation.body;
        if (Array.isArray(body)) {
          body.forEach((element) => add(resourceIdOf(element), label));
        } else {
          add(resourceIdOf(body), label);
        }
      }
    }
    for (const thumbnail of (canvas as Partial<Canvas>).thumbnail ?? []) {
      add(thumbnail.id, label);
    }
  }
  return byFile;
};

const ExportLocalFilesForm = ({
  formRef,
  setCanSubmit,
  closeDialog,
  collectionIds,
  onConfirm,
  onFallback,
}: ExportLocalFilesFormProps) => {
  const { t } = useTranslation();
  const { localSources, isLoading } = useCollectionLocalSources(collectionIds);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [checkedBySource, setCheckedBySource] = useState<Record<string, Set<string>>>({});
  // Étape de confirmation unique du partiel déclaré (§4.3, lot 4) : le premier
  // essai de soumission avec des fichiers décochés ne fait que dérouler
  // l'avertissement.
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(false);
  const baseId = useId();

  // Ouverture du dialogue : permission puis tailles des fichiers référencés.
  // `getFile` porte la chaîne §4.2 (`queryPermission` → `requestPermission`,
  // repli sur les poignées en mémoire) ; le premier refus/échec de lecture met
  // le dialogue en état bloquant, la liste n'est pas rendue.
  useEffect(() => {
    if (isLoading) {
      return;
    }
    let cancelled = false;
    void (async () => {
      const rows: LocalSourceRow[] = [];
      for (const source of localSources) {
        if (source.content.type !== 'local') {
          continue;
        }
        const { folderName, manifestName, outputDirectoryHandle } = source.content.localFile;
        const canvasesByFile = referencedCanvasesByFile(source.content.manifest, folderName);
        const files: LocalFileRow[] = [];
        for (const path of collectReferencedLocalFiles(
          source.content.manifest,
          folderName,
          manifestName,
        )) {
          try {
            const file = await getFile(`${folderName}/${path}`, outputDirectoryHandle);
            files.push({ path, size: file.size, canvases: canvasesByFile.get(path) ?? [] });
          } catch (error) {
            if (!cancelled) {
              setPhase(
                error instanceof FilePermissionDeniedError
                  ? { kind: 'permission-error', folderName }
                  : {
                      kind: 'read-error',
                      folderName,
                      message: getErrorMessage(error),
                    },
              );
            }
            return;
          }
        }
        rows.push({
          sourceId: source.id,
          sourceName: source.name,
          folderName,
          files,
        });
      }
      if (cancelled) {
        return;
      }
      // Tous cochés par défaut (plan §4.1).
      setCheckedBySource(
        Object.fromEntries(
          rows.map((row) => [row.sourceId, new Set(row.files.map((file) => file.path))]),
        ),
      );
      setPhase({ kind: 'ready', sources: rows });
    })();
    return () => {
      cancelled = true;
    };
  }, [isLoading, localSources]);

  useEffect(() => {
    setCanSubmit(phase.kind === 'ready');
  }, [phase, setCanSubmit]);

  const totals = useMemo(() => {
    if (phase.kind !== 'ready') {
      return { selectedSize: 0, selectedCount: 0, totalCount: 0 };
    }
    let selectedSize = 0;
    let selectedCount = 0;
    let totalCount = 0;
    for (const source of phase.sources) {
      const checked = checkedBySource[source.sourceId];
      for (const file of source.files) {
        totalCount += 1;
        if (checked?.has(file.path) === true) {
          selectedCount += 1;
          selectedSize += file.size;
        }
      }
    }
    return { selectedSize, selectedCount, totalCount };
  }, [phase, checkedBySource]);

  const formatSize = (bytes: number): string => {
    const unit =
      SIZE_UNITS.find((candidate) => bytes >= candidate.divisor) ??
      SIZE_UNITS[SIZE_UNITS.length - 1];
    return t(unit.key, { size: numberFormatter.format(bytes / unit.divisor) });
  };

  const toggleFile = (sourceId: string, path: string): void => {
    setCheckedBySource((previous) => {
      const next = new Set(previous[sourceId]);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return { ...previous, [sourceId]: next };
    });
  };

  const buildSelection = (): LocalFilesSelection | undefined => {
    if (phase.kind !== 'ready') {
      return undefined;
    }
    const selection: LocalFilesSelection = {};
    for (const source of phase.sources) {
      const checked = checkedBySource[source.sourceId];
      selection[source.sourceId] = source.files
        .filter((file) => checked?.has(file.path) === true)
        .map((file) => file.path);
    }
    return selection;
  };

  // Canevas dont une page/vignette référencée est décochée : ce qu'avertira
  // l'import (§5.6), énoncé ici à la confirmation unique (§4.3).
  const excludedCanvases = useMemo(() => {
    if (phase.kind !== 'ready') {
      return [];
    }
    const labels: string[] = [];
    for (const source of phase.sources) {
      const checked = checkedBySource[source.sourceId];
      for (const file of source.files) {
        if (checked?.has(file.path) !== true) {
          for (const label of file.canvases) {
            if (!labels.includes(label)) {
              labels.push(label);
            }
          }
        }
      }
    }
    return labels;
  }, [phase, checkedBySource]);

  const isPartial = totals.selectedCount < totals.totalCount;

  const submitSelection = (): void => {
    const selection = buildSelection();
    if (selection !== undefined) {
      onConfirm(selection);
    }
  };

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (phase.kind !== 'ready') {
      return;
    }
    if (isPartial && !awaitingConfirmation) {
      setAwaitingConfirmation(true);
      return;
    }
    submitSelection();
  }

  const handleFallback = (): void => {
    onFallback();
    closeDialog?.();
  };

  return (
    <div className='flex flex-col space-y-2 p-2'>
      <p className='text-sm text-muted-foreground'>{t('form_description_export_local_files')}</p>
      {phase.kind === 'loading' && <Loading />}
      {(phase.kind === 'permission-error' || phase.kind === 'read-error') && (
        <p role='alert' className='text-sm text-destructive'>
          {phase.kind === 'permission-error'
            ? t('error_export_local_files_permission', { folder: phase.folderName })
            : t('error_export_local_files_read', {
                folder: phase.folderName,
                error: phase.message,
              })}
        </p>
      )}
      {phase.kind === 'ready' && (
        <div className='space-y-2'>
          <form ref={formRef} onSubmit={handleSubmit} className='space-y-2'>
            {phase.sources.length === 0 ? (
              <p>{t('info_export_local_files_none')}</p>
            ) : (
              phase.sources.map((source) => (
                <fieldset
                  key={source.sourceId}
                  className='space-y-1 rounded-md border border-input p-2'
                >
                  <legend className='px-1 text-sm font-medium'>{source.sourceName}</legend>
                  <p className='text-xs text-muted-foreground'>
                    {t('label_export_local_files_folder', { folder: source.folderName })}
                  </p>
                  {source.files.map((file) => {
                    const id = `${baseId}-${source.sourceId}-${file.path}`;
                    return (
                      <div key={file.path} className='flex items-start gap-2'>
                        <Checkbox
                          id={id}
                          className='mt-0.5'
                          checked={checkedBySource[source.sourceId]?.has(file.path) === true}
                          onCheckedChange={() => toggleFile(source.sourceId, file.path)}
                        />
                        <div className='flex flex-col gap-0.5'>
                          <Label htmlFor={id}>
                            {file.path}
                            <span className='font-normal text-muted-foreground'>
                              — {formatSize(file.size)}
                            </span>
                          </Label>
                          {file.canvases.length > 0 && (
                            <span className='text-xs text-muted-foreground'>
                              {t('form_label_export_local_file_canvases')}{' '}
                              {file.canvases.join(', ')}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </fieldset>
              ))
            )}
          </form>
          <p className='text-sm'>
            {t('label_export_local_files_summary', {
              selected: numberFormatter.format(totals.selectedCount),
              total: numberFormatter.format(totals.totalCount),
            })}{' '}
            — {t('label_export_local_files_total', { size: formatSize(totals.selectedSize) })}
          </p>
          {totals.selectedSize > MAX_LOCAL_FILES_SIZE && (
            <p className='text-sm text-warning'>
              {t('warning_export_local_files_size', {
                limit: numberFormatter.format(MAX_LOCAL_FILES_SIZE / 1_000_000),
              })}
            </p>
          )}
          {isPartial && awaitingConfirmation && (
            <div className='flex flex-col gap-1' role='status'>
              <p className='text-sm text-warning'>
                {t('warning_export_local_partial', { canvases: excludedCanvases.join(', ') })}
              </p>
              <Button variant='warning' size='soft' onClick={submitSelection}>
                {t('btn_confirm_partial_export')}
              </Button>
            </div>
          )}
        </div>
      )}
      <Button
        variant='warning'
        size='soft'
        onClick={handleFallback}
        disabled={phase.kind === 'loading'}
      >
        {t('btn_export_without_local_files')}
      </Button>
    </div>
  );
};

export default ExportLocalFilesForm;
