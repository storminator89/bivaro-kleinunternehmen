import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));

describe('December 2026 patched runtime baseline', () => {
  it('aligns the Docker runtime, development and CI with the patched Node 22 release', () => {
    const stages = read('Dockerfile').match(/^FROM node:[^\n]+/gm);
    expect(stages).toEqual([
      'FROM node:22.23.5-trixie-slim AS base',
    ]);
    const dockerfile = read('Dockerfile');
    expect(dockerfile).toContain('ENV NODE_VERSION=22.24.0');
    expect(dockerfile).toContain('sha256sum --check --strict');
    expect(dockerfile).toContain('COPY --from=base /usr/local/bin/node /usr/local/bin/node');
    expect(read('Dockerfile.ai-browser')).toContain('COPY --from=runtime /usr/local/bin/node /usr/local/bin/node');
    expect(read('.nvmrc').trim()).toBe('22.24.0');
    expect(read('.github/workflows/ci.yml')).toContain("NODE_VERSION: '22.24.0'");
    expect(read('.github/workflows/browser-acceptance.yml')).toContain("node-version: '22.24.0'");
  });

  it('declares patched supported LTS lines, without allowing EOL Node 23', () => {
    expect(pkg.engines.node).toBe('>=22.24.0 <23 || >=24.24.0 <25');
    expect(lock.packages[''].engines.node).toBe(pkg.engines.node);
  });

  it('locks the framework and its eslint integration to the security release', () => {
    expect(pkg.dependencies.next).toBe('16.4.6');
    expect(pkg.devDependencies['eslint-config-next']).toBe('16.4.6');
    for (const name of ['next', '@next/env', 'eslint-config-next', '@next/eslint-plugin-next']) {
      expect(lock.packages[`node_modules/${name}`].version).toBe('16.4.6');
    }
  });

  it('retains the documented sharp workaround and upgraded Vitest mocker', () => {
    expect(pkg.overrides.next.sharp).toBe('0.35.6');
    expect(lock.packages['node_modules/sharp'].version).toBe('0.35.6');
    expect(pkg.devDependencies.vitest).toBe('4.1.12');
    for (const name of ['vitest', '@vitest/mocker', '@vitest/runner', '@vitest/expect']) {
      expect(lock.packages[`node_modules/${name}`].version).toBe('4.1.12');
    }
  });

  it('keeps production audit enforcement without suppressing known findings', () => {
    expect(pkg.scripts['audit:security']).toBe('npm audit --omit=dev --audit-level=moderate');
    expect(pkg.overrides.braces).toBeUndefined();
  });
});
