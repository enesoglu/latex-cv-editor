import { useEffect, useState } from 'react';
import { EditorStore } from '../state/store';
import { AppShell } from './AppShell';
import { StoreProvider } from './useStore';

/**
 * Root of the editor. The store is created once per root instance and driven
 * by effects: init on mount, dispose on unmount (and between StrictMode's
 * double effect run, where init simply runs again against fresh instances).
 */
export function EditorApp() {
  const [store] = useState(() => new EditorStore());

  useEffect(() => {
    void store.init();
    window.addEventListener('pagehide', store.pageHide);
    document.addEventListener('visibilitychange', store.pageHidden);
    window.addEventListener('beforeunload', store.warnBeforeUnload);
    return () => {
      window.removeEventListener('pagehide', store.pageHide);
      document.removeEventListener('visibilitychange', store.pageHidden);
      window.removeEventListener('beforeunload', store.warnBeforeUnload);
      store.dispose();
    };
  }, [store]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        store.compile.saveShortcut();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [store]);

  return (
    <StoreProvider store={store}>
      <AppShell />
    </StoreProvider>
  );
}
