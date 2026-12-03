/**
 * Lot 19 — useDbBackup (cf. docs/roadmap.md, Q11) — séquence de safety-export
 * instituée par la récupération des backups IndexedDB (D-015, docs/DECISIONS.md).
 *
 * Le hook fait trois choses : relayer la sauvegarde/restauration de la base à
 * `databaseRepository.export`/`.import`, tenir l'état d'avancement (`isBusy`,
 * `exportProgress`, `importProgress`) pendant l'opération, et — depuis D-015 —
 * précéder d'un safety-export automatique tout import que le hook n'a pas
 * définitivement rejeté à la lecture d'en-tête : avant d'appeler
 * `repository.import`, le hook lit l'en-tête du fichier (`peakImportFile` +
 * `routeForVersion`, contrat du repository — D-015), exporte la base courante via la frontière
 * `repository.export`, télécharge le blob sous `corpusense-backup-<date>.json` et
 * pousse `toast_safety_export_before_import`. Cet ordre protège les deux chemins
 * destructifs du repository (in-place v32+ avec `clearTablesBeforeImport`, rejeu
 * v30/v31 avec delete + `importDB`) et tout fichier dont le verdict reste
 * inconnu (en-tête illisible ou sans version numérique) ; lui seul — une
 * version lue et hors liste, que le repository rejette de son côté avant de
 * toucher la base — autorise à court-circuiter l'export (correctif « rejet confirmé » de D-015).
 * Ses flux sont couverts ici À LEUR FRONTIÈRE —
 * les méthodes `export`/`import` de la classe repository sont des espions posés sur
 * `IndexedDBDatabaseRepository.prototype` (seule exception admise par le plan pour
 * ce lot : la sémantique dexie-export-import appartient à la campagne Q2, rien
 * n'est réimplementé ici). Tout le reste tourne sur le stack réel : store Redux
 * (toasts `pushInfo`/`pushError` observés dans la slice `events`), base Dexie réelle
 * (graine et relecture par le VRAI repository collections dans le test d'échec
 * d'import), harnais du lot 0.
 *
 * Comportements verrouillés :
 * - export nominal (refactoré via `downloadBlob`, comportement identique) :
 *   progression relayée TALE QUE pendant que l'opération est pendante (`isBusy`
 *   vrai, `exportProgress` égal à l'objet reçu, `importProgress` nul) ; le blob
 *   renvoyé par la frontière est passé IDENTIQUE à `URL.createObjectURL`, un `<a>`
 *   est cliqué avec `download = corpusense-backup-<AAAA-MM-JJ>.json` et un href
 *   `blob:` (pas de date figée — motif seulement, pas de délai artificiel) ;
 *   `revokeObjectURL` une fois ; toast `toast_export_success` ; `isBusy` retombé à
 *   faux et `exportProgress` remis à nul dans le `finally` ;
 * - export en échec : `console.error` + `pushError(toast_export_error)`, AUCUN
 *   appel à `URL.createObjectURL`, aucun clic, pas de toast succès ;
 * - import sans fichier sélectionné : retour anticipé AVANT tout essai —
 *   repository non appelé (ni export ni import), aucun toast, pas de reload, et
 *   l'input n'est PAS réinitialisé (le `finally` n'est pas atteint : caractérisé
 *   tel quel) ;
 * - import nominal chemin in-place : le File est transmis à la frontière PAR
 *   IDENTITÉ d'objet APRÈS que le safety-export a résolu (suite « export-done,
 *   import-called » verrouillée sur les DEUX routes destructrices, v30 et v33) ;
 *   progression d'import et `isBusy` pendant l'opération ; toasts
 *   `toast_safety_export_before_import` puis `toast_import_success`, puis
 *   `window.location.reload` exactement une fois ; en `finally`, `importProgress`
 *   remis à nul ET `importInputRef.current.value` vidé (l'utilisateur peut
 *   re-sélectionner le même fichier) — sous la garde `if (importInputRef.current)` :
 *   ref non monté, la réinitialisation est sautée sans lever, toasts et reload
 *   compris ;
 * - safety-export en échec : import JAMAIS appelé, aucun téléchargement, aucun
 *   reload, pas de toast succès — `pushError(toast_export_error)` seulement ;
 * - backup v30/v31 (en-tête lu par `peakImportFile`) : `toast_import_replay_started`
 *   additionnel entre le toast de safety-export et le toast de succès (le rejeu
 *   lui-même démarre au reload — contrat du repository) ;
 * - backup à version définitivement rejetée (en-tête lu, version hors liste
 *   supportée, ex. v18) : AUCUN safety-export, aucun téléchargement — mais
 *   `repository.import` est appelé quand même : le rejet vient du `BaseError`
 *   contractuel du repository (D-015), non dupliqué dans le hook ;
 *   `pushError(toast_import_error)`, pas de reload, base intacte ;
 * - en-tête sans verdict (`peakImportFile` lève sur des bytes illisibles OU
 *   résout sans version numérique — un fichier non JSON ne lève pas sous jsdom,
 *   clarinet avale l'erreur de parse et `peakImportFile` rend `{}`) : PAS de
 *   court-circuit, le safety-export garde l'ordre « export résolu → téléchargé
 *   → import appelé » — le repository re-peek et pourrait router en destructif ;
 * - import en échec : `pushError(toast_import_error)` (route in-place) ou
 *   `pushError(toast_import_data_loss)` (route rejeu — la base a pu être vidée
 *   avant l'échec ; le message renvoie au safety-export téléchargé et au runbook
 *   `docs/runbook-recuperation-backup.md`), AUCUN reload (le contrat
 *   de récupération l'exige explicitement), input réinitialisé quand même (il est dans le
 *   `finally` : caractérisé tel quel), base intacte sur le chemin in-place —
 *   vérifiée par relecture via le VRAI repository collections ;
 * - `triggerImportPicker` : clique l'input référencé ; `current` nul →
 *   no-op silencieux (`?.`).
 *
 * Caractérisation S-08 (docs/securite.md) — branche « backup préalable » de la
 * récupération (D-015) : ce chemin est équipé du safety-export systématique
 * que S-08 réclamait. Demeure consigné SANS LÉGITIMER : à la couche hook, le
 * contenu du fichier n'est toujours pas VALIDÉ (l'en-tête n'est lu que pour
 * router, jamais pour rejeter ici), aucun résumé n'est présenté avant import —
 * dès que la frontière réserve, le hook annonce le succès et recharge la page.
 * La validation Zod du schéma et le résumé restent un chantier DISTINCT de Q11
 * (règle 7 du plan).
 *
 * Frontières navigateur (stubbées au bord, seules coutures avec jsdom) :
 * - `window.location.reload` : jsdom 27 définit `reload` en propriété d'instance
 *   NON configurable de `Location` (le `vi.spyOn(window.location, 'reload')` usuel lève) ;
 *   la liaison globale `location` exposée par l'environnement jsdom de vitest est en
 *   revanche reconfigurable — remplacée par une valeur portant l'espion, descriptor
 *   d'origine restauré en `afterEach` (jamais `vi.unstubAllGlobals`, qui emporterait
 *   les stubs de `vitest.setup.ts`). Le hook lit `window.location.reload()` à
 *   l'appel, donc l'espion est bien vu ;
 * - clic d'ancrage du téléchargement : jsdom ne sait pas télécharger (« Not implemented:
 *   navigation ») — `HTMLElement.prototype.click` est stubbé au bord et l'ancre cliquée
 *   est capturée pour vérifier `download`/`href` (précédent : `file-saver` stubbé aux
 *   lots 3 et 15 pour la même raison) ;
 * - `URL.createObjectURL`/`revokeObjectURL` : jsdom en fournit de vrais (blob:nodedata:…)
 *   — enveloppés par `vi.spyOn` SANS les remplacer (précédent `useSource`/`useBlob`),
 *   le blob passé est vérifié par identité ;
 * - input `type=file` : ni `files` (jamais rempli hors sélection utilisateur) ni une
 *   `value` non vide (le navigateur — et jsdom — n'admettent que la chaîne vide en
 *   affectation programmatique) ne sont simulables proprement : propriétés d'instance
 *   `defineProperty`, seuls points fake du DOM, documentées à la fabrique.
 * - lecture d'en-tête par `peakImportFile` : FileReader + `blob.slice` réels sous
 *   jsdom — les scénarios qui comptent sur la version lue utilisent de VRAIS blobs
 *   `DexieExportJsonStructure` (fabrique `exportBlob` ci-dessous, même exemple que
 *   dans `database.import.test.ts`) ; le placeholder
 *   `'{"dexie-export-import-version":4}'` n'est pas un export valide et n'est gardé
 *   là où le fichier est justement arbitraire (S-08).
 *
 * Rien d'autre n'est mocké : pas de Dexie, pas de stockage, pas de délai artificiel,
 * pas de `jest.useFakeTimers` ; la pendaison volontaire des opérations (promesses
 * résolues par le test) est la seule façon d'observer `isBusy` EN COURS d'opération ;
 * `waitFor` ne sert qu'à laisser la séquence peek → safety-export → import
 * s'égrener sur les microtâches avant d'observer l'import pendante.
 * Les tests rapides de ce fichier révélaient le race d'`afterEach` documenté au lot 8
 * (le `db.delete()` de `createTestDb` avorte les liveQuery de montage encore ouverts) :
 * la vidange par relance réelle en base est centralisée dans le harnais depuis le lot 41.
 */
import { Event, EventType } from '@/data/models/event';
import v30 from '@/data/repositories/indexeddb/__tests__/fixtures/observable/v30.json?raw';
import v34 from '@/data/repositories/indexeddb/__tests__/fixtures/observable/v34.json?raw';
import { IndexedDBDatabaseRepository } from '@/data/repositories/indexeddb/database';
import { db } from '@/data/repositories/indexeddb/db';
import { getCollectionRepository } from '@/data/repositories/indexeddb/dbFactory';
import {
  makeCollection,
  renderHookWithHarness,
  resetTestDbBeforeEach,
  seedCollection,
} from '@/hooks/__tests__/harness';
import i18n from '@/i18n';
import { RootState } from '@/state/store';
import { waitFor } from '@testing-library/react';
import type { ExportProgress } from 'dexie-export-import';
import type { ChangeEvent } from 'react';
import { act } from 'react';
import type { MockInstance } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useDbBackup from '../useDbBackup';

resetTestDbBeforeEach();

/* ------------------------------------------------------------------ */
/* Espions de frontière                                                */
/* ------------------------------------------------------------------ */

// Frontière admise par le plan (lot 19) : ces DEUX méthodes seulement sont stubbées.
let exportSpy: MockInstance<
  (progressCallback: (progress: ExportProgress) => boolean) => Promise<Blob>
>;
let importSpy: MockInstance<
  (file: Blob, progressCallback: (progress: ExportProgress) => boolean) => Promise<void>
>;

const reloadSpy = vi.fn<() => void>();

// Blob du safety-export rendu par l'implémentation par défaut de la frontière
// `export` : les chemins d'import n'attendent jamais un vrai `exportDB`.
const SAFETY_BLOB = new Blob(['{"safety-export":true}'], { type: 'application/json' });

// Liaison `location` d'origine (accesseur reconfigurable exposé par l'env jsdom de
// vitest — cf. en-tête) : capturée une fois, restaurée à l'identique en `afterEach`.
// `vi.unstubAllGlobals()` est proscrit ici : il démolirait aussi les stubs globaux
// posés par `vitest.setup.ts` (matchMedia notamment).
const locationDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'location',
) as PropertyDescriptor;

beforeEach(() => {
  exportSpy = vi.spyOn(IndexedDBDatabaseRepository.prototype, 'export');
  importSpy = vi.spyOn(IndexedDBDatabaseRepository.prototype, 'import');
  // Par défaut, le safety-export réussit immédiatement : les tests d'import
  // override cette implémentation quand ils testent justement son échec, et les
  // tests d'export la remplacent par leur scénario.
  exportSpy.mockResolvedValue(SAFETY_BLOB);
  reloadSpy.mockClear();
  // `window.location.reload` n'est pas espionnable sur l'instance jsdom (cf. en-tête) :
  // on remplace la liaison globale `location`, que le hook résout à l'appel.
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    writable: true,
    value: { reload: reloadSpy, href: 'http://localhost/' },
  });
});

afterEach(() => {
  Object.defineProperty(globalThis, 'location', locationDescriptor);
  vi.restoreAllMocks();
});

/** Échantillon de progression en cours d'opération (relayé tel quel par le hook). */
const PROGRESS_PARTIELLE: ExportProgress = {
  totalTables: 4,
  completedTables: 1,
  totalRows: 128,
  completedRows: 37,
  done: false,
};

/* ------------------------------------------------------------------ */
/* Aides locales                                                       */
/* ------------------------------------------------------------------ */

function toasts(state: RootState): Event[] {
  return state.events.allEvents;
}

/**
 * Fichier d'export au vrai format `DexieExportJsonStructure` : `peakImportFile` y lit
 * `data.databaseVersion` (même exemple que
 * `src/data/repositories/indexeddb/__tests__/database.import.test.ts`, adapté en `File`
 * pour la sélection simulée de l'input).
 */
function exportBlob(databaseVersion: number): File {
  return new File(
    [
      JSON.stringify({
        formatName: 'dexie',
        formatVersion: 1,
        data: {
          databaseName: 'mezanno',
          databaseVersion,
          tables: [{ name: 'tags', schema: 'id', rowCount: 0 }],
          data: [{ tableName: 'tags', inbound: true, rows: [] }],
        },
      }),
    ],
    'backup.json',
    { type: 'application/json' },
  );
}

/**
 * Input `type=file` avec une sélection simulée : `files` n'est jamais rempli hors
 * d'une sélection utilisateur réelle (cf. en-tête) ; `value` porte la baseline
 * « fichier déjà sélectionné » que le hook doit vider.
 */
function makeFileInput(files: File[]): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'file';
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  Object.defineProperty(input, 'value', {
    configurable: true,
    writable: true,
    value: 'C:\\fakepath\\backup.json',
  });
  return input;
}

function changeEvent(input: HTMLInputElement): ChangeEvent<HTMLInputElement> {
  return { target: input } as unknown as ChangeEvent<HTMLInputElement>;
}

/** Stub du clic d'ancre au bord navigateur : capture les ancres cliquées (cf. en-tête). */
function captureAnchorClicks(): HTMLAnchorElement[] {
  const anchors: HTMLAnchorElement[] = [];
  vi.spyOn(HTMLElement.prototype, 'click').mockImplementation(function (this: HTMLElement) {
    if (this instanceof HTMLAnchorElement) {
      anchors.push(this);
    }
  });
  return anchors;
}

function renderDbBackup() {
  return renderHookWithHarness(() => useDbBackup());
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

describe('useDbBackup — export à la frontière databaseRepository.export', () => {
  it('nominal : progression relayée et isBusy pendant l’opération, blob relayé tel quel, ancre „corpusense-backup-<date>.json“, toast succès, état retombé', async () => {
    const backupBlob = new Blob(['{"dexie-export-import-version":4}'], {
      type: 'application/json',
    });
    const resolvers: Array<(blob: Blob) => void> = [];
    const pending = new Promise<Blob>((resolve) => {
      resolvers.push(resolve);
    });
    exportSpy.mockImplementation(async (progressCallback) => {
      progressCallback(PROGRESS_PARTIELLE);
      return pending;
    });

    const { result, store, unmount } = renderDbBackup();
    expect(result.current.isBusy).toBe(false);
    expect(result.current.exportProgress).toBeNull();
    expect(result.current.importProgress).toBeNull();

    const clickedAnchors = captureAnchorClicks();
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL');
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL');

    let operation: Promise<void> = Promise.resolve();
    await act(async () => {
      operation = result.current.exportDatabase();
    });
    expect(exportSpy).toHaveBeenCalledTimes(1);
    expect(result.current.isBusy).toBe(true);
    expect(result.current.exportProgress).toEqual(PROGRESS_PARTIELLE);
    expect(result.current.importProgress).toBeNull();

    await act(async () => {
      resolvers[0](backupBlob);
      await operation;
    });

    expect(result.current.isBusy).toBe(false);
    expect(result.current.exportProgress).toBeNull();
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    expect(createObjectUrl).toHaveBeenCalledWith(backupBlob);
    expect(revokeObjectUrl).toHaveBeenCalledTimes(1);
    expect(clickedAnchors).toHaveLength(1);
    expect(clickedAnchors[0].download).toMatch(/^corpusense-backup-\d{4}-\d{2}-\d{2}\.json$/);
    expect(clickedAnchors[0].href).toMatch(/^blob:/);
    expect(toasts(store.getState())).toEqual([
      { message: i18n.t('toast_export_success'), type: EventType.INFO },
    ]);
    expect(importSpy).not.toHaveBeenCalled();
    expect(reloadSpy).not.toHaveBeenCalled();

    unmount();
  });

  it('échec à la frontière : console.error + pushError „toast_export_error“, rien passé à URL.createObjectURL, aucun clic, aucun toast succès', async () => {
    exportSpy.mockImplementation(async () => {
      throw new Error('export refused');
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { result, store, unmount } = renderDbBackup();
    const clickedAnchors = captureAnchorClicks();
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL');

    await act(async () => {
      await result.current.exportDatabase();
    });

    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(createObjectUrl).not.toHaveBeenCalled();
    expect(clickedAnchors).toHaveLength(0);
    expect(toasts(store.getState())).toEqual([
      { message: i18n.t('toast_export_error'), type: EventType.ERROR },
    ]);
    expect(result.current.isBusy).toBe(false);
    expect(result.current.exportProgress).toBeNull();
    expect(reloadSpy).not.toHaveBeenCalled();

    unmount();
  });
});

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

describe('useDbBackup — import à la frontière databaseRepository.import', () => {
  it.each([
    [30, v30],
    [34, v34],
  ] as const)(
    'safety-export réel avant restauration v%i, récupérable après écrasement',
    async (version, fixture) => {
      exportSpy.mockRestore();
      importSpy.mockRestore();
      const realImport = IndexedDBDatabaseRepository.prototype.import;
      const sequence: string[] = [];
      const actualImport = vi
        .spyOn(IndexedDBDatabaseRepository.prototype, 'import')
        .mockImplementation(function (this: IndexedDBDatabaseRepository, file, progress) {
          sequence.push('import');
          return realImport.call(this, file, progress);
        });
      let downloaded: Blob | undefined;
      vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
        if (!(blob instanceof Blob)) throw new Error('Expected backup Blob');
        downloaded = blob;
        return 'blob:safety-test';
      });
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      const anchors: HTMLAnchorElement[] = [];
      vi.spyOn(HTMLElement.prototype, 'click').mockImplementation(function (this: HTMLElement) {
        if (this instanceof HTMLAnchorElement) {
          anchors.push(this);
          sequence.push('download');
        }
      });
      await seedCollection(makeCollection({ id: 'safety-original', name: 'Avant import' }));
      const input = makeFileInput([new File([fixture], 'historic.json')]);
      const { result, store, unmount } = renderDbBackup();
      result.current.importInputRef.current = input;

      await act(async () => {
        await result.current.importDatabase(changeEvent(input));
      });

      expect(sequence).toEqual(['download', 'import']);
      expect(actualImport).toHaveBeenCalledTimes(1);
      expect(anchors[0].download).toMatch(/^corpusense-backup-\d{4}-\d{2}-\d{2}\.json$/);
      expect(downloaded).toBeDefined();
      expect(reloadSpy).toHaveBeenCalledTimes(1);
      expect(toasts(store.getState()).at(-1)).toEqual({
        message: i18n.t('toast_import_success'),
        type: EventType.INFO,
      });
      if (version === 30) await db.open();
      expect(await db.collections.get('safety-original')).toBeUndefined();
      expect(await db.collections.get('content-fixture')).toBeDefined();

      if (!downloaded) throw new Error('Safety export was not downloaded');
      await realImport.call(new IndexedDBDatabaseRepository(), downloaded, () => true);
      expect(await db.collections.get('safety-original')).toMatchObject({ name: 'Avant import' });
      expect(await db.collections.get('content-fixture')).toBeUndefined();
      unmount();
    },
  );

  it('aucun fichier sélectionné : retour anticipé — repository non appelé (safety-export compris), pas de toast, pas de reload, input NON réinitialisé (caractérisation : le finally n’est pas atteint)', async () => {
    const input = makeFileInput([]);
    const { result, store, unmount } = renderDbBackup();
    result.current.importInputRef.current = input;

    await act(async () => {
      await result.current.importDatabase(changeEvent(input));
    });

    expect(importSpy).not.toHaveBeenCalled();
    expect(exportSpy).not.toHaveBeenCalled();
    expect(toasts(store.getState())).toEqual([]);
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(input.value).toBe('C:\\fakepath\\backup.json');
    expect(result.current.isBusy).toBe(false);

    unmount();
  });

  it.each([30, 33])(
    'safety-export déclenché avant tout écrasement, sur la route v%i aussi : export résolu puis téléchargé puis import appelé (suite verrouillée)',
    async (version) => {
      const sequence: string[] = [];
      exportSpy.mockImplementation(async (progressCallback) => {
        progressCallback(PROGRESS_PARTIELLE);
        await Promise.resolve();
        sequence.push('export-done');
        return SAFETY_BLOB;
      });
      importSpy.mockImplementation(async () => {
        sequence.push('import-called');
      });

      const file = exportBlob(version);
      const input = makeFileInput([file]);
      const { result, store, unmount } = renderDbBackup();
      result.current.importInputRef.current = input;
      const clickedAnchors = captureAnchorClicks();

      await act(async () => {
        await result.current.importDatabase(changeEvent(input));
      });

      // L'export a RÉSOLU avant que l'import (destructeur) soit appelé.
      expect(sequence).toEqual(['export-done', 'import-called']);
      expect(exportSpy).toHaveBeenCalledTimes(1);
      expect(importSpy).toHaveBeenCalledTimes(1);
      expect(importSpy.mock.calls[0][0]).toBe(file);
      // Le safety-export est téléchargé sous le nom du backup ordinaire…
      expect(clickedAnchors).toHaveLength(1);
      expect(clickedAnchors[0].download).toMatch(/^corpusense-backup-\d{4}-\d{2}-\d{2}\.json$/);
      // …et l'utilisateur est informé avant l'écrasement.
      const expected = [
        { message: i18n.t('toast_safety_export_before_import'), type: EventType.INFO },
      ];
      if (version === 30) {
        expected.push({ message: i18n.t('toast_import_replay_started'), type: EventType.INFO });
      }
      expect(toasts(store.getState())).toEqual([
        ...expected,
        { message: i18n.t('toast_import_success'), type: EventType.INFO },
      ]);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
      // La progression du safety-export est retombée dans son `finally`.
      expect(result.current.exportProgress).toBeNull();
      expect(result.current.isBusy).toBe(false);
      expect(input.value).toBe('');

      unmount();
    },
  );

  it('backup à version définitivement rejetée (v18, en-tête lu hors liste) : AUCUN safety-export, aucun téléchargement — import appelé quand même, le rejet vient du repository', async () => {
    // Pas d'override d'`import` : le VRAI repository re-peek le fichier et lève
    // le `BaseError` contractuel (D-015) du repository avant toute transaction (le hook ne
    // duplique pas ce message ; seul `console.error` le propage, le toast reste
    // „toast_import_error“). Le court-circuit du safety-export est sûr ici : la
    // base ne sera pas touchée.
    await seedCollection(makeCollection({ id: 'dbb-v18', name: 'Témoin' }));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const file = exportBlob(18);
    const input = makeFileInput([file]);
    const { result, store, unmount } = renderDbBackup();
    result.current.importInputRef.current = input;
    const clickedAnchors = captureAnchorClicks();
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL');

    await act(async () => {
      await result.current.importDatabase(changeEvent(input));
    });

    expect(exportSpy).not.toHaveBeenCalled();
    expect(importSpy).toHaveBeenCalledTimes(1);
    expect(importSpy.mock.calls[0][0]).toBe(file);
    expect(clickedAnchors).toHaveLength(0);
    expect(createObjectUrl).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(String(consoleError.mock.calls[0][1])).toMatch(
      /Unsupported database backup version: 18/,
    );
    expect(toasts(store.getState())).toEqual([
      { message: i18n.t('toast_import_error'), type: EventType.ERROR },
    ]);
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(result.current.isBusy).toBe(false);
    expect(input.value).toBe('');
    // La base courante est restée intacte (garde du repository, antérieure à
    // tout écrasement — vérifiée par relecture comme sur le chemin in-place).
    const read = await getCollectionRepository().getById('dbb-v18');
    expect(read.ok && read.value?.name).toBe('Témoin');

    unmount();
  });

  // Verrou de sûreté du correctif : seule une version NUMÉRIQUE lue dans
  // l'en-tête fonde un verdict. Sans elle — `peakImportFile` lève (bytes UTF-8
  // invalides) OU résout un parse partiel dépourvu de version (les fichiers non
  // JSON ne lèvent pas sous jsdom : clarinet avale l'erreur et `peakImportFile`
  // rend `{}`) — le hook n'a aucun verdict et le repository, qui re-peek le
  // même fichier, pourrait très bien router l'import sur une voie destructive.
  // Le safety-export garde donc l'ordre « export résolu → téléchargé → import
  // appelé » dans les deux sous-cas.
  it.each([
    {
      cas: 'fichier non JSON (peek résout sans version)',
      file: new File(['ceci n’est pas un export dexie'], 'sans-version.json', {
        type: 'application/json',
      }),
    },
    {
      cas: 'bytes UTF-8 invalides (peek lève)',
      file: new File([new Uint8Array([0xff, 0xfe, 0x00, 0x81])], 'illisible.json'),
    },
  ])(
    'en-tête illisible — $cas : le safety-export précède TOUJOURS l’appel à import',
    async ({ file }) => {
      const sequence: string[] = [];
      exportSpy.mockImplementation(async (progressCallback) => {
        progressCallback(PROGRESS_PARTIELLE);
        await Promise.resolve();
        sequence.push('export-done');
        return SAFETY_BLOB;
      });
      importSpy.mockImplementation(async () => {
        sequence.push('import-called');
      });
      // Le second sous-cas loggue « Unreadable backup header » : silencié sans
      // assertion de comptage, le premier sous-cas ne logge rien.
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const input = makeFileInput([file]);
      const { result, store, unmount } = renderDbBackup();
      result.current.importInputRef.current = input;
      const clickedAnchors = captureAnchorClicks();

      await act(async () => {
        await result.current.importDatabase(changeEvent(input));
      });

      expect(sequence).toEqual(['export-done', 'import-called']);
      expect(exportSpy).toHaveBeenCalledTimes(1);
      expect(importSpy).toHaveBeenCalledTimes(1);
      expect(importSpy.mock.calls[0][0]).toBe(file);
      expect(clickedAnchors).toHaveLength(1);
      expect(clickedAnchors[0].download).toMatch(/^corpusense-backup-\d{4}-\d{2}-\d{2}\.json$/);
      expect(toasts(store.getState())).toEqual([
        { message: i18n.t('toast_safety_export_before_import'), type: EventType.INFO },
        { message: i18n.t('toast_import_success'), type: EventType.INFO },
      ]);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
      expect(result.current.exportProgress).toBeNull();
      expect(input.value).toBe('');

      unmount();
    },
  );

  it('échec du safety-export : import JAMAIS appelé, aucun téléchargement, pas de reload, pas de toast succès — pushError „toast_export_error“ seulement', async () => {
    exportSpy.mockRejectedValue(new Error('export refused'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const file = exportBlob(33);
    const input = makeFileInput([file]);
    const { result, store, unmount } = renderDbBackup();
    result.current.importInputRef.current = input;
    const clickedAnchors = captureAnchorClicks();
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL');

    await act(async () => {
      await result.current.importDatabase(changeEvent(input));
    });

    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(exportSpy).toHaveBeenCalledTimes(1);
    expect(importSpy).not.toHaveBeenCalled();
    expect(createObjectUrl).not.toHaveBeenCalled();
    expect(clickedAnchors).toHaveLength(0);
    expect(toasts(store.getState())).toEqual([
      { message: i18n.t('toast_export_error'), type: EventType.ERROR },
    ]);
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(result.current.isBusy).toBe(false);
    // Le `finally` commun atteint : l'input est vidé malgré l'abandon.
    expect(input.value).toBe('');

    unmount();
  });

  it('nominal : fichier passé par identité après le safety-export, progression et isBusy pendant l’opération, toasts puis reload exactement une fois, importInputRef vidé', async () => {
    const file = exportBlob(33);
    const input = makeFileInput([file]);
    const resolvers: Array<() => void> = [];
    const pending = new Promise<void>((resolve) => {
      resolvers.push(resolve);
    });
    importSpy.mockImplementation(async (_file, progressCallback) => {
      progressCallback(PROGRESS_PARTIELLE);
      return pending;
    });

    const { result, store, unmount } = renderDbBackup();
    result.current.importInputRef.current = input;
    captureAnchorClicks();

    let operation: Promise<void> = Promise.resolve();
    await act(async () => {
      operation = result.current.importDatabase(changeEvent(input));
    });
    // La séquence peek → safety-export → import s'égrène sur les microtâches :
    // on attend que l'import ait été appelé, puis on l'observe pendante.
    await waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
    expect(importSpy.mock.calls[0][0]).toBe(file);
    expect(result.current.isBusy).toBe(true);
    expect(result.current.importProgress).toEqual(PROGRESS_PARTIELLE);
    expect(result.current.exportProgress).toBeNull();
    expect(reloadSpy).not.toHaveBeenCalled();

    await act(async () => {
      resolvers[0]();
      await operation;
    });

    expect(result.current.isBusy).toBe(false);
    expect(result.current.importProgress).toBeNull();
    expect(toasts(store.getState())).toEqual([
      { message: i18n.t('toast_safety_export_before_import'), type: EventType.INFO },
      { message: i18n.t('toast_import_success'), type: EventType.INFO },
    ]);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('');

    unmount();
  });

  it('échec à la frontière (route in-place) : pushError „toast_import_error“, AUCUN reload, input réinitialisé quand même (finally), base intacte (relecture par le vrai repository collections)', async () => {
    await seedCollection(makeCollection({ id: 'dbb-collection', name: 'Témoin' }));
    importSpy.mockRejectedValue(new Error('corrupted backup'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const file = exportBlob(33);
    const input = makeFileInput([file]);
    const { result, store, unmount } = renderDbBackup();
    result.current.importInputRef.current = input;
    captureAnchorClicks();

    await act(async () => {
      await result.current.importDatabase(changeEvent(input));
    });

    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(toasts(store.getState())).toEqual([
      { message: i18n.t('toast_safety_export_before_import'), type: EventType.INFO },
      { message: i18n.t('toast_import_error'), type: EventType.ERROR },
    ]);
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(result.current.isBusy).toBe(false);
    expect(result.current.importProgress).toBeNull();
    expect(input.value).toBe('');
    const read = await getCollectionRepository().getById('dbb-collection');
    expect(read.ok && read.value?.name).toBe('Témoin');

    unmount();
  });

  it('échec sur la route rejeu (backup v30) : pushError „toast_import_data_loss“ renvoyant au safety-export et au runbook, AUCUN reload', async () => {
    importSpy.mockRejectedValue(new Error('importDB failed after delete'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const file = exportBlob(30);
    const input = makeFileInput([file]);
    const { result, store, unmount } = renderDbBackup();
    result.current.importInputRef.current = input;
    captureAnchorClicks();

    await act(async () => {
      await result.current.importDatabase(changeEvent(input));
    });

    expect(consoleError).toHaveBeenCalledTimes(1);
    // Le safety-export a bien été téléchargé AVANT la tentative destructrice :
    // c'est lui que le toast de perte de données met en avant.
    expect(exportSpy).toHaveBeenCalledTimes(1);
    expect(toasts(store.getState())).toEqual([
      { message: i18n.t('toast_safety_export_before_import'), type: EventType.INFO },
      { message: i18n.t('toast_import_data_loss'), type: EventType.ERROR },
    ]);
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(result.current.isBusy).toBe(false);
    expect(input.value).toBe('');

    unmount();
  });

  it('backup v30 : toast „toast_import_replay_started« entre le safety-export et le succès — le rejeu démarre au reload', async () => {
    importSpy.mockImplementation(async () => undefined);

    const file = exportBlob(30);
    const input = makeFileInput([file]);
    const { result, store, unmount } = renderDbBackup();
    result.current.importInputRef.current = input;
    captureAnchorClicks();

    await act(async () => {
      await result.current.importDatabase(changeEvent(input));
    });

    expect(toasts(store.getState())).toEqual([
      { message: i18n.t('toast_safety_export_before_import'), type: EventType.INFO },
      { message: i18n.t('toast_import_replay_started'), type: EventType.INFO },
      { message: i18n.t('toast_import_success'), type: EventType.INFO },
    ]);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(result.current.isBusy).toBe(false);

    unmount();
  });

  it('ref non monté pendant l’import : le finally saute la réinitialisation sous sa garde `if (importInputRef.current)` sans lever', async () => {
    const file = exportBlob(33);
    importSpy.mockImplementation(async () => undefined);

    const { result, store, unmount } = renderDbBackup();
    captureAnchorClicks();
    // `importInputRef.current` reste nul (personne n'a monté le ref) — l'import doit
    // néanmoins aboutir, toasts et reload compris.
    expect(result.current.importInputRef.current).toBeNull();

    await act(async () => {
      await result.current.importDatabase(changeEvent(makeFileInput([file])));
    });

    expect(toasts(store.getState())).toEqual([
      { message: i18n.t('toast_safety_export_before_import'), type: EventType.INFO },
      { message: i18n.t('toast_import_success'), type: EventType.INFO },
    ]);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(result.current.isBusy).toBe(false);

    unmount();
  });
});

/* ------------------------------------------------------------------ */
/* Caractérisation S-08 (docs/securite.md) — consignée, pas légitimée   */
/* ------------------------------------------------------------------ */

describe('useDbBackup — caractérisation S-08 : import sans validation de schéma à la couche hook', () => {
  it('contenu arbitraire accepté par la frontière : transmis PAR IDENTITÉ, résumé jamais présenté, mais safety-export préalable désormais systématique', async () => {
    // REGISTRE DE SÉCURITÉ S-08 (docs/securite.md, A08) : « Import de base sans
    // validation de schéma du JSON importé ». La récupération des backups (D-015) a
    // fermé le volet « sauvegarde automatique préalable » de ce correctif : le
    // safety-export est déclenché avant tout import sans verdict de rejet —
    // un contenu arbitraire n'en fournit jamais (caractérisé ici), le
    // court-circuit ne vaut que pour une version lue et hors liste.
    // Demeure consigné, sans le légitimer : l'en-tête du fichier n'est LU que pour
    // router la restauration, jamais validé à la couche hook — aucun résumé n'est
    // présenté avant import, et dès que la frontière réserve, le hook annonce le
    // succès et recharge. La validation Zod du schéma reste un chantier DISTINCT
    // de Q11 (règle 7 du plan) ; ce test verrouille l'état présent de ce volet-là.
    const file = new File(['ceci n’est pas un export dexie'], 'arbitraire.json', {
      type: 'application/json',
    });
    const input = makeFileInput([file]);
    importSpy.mockImplementation(async () => undefined);

    const { result, store, unmount } = renderDbBackup();
    result.current.importInputRef.current = input;
    captureAnchorClicks();

    await act(async () => {
      await result.current.importDatabase(changeEvent(input));
    });

    // Le contenu n'est pas regardé au-delà de l'en-tête de routage : le File
    // arrive tel quel à la frontière…
    expect(importSpy).toHaveBeenCalledTimes(1);
    expect(importSpy.mock.calls[0][0]).toBe(file);
    // …mais le safety-export préalable a bien été exporté et téléchargé.
    expect(exportSpy).toHaveBeenCalledTimes(1);
    // …et si la frontière réserve, le hook déclare le succès et recharge.
    expect(toasts(store.getState())).toEqual([
      { message: i18n.t('toast_safety_export_before_import'), type: EventType.INFO },
      { message: i18n.t('toast_import_success'), type: EventType.INFO },
    ]);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(result.current.importProgress).toBeNull();
    expect(result.current.isBusy).toBe(false);

    unmount();
  });
});

/* ------------------------------------------------------------------ */
/* triggerImportPicker                                                 */
/* ------------------------------------------------------------------ */

describe('useDbBackup — triggerImportPicker', () => {
  it('ref monté : déclenche exactement un clic sur l’input référencé', async () => {
    const input = makeFileInput([]);
    const inputClick = vi.spyOn(input, 'click').mockImplementation(() => {});
    const { result, unmount } = renderDbBackup();
    result.current.importInputRef.current = input;

    await act(async () => {
      result.current.triggerImportPicker();
    });

    expect(inputClick).toHaveBeenCalledTimes(1);

    unmount();
  });

  it('ref non monté (current nul) : no-op silencieux, ne lève pas', async () => {
    const { result, unmount } = renderDbBackup();

    await act(async () => {
      expect(() => result.current.triggerImportPicker()).not.toThrow();
    });

    unmount();
  });
});
