import { LLMProfile } from '@/data/models/LLMProfile';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import LLMProfileForm from '../LLMProfileForm';

const PROFILE_FIELDS = {
  name: 'Profil',
  baseUrl: 'https://example.org/v1',
  apiKey: 'cle',
  model: 'modele-1',
};

const renderForm = (defaultValues?: Partial<LLMProfile>) => {
  const formRef = createRef<HTMLFormElement>();
  const onResult = vi.fn();
  const setCanSubmit = vi.fn();

  render(
    <LLMProfileForm
      formRef={formRef}
      setCanSubmit={setCanSubmit}
      onResult={onResult}
      defaultValues={defaultValues}
    />,
  );

  return { formRef, onResult };
};

describe('LLMProfileForm', () => {
  // Radix Select appelle scrollIntoView sur les options (absent de jsdom),
  // même stub que CollectionMetadataForm.test.
  Element.prototype.scrollIntoView = vi.fn();

  it('omet reasoningEffort et extraBody par défaut', async () => {
    const { formRef, onResult } = renderForm(PROFILE_FIELDS);

    fireEvent.submit(formRef.current!);

    await waitFor(() => expect(onResult).toHaveBeenCalledTimes(1));
    expect(onResult).toHaveBeenCalledWith(PROFILE_FIELDS);
  });

  it('transforme un effort autre que « auto » en champ du profil', async () => {
    const user = userEvent.setup();
    const { formRef, onResult } = renderForm(PROFILE_FIELDS);

    const select = screen.getByRole('combobox', {
      name: 'form_label_llm_profile_reasoning_effort',
    });
    select.focus();
    await user.keyboard('{Enter}');
    // auto → none → off
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');

    fireEvent.submit(formRef.current!);

    await waitFor(() => expect(onResult).toHaveBeenCalledTimes(1));
    expect(onResult).toHaveBeenCalledWith({ ...PROFILE_FIELDS, reasoningEffort: 'off' });
  });

  it('persiste extraBody en objet JSON parsé', async () => {
    const { formRef, onResult } = renderForm(PROFILE_FIELDS);

    // fireEvent.change plutôt que user.type : les accolades du JSON sont des
    // touches spéciales pour le parseur clavier de user-event.
    fireEvent.change(screen.getByLabelText('form_label_llm_profile_extra_body'), {
      target: { value: '{"chat_template_kwargs":{"enable_thinking":false}}' },
    });

    fireEvent.submit(formRef.current!);

    await waitFor(() => expect(onResult).toHaveBeenCalledTimes(1));
    expect(onResult).toHaveBeenCalledWith({
      ...PROFILE_FIELDS,
      extraBody: { chat_template_kwargs: { enable_thinking: false } },
    });
  });

  it('refuse une valeur qui n’est pas un objet JSON', async () => {
    const { formRef, onResult } = renderForm(PROFILE_FIELDS);

    fireEvent.change(screen.getByLabelText('form_label_llm_profile_extra_body'), {
      target: { value: '[1,2]' },
    });

    fireEvent.submit(formRef.current!);

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('form_error_llm_profile_extra_body'),
    );
    expect(onResult).not.toHaveBeenCalled();
  });

  it('préremplit les champs étendus à partir d’un profil existant', async () => {
    const { formRef, onResult } = renderForm({
      ...PROFILE_FIELDS,
      reasoningEffort: 'minimal',
      extraBody: { foo: 'bar' },
    });

    fireEvent.submit(formRef.current!);

    await waitFor(() => expect(onResult).toHaveBeenCalledTimes(1));
    expect(onResult).toHaveBeenCalledWith({
      ...PROFILE_FIELDS,
      reasoningEffort: 'minimal',
      extraBody: { foo: 'bar' },
    });
  });
});
