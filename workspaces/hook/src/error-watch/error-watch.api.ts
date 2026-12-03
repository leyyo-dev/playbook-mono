import { Field, Fqn, Input } from '@leyyo/core';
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
import type { ErrorRuleLevel } from './error-rule-level.ts';
import type { ErrorCount, ErrorRule, ErrorRuleChange } from './error-watch-registry.ts';
import { FQN } from '../namespace.ts';

/** Sets the rule of an error name, for one service or for every service. */
@Fqn(FQN)
export class SetErrorRuleInput {
  /** The error's FQN, a `prefix.*` over whole parts, or `*`. */
  @Body()
  @Field('leyyo.core.PlainText')
  name!: string;
  /** The service it is for; every service without it. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
  /** The level a raised error is logged at (`warn` by default); `silent` only counts it. */
  @Body()
  @Field('leyyo.playbook.hook.ErrorRuleLevel | undefined')
  level?: ErrorRuleLevel;
  /** With `alertWithinMs`: write `errors.alerted` once this many errors came within it. */
  @Body()
  @Field('leyyo.core.Integer | undefined')
  alertCount?: number;
  /** The time of the alert window, in ms. */
  @Body()
  @Field('leyyo.core.Integer | undefined')
  alertWithinMs?: number;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  reason?: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  by?: string;
}

/** Removes the rule of an error name, in the query (`?name=&service=`): a `DELETE` has no body. */
@Fqn(FQN)
export class RemoveErrorRuleInput {
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
}

/**
 * The errors the services raise and what the server does with them (not under `/leyyo/`, the
 * application's own API). A rule names an error by its FQN for one service or for every service:
 * the services watch it from then on (`errors.watch-changed`, every pod; a new pod asks with
 * `errors.watched`), and the server logs each raised one at the rule's level, counts it per
 * service and name, and writes `errors.alerted` when the rule's alert count is reached. Lists
 * follow the `pag` rule.
 */
@Fqn('leyyo.playbook.hook.error-watch.ErrorWatchApi')
@HttpApi('/registry/errors')
export class ErrorWatchApi {
  /** The rules, those for every service first. Not paged. */
  @Get('/rules')
  rules(): Promise<HttpList<ErrorRule>> {
    return contract(undefined);
  }

  /** Sets a rule; the services start watching a new name at once. */
  @Put('/rules')
  @Input(SetErrorRuleInput)
  @Status(200)
  setRule(input: SetErrorRuleInput): Promise<ErrorRuleChange> {
    return contract(input);
  }

  /** Removes a rule; a name no rule watches anymore is turned off in the services. */
  @Delete('/rules')
  @Input(RemoveErrorRuleInput)
  @Status(200)
  removeRule(input: RemoveErrorRuleInput): Promise<ErrorRuleChange> {
    return contract(input);
  }

  /** The counts per service and error name, the most recently raised first (`limit`, `offset`). */
  @Get('/counts')
  @Input(PageQuery)
  counts(input: PageQuery): Promise<HttpList<ErrorCount>> {
    return contract(input);
  }

  /**
   * The counts that match a filter on `service`, `name`, `rule`, `count`, `firstAt`, `lastAt` or
   * `alertedAt` (`limit`, `offset`).
   */
  @Post('/counts/filter')
  @Input(HttpFilterRequest)
  @Status(200)
  filterCounts(input: HttpFilterRequest): Promise<HttpList<ErrorCount>> {
    return contract(input);
  }
}
