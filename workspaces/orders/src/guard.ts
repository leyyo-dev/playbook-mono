import { packageGuard } from '@leyyo/core';

// Imported first by the entry point, so a second copy fails before any of its code runs. With the
// module URL, so the application's texts are found (txt.1.7); as the application, so its own src/
// is no package and may attach (prv.6.5). Under Vitest the main script is not this package.
packageGuard.register('@leyyo/playbook-orders', import.meta.url, { isApplication: true });
