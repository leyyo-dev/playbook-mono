import { ErrorDef, UnauthorizedError, type HubRefusal } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * What a service sent up is not signed with `HUB_REPORT_KEY` as the server expects; params
 * `{ channel, reason }`, the reason as `hubSigning.openReport` gives it.
 */
@ErrorDef(FQN, { message: 'the hook message on {{channel}} is refused: {{reason}}' })
export class HookReportRefusedError extends UnauthorizedError {
  constructor(channel: string, reason: HubRefusal) {
    super({ channel, reason });
  }

  /** The `channel` param. */
  get channel(): string {
    return this.params['channel'] as string;
  }

  /** The `reason` param. */
  get reason(): HubRefusal {
    return this.params['reason'] as HubRefusal;
  }
}
