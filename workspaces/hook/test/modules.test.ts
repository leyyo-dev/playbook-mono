import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';

/** The folders of the modules of an area; `src/hooks/` is the plumbing. */
const MODULES = ['sources', 'scheduler', 'error-watch', 'logger', 'maintenance'];

/** What only the plumbing may import: the routes of `/leyyo/hooks` and the broker. */
const PLUMBING_ONLY = [
  /from '\.\.\/hooks\/hooks\.controller\.ts'/,
  /from '\.\.\/hooks\/hook-broker\.service\.ts'/,
  /from '\.\.\/hook-broker-driver\.ts'/,
  /from '@leyyo\/broker[^']*'/,
];

describe('the modules of the areas', () => {
  test('[playbook-t133] a module reaches the plumbing through hookChannels, never the hook routes or a broker topic', () => {
    for (const module of MODULES) {
      const folder = new URL(`../src/${module}/`, import.meta.url);
      for (const file of readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((f) =>
        f.endsWith('.ts'),
      )) {
        const source = readFileSync(new URL(file, folder), 'utf8');
        for (const pattern of PLUMBING_ONLY) {
          assert.equal(pattern.test(source), false, `${module}/${file} imports ${String(pattern)}`);
        }
      }
    }
  });
});
