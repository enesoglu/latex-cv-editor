import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorApp } from './components/EditorApp';

const host = document.getElementById('app');
if (!host) {
  throw new Error('Missing #app element');
}

createRoot(host).render(
  <StrictMode>
    <EditorApp />
  </StrictMode>,
);
