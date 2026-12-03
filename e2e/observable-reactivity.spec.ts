import { expect, test, type Page } from '@playwright/test';
import { installE2ENetwork } from './helpers/network';
import {
  BTN_CREATE,
  COLLECTION_NAME_LABEL,
  CREATE_COLLECTION,
  EMPTY_COLLECTIONS,
} from './helpers/selectors';

async function createCollection(page: Page, name: string) {
  await page.getByRole('button', { name: CREATE_COLLECTION, exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('textbox', { name: COLLECTION_NAME_LABEL }).pressSequentially(name);
  const create = dialog.getByRole('button', { name: BTN_CREATE, exact: true });
  await expect(create).toBeEnabled();
  await create.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('row').filter({ hasText: name })).toBeVisible();
}

test('les collections se réactualisent entre deux onglets Chromium', async ({ context }) => {
  const a = await context.newPage();
  const b = await context.newPage();
  await Promise.all([installE2ENetwork(a), installE2ENetwork(b)]);
  await Promise.all([a.goto('/collections'), b.goto('/collections')]);
  await expect(a.getByText(EMPTY_COLLECTIONS)).toBeVisible();
  await expect(b.getByText(EMPTY_COLLECTIONS)).toBeVisible();

  await createCollection(a, 'Collection depuis A');
  await expect(b.getByRole('row').filter({ hasText: 'Collection depuis A' })).toBeVisible();
  await createCollection(b, 'Collection depuis B');
  await expect(a.getByRole('row').filter({ hasText: 'Collection depuis B' })).toBeVisible();

  await b
    .getByRole('row')
    .filter({ hasText: 'Collection depuis A' })
    .getByRole('button', { name: 'Supprimer', exact: true })
    .click();
  await b.getByRole('alertdialog').getByRole('button', { name: 'Oui', exact: true }).click();
  await expect(b.getByRole('row').filter({ hasText: 'Collection depuis A' })).toHaveCount(0);
  await expect(a.getByRole('row').filter({ hasText: 'Collection depuis A' })).toHaveCount(0);
  await expect(a.getByRole('row').filter({ hasText: 'Collection depuis B' })).toBeVisible();
});
