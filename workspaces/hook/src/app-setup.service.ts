import { config, deployment, DeveloperError, Injectable, logger, OnBootstrap } from '@leyyo/core';
import { NodeHttpProvider } from '@leyyo/server-node';
import { HookConfig } from './config/hook.config.ts';
import { PrjConfig } from './config/prj.config.ts';
import { hookAuthPolicy } from './hooks/hook-auth.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('HookAppSetup'));

/** What the channels in memory risk, for the refusal and the log line. */
const MEMORY_RISK =
  'The channels are kept in memory: a restart loses every event, command and cursor, and a second replica sees none of them';

/**
 * Checks that the routes are not open outside a developer machine (`hookAuthPolicy.check`) and
 * that memory is a choice there, then attaches the HTTP server on `PORT` under
 * `PRJ_CONTEXT_PATH`, once the config is loaded.
 */
@Injectable()
export class HookAppSetup {
  /**
   * Attaches the HTTP server.
   * @throws {DeveloperError} `leyyo.playbook.hook.no-credentials` without `HOOK_TOKENS` and
   * `HOOK_API_KEYS` outside a developer machine; `leyyo.playbook.hook.memory-refused` outside
   * `development` and `test` without `HOOK_MEMORY_REASON`.
   */
  @OnBootstrap()
  attach(): void {
    hookAuthPolicy.check();
    this.checkMemory();
    const prj = config.get(PrjConfig);
    NodeHttpProvider.create().http({ host: prj.host, contextPath: prj.contextPath }).attach();
  }

  /**
   * Lets the memory run in `development` and `test`, elsewhere only with a stated reason, logged
   * once.
   * @throws {DeveloperError} `leyyo.playbook.hook.memory-refused`.
   */
  checkMemory(): void {
    const environment = deployment.environment;
    if (environment === 'development' || environment === 'test') {
      return;
    }
    const reason = config.get(HookConfig).memoryReason?.trim() ?? '';
    if (reason === '') {
      throw new DeveloperError(
        'leyyo.playbook.hook.memory-refused',
        `The hook server would keep its channels in memory in ${environment}`,
        {
          environment,
          hint: `${MEMORY_RISK}, so it runs outside development and test only with a stated reason.`,
          fix: "For one pod whose channels may be lost, state why; one line is enough:\nHOOK_MEMORY_REASON='one pod, a demo'\nA server with replicas keeps the channels in a database of its own instead of ChannelLog.",
        },
      );
    }
    log.warn('the channels are kept in memory', { environment, reason, hint: MEMORY_RISK });
  }
}
