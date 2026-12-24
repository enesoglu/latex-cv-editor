import './styles.css';
import { StrictMode, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { AppShell } from './components/AppShell';
import { startEditorApp } from './main';

const host = document.getElementById('app');
if (!host) {
  throw new Error('Missing #app element');
}

/**
 * Transitional root: React mounts the shell, then the imperative editor app
 * (still in main.ts) wires itself to the rendered elements. The ref guard
 * keeps it started exactly once, also under StrictMode's double effect run.
 */
function EditorAppRoot() {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    startEditorApp();
  }, []);
  return <AppShell />;
}

createRoot(host).render(
  <StrictMode>
    <EditorAppRoot />
  </StrictMode>,
);
