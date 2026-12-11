/* eslint-disable @typescript-eslint/no-misused-promises */
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { LLM_REASONING_EFFORTS, LLMProfile } from '@/data/models/LLMProfile';
import { FormProps } from '@/hooks/ui/useDialog';
import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useMemo } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

// Valeur du Select signifiant « ne pas envoyer reasoning_effort » ; les
// SelectItem radix n'acceptent pas de value vide.
const REASONING_AUTO = 'auto' as const;
const REASONING_OPTIONS = [REASONING_AUTO, ...LLM_REASONING_EFFORTS] as const;

const extraBodySchema = z.string().trim();

// '' = pas d'extraBody ; sinon un objet JSON (ni tableau, ni primitive) est requis.
function parseExtraBody(raw: string): Record<string, unknown> | undefined {
  if (raw === '') {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

type LLMProfileFormShape = {
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort: (typeof REASONING_OPTIONS)[number];
  extraBodyJson: string;
};

// Ce que le dialogue persiste dans le profil (les valeurs du formulaire sont
// transformées : le select « auto » et le JSON brut du textarea n'y vivent pas).
export type LLMProfileFormValues = Omit<LLMProfile, 'id'>;

interface LLMProfileFormProps extends FormProps<LLMProfileFormValues> {
  defaultValues?: Partial<LLMProfile>;
}

const LLMProfileForm = ({
  formRef,
  setCanSubmit,
  onResult,
  defaultValues,
}: LLMProfileFormProps) => {
  const { t } = useTranslation();

  // Schéma local : le message du refine doit être traduit au rendu (même
  // convention que UpdateSourceNameForm).
  const formSchema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1),
        baseUrl: z.string().trim().min(1),
        apiKey: z.string(),
        model: z.string().trim().min(1),
        reasoningEffort: z.enum(REASONING_OPTIONS),
        extraBodyJson: extraBodySchema.refine(
          (value) => value === '' || parseExtraBody(value) !== undefined,
          { error: t('form_error_llm_profile_extra_body') },
        ),
      }),
    [t],
  );

  const form = useForm<LLMProfileFormShape>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      name: defaultValues?.name ?? '',
      baseUrl: defaultValues?.baseUrl ?? '',
      apiKey: defaultValues?.apiKey ?? '',
      model: defaultValues?.model ?? '',
      reasoningEffort: defaultValues?.reasoningEffort ?? REASONING_AUTO,
      extraBodyJson: defaultValues?.extraBody
        ? JSON.stringify(defaultValues.extraBody, null, 2)
        : '',
    },
    mode: 'onChange',
  });

  useEffect(() => {
    setCanSubmit(form.formState.isValid);
  }, [form.formState.isValid, setCanSubmit]);

  function onSubmit(values: LLMProfileFormShape) {
    const { reasoningEffort, extraBodyJson, ...profile } = values;

    onResult?.({
      ...profile,
      ...(reasoningEffort !== REASONING_AUTO && { reasoningEffort }),
      ...(parseExtraBody(extraBodyJson) !== undefined && {
        extraBody: parseExtraBody(extraBodyJson),
      }),
    });
  }

  return (
    <Form {...form}>
      <form ref={formRef} onSubmit={form.handleSubmit(onSubmit)} className='w-full space-y-4'>
        <FormField
          control={form.control}
          name='name'
          required
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('form_label_llm_profile_name')}</FormLabel>
              <FormControl>
                <Input {...field} autoFocus />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name='baseUrl'
          required
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('form_label_llm_profile_base_url')}</FormLabel>
              <FormControl>
                <Input {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name='apiKey'
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('form_label_llm_profile_api_key')}</FormLabel>
              <FormControl>
                <Input {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name='model'
          required
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('form_label_llm_profile_model')}</FormLabel>
              <FormControl>
                <Input {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name='reasoningEffort'
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('form_label_llm_profile_reasoning_effort')}</FormLabel>
              <Select value={field.value} onValueChange={field.onChange}>
                <FormControl>
                  <SelectTrigger ref={field.ref} onBlur={field.onBlur} className='w-full'>
                    <SelectValue />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {REASONING_OPTIONS.map((option) => (
                    <SelectItem key={option} value={option}>
                      {t(`llm_reasoning_effort_${option}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormDescription>
                {t('form_description_llm_profile_reasoning_effort')}
              </FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name='extraBodyJson'
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('form_label_llm_profile_extra_body')}</FormLabel>
              <FormControl>
                <Textarea {...field} rows={4} className='font-mono text-xs' />
              </FormControl>
              <FormDescription>{t('form_description_llm_profile_extra_body')}</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
      </form>
    </Form>
  );
};

export default LLMProfileForm;
