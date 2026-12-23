// The application without its start: its modules, controllers and hosts. `main.ts` starts it;
// tests import this file and mount what they need.
import './guard.ts';
import './literals.ts';
import { errorWatchRegistry } from './error-watch/error-watch-registry.ts';
import { loggerRegistry } from './logger/logger-registry.ts';
import { maintenanceRegistry } from './maintenance/maintenance-registry.ts';
import { schedulerRegistry } from './scheduler/scheduler-registry.ts';
import { sourceRegistry } from './sources/source-registry.ts';

export { HookAppSetup } from './app-setup.service.ts';
export { ErrorWatchController } from './error-watch/error-watch.controller.ts';
export type { ErrorAlert, ErrorAlertNotifier } from './error-watch/error-watch-registry.ts';
export { HookBroker } from './hooks/hook-broker.service.ts';
export { hookChannels } from './hooks/hook-channels.ts';
export { HooksController } from './hooks/hooks.controller.ts';
export { HookStoreHost } from './hook-store-host.service.ts';
export type { HookChannelStore } from './store/hook-channel-store.ts';
export type { HookRegistryEntry, HookRegistryStore } from './store/hook-registry-store.ts';
export { hookStores, type HookStoreAttachOptions } from './store/hook-stores.ts';
export { LoggerController } from './logger/logger.controller.ts';
export { MaintenanceController } from './maintenance/maintenance.controller.ts';
export { RegistryPruner } from './registry-pruner.service.ts';
export { SchedulerJobsController } from './scheduler/scheduler-jobs.controller.ts';
export { SchedulerRegistryController } from './scheduler/scheduler-registry.controller.ts';
export { SourcesController } from './sources/sources.controller.ts';
export {
  errorWatchRegistry,
  loggerRegistry,
  maintenanceRegistry,
  schedulerRegistry,
  sourceRegistry,
};

// One module per area, each on the area-free plumbing of `/leyyo/hooks`.
sourceRegistry.register();
schedulerRegistry.register();
errorWatchRegistry.register();
loggerRegistry.register();
maintenanceRegistry.register();
