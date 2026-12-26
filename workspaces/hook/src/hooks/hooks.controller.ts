import { Fqn } from '@leyyo/core';
import { Controller } from '@leyyo/server';
import {
  HookServerApi,
  type HookMessageInput,
  type HookPollInput,
  type HookPollResponse,
} from '@leyyo/http';
import { HookAuth } from './hook-auth.ts';
import { hookChannels } from './hook-channels.ts';

/**
 * The routes of the HTTP hook transport (`httpHookTransport` of `@leyyo/http`), the same for
 * every area. Its FQN is the application's own: `@leyyo/server` serves the routes under `/leyyo/`
 * because the class extends their contract, `HookServerApi`. This server keeps no
 * acknowledgements, so it answers no `ids` and leaves `ack` out.
 */
@Fqn('velo.panel.HooksController')
@Controller()
@HookAuth()
export class HooksController extends HookServerApi {
  /** `POST /leyyo/hooks/{channel}`: takes an event (204). */
  override async send({ channel, data }: HookMessageInput): Promise<void> {
    await hookChannels.take(channel, data ?? {});
  }

  /** `POST /leyyo/hooks/{channel}/request`: the answer is the body (200). */
  override request({ channel, data }: HookMessageInput): Promise<unknown> {
    return hookChannels.answer(channel, data ?? {});
  }

  /** `GET /leyyo/hooks/{channel}?after=&mode=&group=&instance=`: the poll. */
  override poll({ channel, ...query }: HookPollInput): Promise<HookPollResponse> {
    return Promise.resolve(hookChannels.poll(channel, query));
  }
}
