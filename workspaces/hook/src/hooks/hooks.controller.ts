import { Fqn } from '@leyyo/core';
import { Get, Post, Status } from '@leyyo/common-http';
import { Controller, type HttpRequest } from '@leyyo/server';
import { HookAuth } from './hook-auth.ts';
import { hookChannels, type HookSender } from './hook-channels.ts';
import type { HookPollResponse } from '@leyyo/http';

/** A query or header value as one text. */
const textOf = (value: string | readonly string[] | undefined): string | undefined =>
  typeof value === 'string' ? value : value?.[0];

/** The channel of the path. */
const channelOf = (request: HttpRequest): string => request.params['channel'] ?? '';

/** The sender of an HTTP call: its service when it named itself. */
const senderOf = (request: HttpRequest): HookSender => {
  const service = request.headers['hook-service'];
  return service === undefined || service === ''
    ? { transport: 'http' }
    : { transport: 'http', service };
};

/**
 * The routes of the HTTP hook transport (`httpHookTransport` of `@leyyo/http`), the same for
 * every area. Its FQN is in the application's scope, `leyyo.playbook.hook`, which is Leyyo's:
 * `@leyyo/server` serves only Leyyo's controllers under `/leyyo/`, and this server is the
 * reference of Leyyo's own contract. The routes take the request as it is: an event is any JSON
 * object, so there is no input DTO.
 */
@Fqn('leyyo.playbook.hook.hooks.HooksController')
@Controller({ path: '/leyyo/hooks' })
@HookAuth()
export class HooksController {
  /** `POST /leyyo/hooks/{channel}`: takes an event (204). */
  @Post('/:channel')
  @Status(204)
  async send(request: HttpRequest): Promise<void> {
    await hookChannels.take(channelOf(request), request.body ?? {}, senderOf(request));
  }

  /** `POST /leyyo/hooks/{channel}/request`: the answer is the body (200). */
  @Post('/:channel/request')
  @Status(200)
  request(request: HttpRequest): Promise<unknown> {
    return hookChannels.answer(channelOf(request), request.body ?? {}, senderOf(request));
  }

  /** `GET /leyyo/hooks/{channel}?after=&mode=&group=&instance=`: the poll. */
  @Get('/:channel')
  poll(request: HttpRequest): HookPollResponse {
    const q = request.query;
    return hookChannels.poll(channelOf(request), {
      after: textOf(q['after']),
      mode: textOf(q['mode']),
      group: textOf(q['group']),
      instance: textOf(q['instance']),
    });
  }
}
