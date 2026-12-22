import { useDesignedUi } from './ui/flag.ts';
import { ViewerCache } from './viewer/cache.ts';

// Remove what closed or crashed viewer tabs left in OPFS, on every load (live tabs are left alone).
void ViewerCache.sweep().catch(() => undefined);

// Loaded apart, so that neither interface gets the other's stylesheet.
void (useDesignedUi(location.search) ? import('./ui/main.tsx') : import('./dev.tsx')).then((m) => m.start(document.getElementById('root')!));
