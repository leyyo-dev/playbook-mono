import { packageGuard } from '@leyyo/core';

// Imported first by the entry point, so a second copy fails before any of its code runs. Without
// the module URL: with it, core's attach guard counts the application's own src/ as a package
// and refuses the attaches of `HookAppSetup` (docs/todo.md).
packageGuard.register('@leyyo/playbook-hook');
