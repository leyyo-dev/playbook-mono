import { BadRequestError, Fqn } from '@leyyo/core';
import {
  HttpList,
  httpListFilter,
  type HttpFilterFields,
  type HttpFilterRequest,
  type PageQuery,
} from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { HookAuth, HookOperatorAuth } from '../hooks/hook-auth.ts';
import {
  ERROR_NAME_PATTERN,
  errorWatchRegistry,
  type ErrorCount,
  type ErrorRule,
  type ErrorRuleChange,
} from './error-watch-registry.ts';
import {
  ErrorWatchApi,
  type RemoveErrorRuleInput,
  type SetErrorRuleInput,
} from './error-watch.api.ts';

/** The fields `POST /registry/errors/counts/filter` filters and sorts by. */
const COUNT_FIELDS: HttpFilterFields<ErrorCount> = {
  service: { type: 'text', of: (c) => c.service },
  name: { type: 'text', of: (c) => c.name },
  rule: { type: 'text', of: (c) => c.rule },
  count: { type: 'number', of: (c) => c.count },
  firstAt: { type: 'text', of: (c) => c.firstAt },
  lastAt: { type: 'text', of: (c) => c.lastAt },
  alertedAt: { type: 'text', of: (c) => c.alertedAt },
};

/** `{ key: value }` when the value is given, else nothing. */
const given = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<K, V>>;

/**
 * Serves `ErrorWatchApi` from the errors module; a change of a rule sends commands to every
 * service, so only an operator sets or removes one (`HookOperatorAuth`).
 */
@Fqn('leyyo.playbook.hook.error-watch.ErrorWatchController')
@Controller()
@HookAuth()
export class ErrorWatchController extends ErrorWatchApi {
  /**
   *
   */
  override rules(): Promise<HttpList<ErrorRule>> {
    return Promise.resolve(HttpList.of(errorWatchRegistry.rules()));
  }

  /**
   * A name that is no error name, or an alert with one of its two fields, is a 400.
   */
  @HookOperatorAuth()
  override setRule(input: SetErrorRuleInput): Promise<ErrorRuleChange> {
    return Promise.try(() => {
      this._checkName(input.name);
      const { alertCount, alertWithinMs } = input;
      if ((alertCount === undefined) !== (alertWithinMs === undefined)) {
        throw new BadRequestError({
          field: alertCount === undefined ? 'alertCount' : 'alertWithinMs',
          value: undefined,
        });
      }
      for (const [field, value] of [
        ['alertCount', alertCount],
        ['alertWithinMs', alertWithinMs],
      ] as const) {
        if (value !== undefined && value < 1) {
          throw new BadRequestError({ field, value });
        }
      }
      return errorWatchRegistry.setRule({
        name: input.name,
        ...given('service', input.service),
        ...given('level', input.level),
        ...(alertCount === undefined || alertWithinMs === undefined
          ? {}
          : { alert: { count: alertCount, withinMs: alertWithinMs } }),
        ...given('reason', input.reason),
        ...given('by', input.by),
      });
    });
  }

  /**
   *
   */
  @HookOperatorAuth()
  override removeRule(input: RemoveErrorRuleInput): Promise<ErrorRuleChange> {
    return errorWatchRegistry.removeRule(input.name, input.service);
  }

  /**
   *
   */
  override counts(input: PageQuery): Promise<HttpList<ErrorCount>> {
    return Promise.resolve(httpListFilter.page(errorWatchRegistry.counts(), input));
  }

  /**
   *
   */
  override filterCounts(input: HttpFilterRequest): Promise<HttpList<ErrorCount>> {
    return Promise.try(() =>
      httpListFilter.page(
        httpListFilter.apply(errorWatchRegistry.counts(), input, COUNT_FIELDS),
        input,
      ),
    );
  }

  /**
   * @throws {BadRequestError} for a name the services would skip.
   */
  private _checkName(name: string): void {
    if (!ERROR_NAME_PATTERN.test(name)) {
      throw new BadRequestError({ field: 'name', value: name });
    }
  }
}
