import { LLMProfile } from '@/data/models/LLMProfile';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SelectLlmForm from '../SelectLlmForm';

const LAST_USED_KEY = 'lastUsedLlmProfile';

const PROFILES: LLMProfile[] = [
  { id: 'p1', name: 'Profil 1', baseUrl: '', apiKey: '', model: '' },
  { id: 'p2', name: 'Profil 2', baseUrl: '', apiKey: '', model: '' },
];

const setup = (profiles: LLMProfile[] = PROFILES) => {
  localStorage.setItem('llm-profiles', JSON.stringify(profiles));
  const formRef = createRef<HTMLFormElement>();
  const onResult = vi.fn();
  const setCanSubmit = vi.fn();
  render(<SelectLlmForm formRef={formRef} setCanSubmit={setCanSubmit} onResult={onResult} />);
  return { formRef, onResult, setCanSubmit };
};

describe('SelectLlmForm', () => {
  // Radix Select appelle scrollIntoView sur les options (absent de jsdom),
  // même stub que CollectionMetadataForm.test.
  Element.prototype.scrollIntoView = vi.fn();

  beforeEach(() => {
    localStorage.clear();
  });

  it('mémorise le profil soumis pour la fois suivante', async () => {
    const user = userEvent.setup();
    const { formRef, onResult } = setup();

    const select = screen.getByRole('combobox', { name: 'form_label_select_llm_profile' });
    select.focus();
    await user.keyboard('{Enter}');
    await user.keyboard('{ArrowDown}{Enter}');

    fireEvent.submit(formRef.current!);

    await waitFor(() => expect(onResult).toHaveBeenCalledTimes(1));
    expect(onResult).toHaveBeenCalledWith('p2');
    expect(localStorage.getItem(LAST_USED_KEY)).toBe('p2');
  });

  it('préselectionne le dernier profil utilisé à la réouverture', async () => {
    localStorage.setItem(LAST_USED_KEY, 'p2');
    const { formRef, onResult } = setup();

    // Aucune interaction : le profil mémorisé doit déjà être la valeur du champ.
    fireEvent.submit(formRef.current!);

    await waitFor(() => expect(onResult).toHaveBeenCalledWith('p2'));
  });

  it('ignore le dernier profil utilisé quand il a été supprimé', async () => {
    localStorage.setItem(LAST_USED_KEY, 'profil-supprime');
    const { formRef, onResult, setCanSubmit } = setup();

    fireEvent.submit(formRef.current!);

    await waitFor(() => expect(setCanSubmit).toHaveBeenLastCalledWith(false));
    expect(onResult).not.toHaveBeenCalled();
  });

  it('retombe sur le profil unique en l’absence d’historique', async () => {
    const { formRef, onResult } = setup([PROFILES[0]]);

    fireEvent.submit(formRef.current!);

    await waitFor(() => expect(onResult).toHaveBeenCalledWith('p1'));
  });
});
