import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import i18n, { initI18n } from './i18n';

const root = createRoot(document.getElementById('root')!);

async function bootstrap() {
  await initI18n();

  const { initializePluginRegistries } = await import('./state/sagas/plugins/registry');
  initializePluginRegistries();

  const [{ default: App }, { default: store }] = await Promise.all([
    import('./App.tsx'),
    import('./state/store.ts'),
  ]);

  root.render(
    <StrictMode>
      <Suspense fallback={<div>{i18n.t('info_loading')}</div>}>
        <Provider store={store}>
          <App />
        </Provider>
      </Suspense>
    </StrictMode>,
  );
}

void bootstrap().catch((error: unknown) => {
  console.error('Unable to initialize the application:', error);
  const fallbackMessage = 'Impossible d’initialiser l’application. Consultez la console.';
  const isMissingDirectoryHandle =
    error instanceof ReferenceError && error.message.includes('FileSystemDirectoryHandle');
  const message =
    i18n.isInitialized && i18n.exists('error_app_initialization')
      ? i18n.t('error_app_initialization')
      : fallbackMessage;
  const explanationFallback =
    'Cette erreur peut survenir lorsque l’application est ouverte en HTTP : l’API File System Access nécessite un contexte sécurisé. Ouvrez l’application en HTTPS (ou sur localhost).';
  const explanation =
    isMissingDirectoryHandle && i18n.isInitialized && i18n.exists('error_missing_directory_handle')
      ? i18n.t('error_missing_directory_handle')
      : isMissingDirectoryHandle
        ? explanationFallback
        : undefined;

  root.render(
    <div role='alert'>
      <p>{message}</p>
      {explanation !== undefined && <p>{explanation}</p>}
    </div>,
  );
});
