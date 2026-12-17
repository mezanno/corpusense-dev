// Portée minimale de la File System Access API pour le projet E2E.
// `global.d.ts` (projet `tsconfig.app.json`) ne couvre que `src/` ; le harnais
// OPFS de l'issue #4 (lot 5), qui tourne côté Playwright, a besoin ici des
// mêmes signatures : pickers sur `Window`, méthodes de permission sur les
// handles et itération `entries()` des dossiers. Déclarations fusionnées avec
// `lib.dom` (ces API n'y figurent pas encore) ; la réalité runtime est vérifiée
// par `e2e/local-files-socle.spec.ts`, pas par les types.

interface FileSystemHandle {
  queryPermission(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission(descriptor?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
}

interface FileSystemDirectoryHandle {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
}

interface Window {
  showOpenFilePicker(options?: {
    types?: { description?: string; accept: Record<string, string[]> }[];
    multiple?: boolean;
    excludeAcceptAllOption?: boolean;
  }): Promise<FileSystemFileHandle[]>;

  showDirectoryPicker(options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: FileSystemHandle | 'desktop' | 'documents' | 'downloads';
  }): Promise<FileSystemDirectoryHandle>;
}
