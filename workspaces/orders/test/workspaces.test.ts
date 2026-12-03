import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { testMatch } from '@leyyo/core/testing';

/** The root package.json, read from the sources of the repository. */
const ROOT = new URL('../../../', import.meta.url);

/** A package.json of the repository as JSON. */
const packageOf = (path: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(path, ROOT), 'utf8')) as Record<string, unknown>;

describe('the workspaces of the repository', () => {
  test('[playbook-t132] every workspace is private and has no publish script', () => {
    const workspaces = packageOf('package.json')['workspaces'] as string[];
    assert.ok(workspaces.length > 0);
    for (const workspace of workspaces) {
      const pkg = packageOf(`${workspace}/package.json`);
      assert.equal(pkg['private'], true, workspace);
      const scripts = Object.keys(pkg['scripts'] ?? {});
      testMatch.same(
        scripts.filter((s) => s.includes('publish')),
        [],
      );
    }
  });
});
