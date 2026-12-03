import { Field, Fqn, Input, type LogLevel } from '@leyyo/core';
import type { HttpList } from '@leyyo/common-http';
import {
  Body,
  contract,
  Delete,
  Get,
  HttpApi,
  HttpFilterRequest,
  PageQuery,
  Post,
  Put,
  Status,
} from '@leyyo/common-http';
import type { DeclaredLoggers, LoggerLevel, LoggerLevelChange } from './logger-registry.ts';
import { FQN } from '../namespace.ts';

/** Sets the level of a class or a namespace on every pod of a service, or of every service. */
@Fqn(FQN)
export class SetLoggerLevelInput {
  /** A logger name (a class's FQN), a `prefix.*` (a namespace) or `*`. */
  @Body()
  @Field('leyyo.core.PlainText')
  key!: string;
  @Body()
  @Field('leyyo.core.LogLevel')
  level!: LogLevel;
  /** The service it is for; every service without it. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
  /**
   * Until when it holds, ISO 8601, in the future; until it is removed without it.
   * @see ISO 8601
   */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  until?: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  reason?: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  by?: string;
}

/** Removes a level, in the query (`?key=&service=&reason=`): a `DELETE` has no body. */
@Fqn(FQN)
export class RemoveLoggerLevelInput {
  @Field('leyyo.core.PlainText')
  key!: string;
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
  @Field('leyyo.core.PlainText | undefined')
  reason?: string;
}

/**
 * The levels of the loggers of the services (not under `/leyyo/`, the application's own API): a
 * level set here goes to every pod at once (`logger.levels-changed`) and is answered to every pod
 * that starts (`logger.levels`), so it holds across restarts until it is removed or its `until`
 * comes. Lists follow the `pag` rule.
 */
@Fqn('leyyo.playbook.hook.logger.LoggerApi')
@HttpApi('/registry/logger')
export class LoggerApi {
  /** The levels set, those for every service first. Not paged. */
  @Get('/levels')
  levels(): Promise<HttpList<LoggerLevel>> {
    return contract(undefined);
  }

  /** Sets a level (202: the pods apply it when they take the change). */
  @Put('/levels')
  @Input(SetLoggerLevelInput)
  @Status(202)
  setLevel(input: SetLoggerLevelInput): Promise<LoggerLevelChange> {
    return contract(input);
  }

  /** Removes a level (202). */
  @Delete('/levels')
  @Input(RemoveLoggerLevelInput)
  @Status(202)
  removeLevel(input: RemoveLoggerLevelInput): Promise<LoggerLevelChange> {
    return contract(input);
  }

  /** The logger names the services declared, the most recently declared first (`limit`, `offset`). */
  @Get('/declared')
  @Input(PageQuery)
  declared(input: PageQuery): Promise<HttpList<DeclaredLoggers>> {
    return contract(input);
  }

  /** The declarations that match a filter on `service` or `declaredAt` (`limit`, `offset`). */
  @Post('/declared/filter')
  @Input(HttpFilterRequest)
  @Status(200)
  filterDeclared(input: HttpFilterRequest): Promise<HttpList<DeclaredLoggers>> {
    return contract(input);
  }
}
