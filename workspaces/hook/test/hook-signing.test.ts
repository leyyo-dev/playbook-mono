import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import { config, hubSigning } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { hookChannels } from '../src/index.ts';
import type { HookSender } from '../src/hooks/hook-channels.ts';
import { HookReportRefusedError } from '../src/hooks/errors/hook-report-refused.error.ts';

const SENDER: HookSender = { transport: 'http' };
const REPORT = 'r'.repeat(40);
const pair = generateKeyPairSync('ed25519');
const PRIVATE = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
const PUBLIC = pair.publicKey.export({ type: 'spki', format: 'pem' });
/** `HUB_SIGNATURE_MAX_AGE_MS` by default: 5 minutes. */
const MAX_AGE_MS = 5 * 60_000;

beforeEach(() => {
  config.load({
    sources: [
      testTool.source({ IS_LOCAL: 'true', HUB_SIGNING_KEY: PRIVATE, HUB_REPORT_KEY: REPORT }),
    ],
  });
});

afterEach(() => {
  hookChannels.$testReset();
  hubSigning.$testReset();
  config.$testReset();
});

describe('signing on the hook server', () => {
  test('[playbook-t58] a command is written signed with the Ed25519 key; its public key alone opens it', async () => {
    const written: unknown[] = [];
    const remove = hookChannels.addWriter((_channel, data) => {
      written.push(data);
      return Promise.resolve();
    });
    try {
      await hookChannels.write('demo.signed-command', { version: 1, on: ['a'] });
    } finally {
      remove();
    }
    const polled = await hookChannels.poll('demo.signed-command', { mode: 'broadcast' });
    const [item] = polled.items;
    testMatch.same(written, [item]);
    testMatch.like(await hubSigning.open('demo.signed-command', item, { current: PUBLIC }), {
      ok: true,
      isSigned: true,
      data: { version: 1, on: ['a'] },
    });
  });

  test('[playbook-t59] an event not signed with HUB_REPORT_KEY is refused; a signed one reaches the handlers without its signature', async () => {
    const taken: unknown[] = [];
    hookChannels.onEvent('demo.reported', (data) => {
      taken.push(data);
    });
    const refused = hookChannels.take('demo.reported', { n: 1 }, SENDER);
    await assert.rejects(refused, HookReportRefusedError);
    await assert.rejects(refused, testMatch.error({ params: { reason: 'unsigned' } }));
    await hookChannels.take(
      'demo.reported',
      await hubSigning.signReport('demo.reported', { n: 2 }),
      SENDER,
    );
    testMatch.same(taken, [{ n: 2 }]);
  });

  test('[playbook-t60] the answer of a request is signed when it is an object', async () => {
    hookChannels.onRequest('demo.state', () => ({ version: 3 }));
    const answer = await hookChannels.answer(
      'demo.state',
      await hubSigning.signReport('demo.state', {}),
      SENDER,
    );
    testMatch.like(await hubSigning.open('demo.state', answer, { current: PUBLIC }), {
      ok: true,
      data: { version: 3 },
    });
  });
  test('[playbook-t134] a command this server signed is refused as expired when a pod opens it past HUB_SIGNATURE_MAX_AGE_MS', async () => {
    const before = Date.now();
    await hookChannels.write('demo.fresh-command', { version: 1 });
    await hookChannels.write('demo.late-command', { version: 2 });
    const after = Date.now();
    const [fresh] = (await hookChannels.poll('demo.fresh-command', { mode: 'broadcast' })).items;
    const [late] = (await hookChannels.poll('demo.late-command', { mode: 'broadcast' })).items;
    const keys = { current: PUBLIC };
    testMatch.like(
      await hubSigning.open('demo.fresh-command', fresh, keys, before + MAX_AGE_MS - 1_000),
      { ok: true, data: { version: 1 } },
    );
    testMatch.same(
      await hubSigning.open('demo.late-command', late, keys, after + MAX_AGE_MS + 1_000),
      { ok: false, reason: 'expired' },
    );
  });
});

describe('a key per area', () => {
  const areaPair = generateKeyPairSync('ed25519');
  const AREA_PRIVATE = areaPair.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const AREA_PUBLIC = areaPair.publicKey.export({ type: 'spki', format: 'pem' });

  const polledOf = async (channel: string): Promise<unknown> => {
    await hookChannels.write(channel, { version: 1 });
    return (await hookChannels.poll(channel, { mode: 'broadcast' })).items[0];
  };

  test('[playbook-t139] a channel of an area with HUB_<AREA>_SIGNING_KEY is signed with it; the services of that area check it with its own key', async () => {
    config.load({
      sources: [
        testTool.source({
          IS_LOCAL: 'true',
          HUB_SIGNING_KEY: PRIVATE,
          HUB_LOGGER_SIGNING_KEY: AREA_PRIVATE,
        }),
      ],
    });
    const item = await polledOf('logger.levels-changed');
    testMatch.like(await hubSigning.open('logger.levels-changed', item, { current: AREA_PUBLIC }), {
      ok: true,
      isSigned: true,
    });
    testMatch.like(await hubSigning.open('logger.levels-changed', item, { current: PUBLIC }), {
      ok: false,
    });
  });

  test('[playbook-t140] an area without its own key is signed with HUB_SIGNING_KEY', async () => {
    config.load({
      sources: [
        testTool.source({
          IS_LOCAL: 'true',
          HUB_SIGNING_KEY: PRIVATE,
          HUB_LOGGER_SIGNING_KEY: AREA_PRIVATE,
        }),
      ],
    });
    const item = await polledOf('errors.watch-changed');
    testMatch.like(await hubSigning.open('errors.watch-changed', item, { current: PUBLIC }), {
      ok: true,
      isSigned: true,
    });
  });
});
