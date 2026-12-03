// Loaded by Vite in isolated, same-origin test pages; never imported by the app.
import Dexie from 'dexie';
import { importDB } from 'dexie-export-import';
import { db } from '../../src/data/repositories/indexeddb/db';

let legacy: Dexie | undefined;
let holder: IDBDatabase | undefined;
let blocked = false;
let opened = false;
let versionchange = false;
let opening: Promise<number> | undefined;

export async function seedV34() {
  const response = await fetch(
    '/src/data/repositories/indexeddb/__tests__/fixtures/observable/v34.json',
  );
  if (!response.ok) throw new Error(`Fixture request failed: ${String(response.status)}`);
  legacy = await importDB(await response.blob());
}

export function legacyIsOpen() {
  return legacy?.isOpen() ?? false;
}

export function closeLegacy() {
  legacy?.close();
}

export async function holdNativeConnection() {
  holder = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('mezanno');
    request.onerror = () => reject(request.error ?? new Error('Unable to open the old connection'));
    request.onsuccess = () => resolve(request.result);
  });
  holder.onversionchange = () => {
    versionchange = true;
  };
}

export function sawVersionchange() {
  return versionchange;
}

export function startUpgrade() {
  db.on('blocked', () => {
    blocked = true;
  });
  opening = db.open().then(() => {
    opened = true;
    return db.backendDB().version;
  });
  // Keep the rejection handled until Playwright awaits the result.
  void opening.catch(() => {});
}

export function upgradeState() {
  return { blocked, opened };
}

export async function upgradeResult() {
  if (!opening) throw new Error('Upgrade not started');
  return opening;
}

export async function openModern() {
  await db.open();
  return {
    version: db.backendDB().version,
    stores: Array.from(db.backendDB().objectStoreNames),
    tag: await db.tags.get('tag-fixture'),
  };
}
