import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const directory = path.resolve(import.meta.dirname, '../../.github/workflows');
const workflows = readdirSync(directory).filter(name => /\.ya?ml$/.test(name));

describe('GitHub Actions supply-chain controls', () => {
  it.each(workflows)('pins external actions and avoids persisting checkout credentials in %s', file => {
    const source = readFileSync(path.join(directory, file), 'utf8');
    const actions = [...source.matchAll(/^[ \t]*(?:-[ \t]+)?uses:[ \t]*([^\s#]+)/gm)];
    expect(actions.length).toBeGreaterThan(0);
    for (const match of actions) {
      const [line, action] = match;
      if (action.startsWith('./')) continue;
      expect(action).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      if (!action.startsWith('actions/checkout@')) continue;
      const stepEnd = source.indexOf('\n      - ', match.index + line.length);
      const step = source.slice(match.index, stepEnd < 0 ? source.length : stepEnd);
      expect(step).toMatch(/^[ \t]+persist-credentials: false$/m);
    }
  });
});
