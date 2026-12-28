// The application without its start: its controllers and its setup. `main.ts` starts it; tests
// import this file and mount what they need.
import './leyyo/guard.ts';
import { schedulerReceiver } from './scheduler/scheduler-receiver.ts';

export { HookAppSetup } from './app-setup.service.ts';
export { hookChannels } from './hooks/hook-channels.ts';
export { HooksController } from './hooks/hooks.controller.ts';
export { SchedulerJobsController } from './scheduler/scheduler-jobs.controller.ts';

schedulerReceiver.register();
