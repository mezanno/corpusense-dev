import LoggerPanel from '@/components/common/logger/LoggerPanel';
import ProgressPanel from '@/components/common/logger/ProgressPanel';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
} from '@/components/ui/form';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ExportCollectionOptions, useCollectionIO } from '@/hooks/data/collections/useCollectionIO';
import { useCollectionLocalSources } from '@/hooks/data/collections/useCollectionLocalSources';
import { useCollections } from '@/hooks/data/collections/useCollections';
import useDialog, { FormProps } from '@/hooks/ui/useDialog';
import useProgressLogger from '@/hooks/ui/useLogger';
import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useRef } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import z from 'zod';

type ExportCollectionFormProps = FormProps & {
  collectionIds: string[];
  /**
   * Issue #4, lot 4 — voie « différée » du chaînage : le dialogue chaîné
   * (`exportLocalFiles`) a REMPLACÉ celui-ci (slot unique de l'`AlertDialogContext`,
   * ce formulaire est donc démonté pendant la sélection). À la résolution, la
   * sélection est re-passée à une nouvelle ouverture de ce dialogue, `deferredOptions`
   * en poche : cette instance ne rend que les panneaux de progression/logs et
   * lance l'export à son montage, le bilan reste donc visible (« fin du faux
   * succès », plan §5.6) au lieu de se perdre avec le composant démonté.
   */
  deferredOptions?: ExportCollectionOptions;
};

const schema = z.object({
  annotations: z.boolean().optional(),
  model: z.boolean().optional(),
  workers: z.boolean().optional(),
  workersScope: z.enum(['collection', 'all']).optional(),
  manifest: z.boolean().optional(),
});

type FormValues = z.infer<typeof schema>;

const ExportCollectionForm = ({
  collectionIds,
  formRef,
  setCanSubmit,
  deferredOptions,
}: ExportCollectionFormProps) => {
  const { t } = useTranslation();
  const { logs, progress, setProgress, status, setStatus, addLog } = useProgressLogger();
  const { exportCollections } = useCollectionIO({
    setStatus,
    setProgress,
    addLog,
  });
  const { openForm } = useDialog();

  // Détection du chaînage (§4.1) : les CONTENTS des sources suffisent — la
  // poignée locale n'est jamais touchée ici (aucune lecture disque).
  const { localSources, isLoading } = useCollectionLocalSources(collectionIds);

  const { collections } = useCollections();
  const selectedCollections = collections.filter((c) => collectionIds.includes(c.id));

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      annotations: true,
      model: true,
      workers: true,
      workersScope: 'collection',
      manifest: false,
    },
  });

  // La voie différée n'a rien à soumettre : bouton de confirmation neutralisé,
  // export lancé une fois (montage StrictMode inclus).
  const deferredStarted = useRef(false);
  useEffect(() => {
    if (deferredOptions === undefined) {
      return;
    }
    setCanSubmit(false);
    if (deferredStarted.current) {
      return;
    }
    deferredStarted.current = true;
    void exportCollections(collectionIds, deferredOptions);
  }, [deferredOptions, collectionIds, exportCollections, setCanSubmit]);

  // La détection pilote le bouton : soumettre pendant le chargement des
  // contents ferait sauter l'étape de sélection sur une collection locale.
  useEffect(() => {
    if (deferredOptions === undefined) {
      setCanSubmit(!isLoading);
    }
  }, [isLoading, deferredOptions, setCanSubmit]);

  async function onSubmit(values: FormValues) {
    if (localSources.length === 0) {
      // Parcours sans local : strictement comme aujourd'hui, sans étape ni prompt.
      await exportCollections(collectionIds, values);
      return;
    }
    // Chaînage (plan §4.1, §6) : le dialogue chaîné remplace cette instance ;
    // sa résolution (ou l'absence de résolution, Échap/Annuler = repli §6)
    // rouvre ce dialogue en voie différée pour que l'export et son bilan
    // vivent dans un composant monté.
    const result = await openForm('exportLocalFiles', { collectionIds });
    const localOptions: Pick<ExportCollectionOptions, 'includeLocalFiles' | 'localFilesSelection'> =
      result?.includeLocalFiles === true
        ? { includeLocalFiles: true, localFilesSelection: result.selection }
        : { includeLocalFiles: false };
    void openForm('exportCollection', {
      collectionIds,
      deferredOptions: { ...values, ...localOptions },
    });
  }

  const workersChecked = useWatch({ control: form.control, name: 'workers' });

  // Voie différée (chaînage du lot 4) : plus de champs — la sélection est déjà
  // faite — seul le bilan d'export vit ici, dans un composant monté.
  if (deferredOptions !== undefined) {
    return (
      <div className='flex flex-col space-y-2 p-2'>
        <p className='text-sm text-muted-foreground'>
          {t('form_description_export_collection', {
            names: selectedCollections.map((c) => c.name),
          })}
        </p>
        {(status === 'processing' || progress > 0) && <ProgressPanel progress={progress} />}
        {(status === 'processing' || logs.length > 0) && <LoggerPanel logs={logs} />}
      </div>
    );
  }

  return (
    <div className='flex flex-col space-y-2 p-2'>
      <Form {...form}>
        <form
          className='space-y-2'
          ref={formRef}
          // eslint-disable-next-line @typescript-eslint/no-misused-promises
          onSubmit={form.handleSubmit(onSubmit)}
        >
          <FormDescription>
            {t('form_description_export_collection', {
              names: selectedCollections.map((c) => c.name),
            })}
          </FormDescription>
          <FormField
            control={form.control}
            name='annotations'
            render={({ field }) => (
              <FormItem className='flex'>
                <FormControl>
                  <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                </FormControl>
                <FormLabel>{t('form_label_include_annotations')}</FormLabel>
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name='model'
            render={({ field }) => (
              <FormItem className='flex'>
                <FormControl>
                  <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                </FormControl>
                <FormLabel>{t('form_label_include_model')}</FormLabel>
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name='workers'
            render={({ field }) => (
              <FormItem className='flex'>
                <FormControl>
                  <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                </FormControl>
                <FormLabel>{t('form_label_include_workers')}</FormLabel>
              </FormItem>
            )}
          />
          {workersChecked === true && (
            <FormField
              control={form.control}
              name='workersScope'
              render={({ field }) => (
                <FormItem className='ml-6'>
                  <FormControl>
                    <RadioGroup
                      value={field.value}
                      onValueChange={field.onChange}
                      className='flex gap-4'
                    >
                      <FormItem className='flex items-center gap-2'>
                        <FormControl>
                          <RadioGroupItem value='collection' id='workers-scope-collection' />
                        </FormControl>
                        <FormLabel htmlFor='workers-scope-collection'>
                          {t('form_label_workers_scope_collection')}
                        </FormLabel>
                      </FormItem>
                      <FormItem className='flex items-center gap-2'>
                        <FormControl>
                          <RadioGroupItem value='all' id='workers-scope-all' />
                        </FormControl>
                        <FormLabel htmlFor='workers-scope-all'>
                          {t('form_label_workers_scope_all')}
                        </FormLabel>
                      </FormItem>
                    </RadioGroup>
                  </FormControl>
                </FormItem>
              )}
            />
          )}
          <FormField
            control={form.control}
            name='manifest'
            render={({ field }) => (
              <FormItem className='flex'>
                <FormControl>
                  <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                </FormControl>
                <FormLabel>{t('form_label_include_manifest')}</FormLabel>
              </FormItem>
            )}
          />
        </form>
      </Form>
      {(status === 'processing' || progress > 0) && <ProgressPanel progress={progress} />}
      {(status === 'processing' || logs.length > 0) && <LoggerPanel logs={logs} />}
    </div>
  );
};

export default ExportCollectionForm;
