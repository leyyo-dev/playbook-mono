import { Fqn } from '@leyyo/core';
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
  loggerRegistry,
  type DeclaredLoggers,
  type LoggerLevel,
  type LoggerLevelChange,
} from './logger-registry.ts';
import { LoggerApi, type RemoveLoggerLevelInput, type SetLoggerLevelInput } from './logger.api.ts';

/** The fields `POST /registry/logger/declared/filter` filters and sorts by. */
const DECLARED_FIELDS: HttpFilterFields<DeclaredLoggers> = {
  service: { type: 'text', of: (d) => d.service },
  declaredAt: { type: 'text', of: (d) => d.declaredAt },
};

/** `{ key: value }` when the value is given, else nothing. */
const given = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<K, V>>;

/**
 * Serves `LoggerApi` from the logger module; a change of a level is a command to every pod, so
 * only an operator sets or removes one (`HookOperatorAuth`).
 */
@Fqn('leyyo.playbook.hook.logger.LoggerController')
@Controller()
@HookAuth()
export class LoggerController extends LoggerApi {
  /**
   *
   */
  override levels(): Promise<HttpList<LoggerLevel>> {
    return Promise.resolve(HttpList.of(loggerRegistry.levels()));
  }

  /**
   *
   */
  @HookOperatorAuth()
  override setLevel(input: SetLoggerLevelInput): Promise<LoggerLevelChange> {
    return Promise.try(() =>
      loggerRegistry.set({
        key: input.key,
        level: input.level,
        ...given('service', input.service),
        ...given('until', input.until),
        ...given('reason', input.reason),
        ...given('by', input.by),
      }),
    );
  }

  /**
   *
   */
  @HookOperatorAuth()
  override removeLevel(input: RemoveLoggerLevelInput): Promise<LoggerLevelChange> {
    return loggerRegistry.remove(input.key, input.service, input.reason);
  }

  /**
   *
   */
  override declared(input: PageQuery): Promise<HttpList<DeclaredLoggers>> {
    return Promise.resolve(httpListFilter.page(loggerRegistry.declarations(), input));
  }

  /**
   *
   */
  override filterDeclared(input: HttpFilterRequest): Promise<HttpList<DeclaredLoggers>> {
    return Promise.try(() =>
      httpListFilter.page(
        httpListFilter.apply(loggerRegistry.declarations(), input, DECLARED_FIELDS),
        input,
      ),
    );
  }
}
