/* eslint-disable @typescript-eslint/no-misused-promises */
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { LLMProfile } from '@/data/models/LLMProfile';
import { FormProps } from '@/hooks/ui/useDialog';
import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

const STORAGE_KEY = 'llm-profiles';
const LAST_USED_STORAGE_KEY = 'lastUsedLlmProfile';

function loadProfiles(): LLMProfile[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? (parsed as LLMProfile[]) : [];
  } catch {
    return [];
  }
}

function loadLastUsedProfileId(profiles: LLMProfile[]): string {
  // Le dernier profil soumis n'est retenu que s'il existe encore ; sinon,
  // repli sur le choix unique éventuel.
  const lastUsed = localStorage.getItem(LAST_USED_STORAGE_KEY);
  if (lastUsed !== null && profiles.some((profile) => profile.id === lastUsed)) return lastUsed;
  return profiles.length === 1 ? profiles[0].id : '';
}

const schema = z.object({
  profileId: z.string().min(1),
});

const SelectLlmForm = ({ formRef, setCanSubmit, onResult }: FormProps<string>) => {
  const { t } = useTranslation();
  const [profiles] = useState<LLMProfile[]>(loadProfiles);

  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { profileId: loadLastUsedProfileId(profiles) },
    mode: 'onChange',
  });

  useEffect(() => {
    setCanSubmit(form.formState.isValid);
  }, [form.formState.isValid, setCanSubmit]);

  function onSubmit(values: z.infer<typeof schema>) {
    localStorage.setItem(LAST_USED_STORAGE_KEY, values.profileId);
    onResult?.(values.profileId);
  }

  return (
    <Form {...form}>
      <form ref={formRef} onSubmit={form.handleSubmit(onSubmit)}>
        <FormField
          control={form.control}
          name='profileId'
          required
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('form_label_select_llm_profile')}</FormLabel>
              <Select onValueChange={field.onChange} defaultValue={field.value}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue placeholder={t('form_placeholder_select_llm_profile')} />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {profiles.map((profile) => (
                    <SelectItem key={profile.id} value={profile.id}>
                      {profile.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />
      </form>
    </Form>
  );
};

export default SelectLlmForm;
