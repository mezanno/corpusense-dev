import { expect, test, type Page } from '@playwright/test';

// Vite resolves the browser-only module URL at runtime; TypeScript cannot infer it.
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
const moduleUrl = '/e2e/helpers/observable-upgrade-browser.ts';

async function setupPage(page: Page) {
  await page.goto('/blank-observable-upgrade');
}

test.beforeEach(async ({ context }) => {
  await context.route('**/blank-observable-upgrade', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
  );
});

test('a normal Dexie connection closes for an upgrade in another tab', async ({ context }) => {
  const old = await context.newPage();
  const modern = await context.newPage();
  await Promise.all([setupPage(old), setupPage(modern)]);
  await old.evaluate(async (url) => {
    const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
    await helper.seedV34();
  }, moduleUrl);
  expect(
    await old.evaluate(async (url) => {
      const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
      return helper.legacyIsOpen();
    }, moduleUrl),
  ).toBe(true);
  const result = await modern.evaluate(async (url) => {
    const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
    return helper.openModern();
  }, moduleUrl);
  expect(result.version).toBe(350);
  expect(result.tag?.label).toBe('Synthetic');
  expect(result.stores).not.toContain('_changes');
  expect(
    await old.evaluate(async (url) => {
      const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
      return helper.legacyIsOpen();
    }, moduleUrl),
  ).toBe(false);
});

test('closing a non-cooperating tab unblocks the upgrade; a fresh tab can reopen', async ({
  context,
}) => {
  const holder = await context.newPage();
  const waiting = await context.newPage();
  await Promise.all([setupPage(holder), setupPage(waiting)]);
  await holder.evaluate(async (url) => {
    const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
    await helper.seedV34();
    helper.closeLegacy();
    await helper.holdNativeConnection();
  }, moduleUrl);
  await waiting.evaluate(async (url) => {
    const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
    helper.startUpgrade();
  }, moduleUrl);
  await expect
    .poll(() =>
      waiting.evaluate(async (url) => {
        const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
        return helper.upgradeState();
      }, moduleUrl),
    )
    .toEqual({ blocked: true, opened: false });
  expect(
    await holder.evaluate(async (url) => {
      const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
      return helper.sawVersionchange();
    }, moduleUrl),
  ).toBe(true);
  await holder.close();
  expect(
    await waiting.evaluate(async (url) => {
      const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
      return helper.upgradeResult();
    }, moduleUrl),
  ).toBe(350);
  await waiting.close();
  const fresh = await context.newPage();
  await setupPage(fresh);
  const result = await fresh.evaluate(async (url) => {
    const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
    return helper.openModern();
  }, moduleUrl);
  expect(result.version).toBe(350);
  expect(result.tag?.label).toBe('Synthetic');
  for (const name of ['_changes', '_syncNodes', '_intercomm', '_uncommittedChanges']) {
    expect(result.stores).not.toContain(name);
  }
});

test('closing both tabs while blocked and reopening the new version completes the upgrade', async ({
  context,
}) => {
  const holder = await context.newPage();
  const waiting = await context.newPage();
  await Promise.all([setupPage(holder), setupPage(waiting)]);
  await holder.evaluate(async (url) => {
    const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
    await helper.seedV34();
    helper.closeLegacy();
    await helper.holdNativeConnection();
  }, moduleUrl);
  await waiting.evaluate(async (url) => {
    const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
    helper.startUpgrade();
  }, moduleUrl);
  await expect
    .poll(() =>
      waiting.evaluate(async (url) => {
        const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
        return helper.upgradeState();
      }, moduleUrl),
    )
    .toEqual({ blocked: true, opened: false });
  await waiting.close();
  await holder.close();
  const fresh = await context.newPage();
  await setupPage(fresh);
  const result = await fresh.evaluate(async (url) => {
    const helper: typeof import('./helpers/observable-upgrade-browser') = await import(url);
    return helper.openModern();
  }, moduleUrl);
  expect(result.version).toBe(350);
  expect(result.tag?.label).toBe('Synthetic');
  for (const name of ['_changes', '_syncNodes', '_intercomm', '_uncommittedChanges']) {
    expect(result.stores).not.toContain(name);
  }
});
