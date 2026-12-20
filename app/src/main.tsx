import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';
import { ViewerCache } from './viewer/cache.ts';

// Remove what closed or crashed viewer tabs left in OPFS, on every load (live tabs are left alone).
void ViewerCache.sweep().catch(() => undefined);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
