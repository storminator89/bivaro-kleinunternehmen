import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'../..');
const read=(p:string)=>readFileSync(path.join(root,p),'utf8');
describe('patched container compatibility gate',()=>{
  it('excludes local credentials, private originals and test output from both build contexts',()=>{
    for (const file of ['.dockerignore', 'Dockerfile.ai-browser.dockerignore']) {
      const entries = read(file).split(/\r?\n/);
      for (const excluded of ['public/uploads', 'data', '**/.env', '**/.env.*', '**/.aws', '**/.ssh', '**/.npmrc', '.codex', '.agents', 'playwright-report', 'test-results']) {
        expect(entries, `${file} excludes ${excluded}`).toContain(excluded);
      }
    }
  });
  it('pins the Wolfi runtime and preserves the official Node binary without Ghostscript',()=>{
    const docker=read('Dockerfile');
    expect(docker.match(/^FROM node:[^\r\n]+$/gm)).toEqual(['FROM node:22.23.5-trixie-slim AS base']);
    expect(docker).toMatch(/^FROM cgr\.dev\/chainguard\/wolfi-base@sha256:[a-f0-9]{64} AS runner$/m);
    expect(docker).toContain('COPY --from=base /usr/local/bin/node /usr/local/bin/node');
    expect(docker).toContain('apk upgrade --no-cache');
    expect(docker).toContain("'openssl-4.0-libcrypto>=4.0.4-r0'");
    expect(docker).toContain("'openssl-4.0-libssl>=4.0.4-r0'");
    expect(docker).toContain('/usr/bin/setpriv --help | grep -q -- --landlock-access');
    expect(docker).not.toMatch(/(?:apt-get install|apk add)[^\n]*\bghostscript\b/);
    expect(docker).toContain('COPY --from=builder /app/scripts/assert-no-ghostscript.sh');
    expect(docker).toContain('RUN sh scripts/assert-no-ghostscript.sh');
    for(const file of ['.github/workflows/container-runtime.yml','.github/workflows/foreign-pdf-compatibility.yml'])expect(read(file).match(/'scripts\/assert-no-ghostscript\.sh'/g)).toHaveLength(2);
    expect(docker).not.toContain('bookworm');
  });
  it('exercises both native architectures without publishing or host data access',()=>{
    const workflow=read('.github/workflows/container-runtime.yml');
    expect(workflow).toContain('runner: [ubuntu-24.04, ubuntu-24.04-arm]');
    expect(workflow).toContain('docker build --pull');
    expect(workflow).toContain('--network=none');
    expect(workflow).not.toContain('docker push');
    expect(workflow).toContain("'scripts/ai-pdf/**'");
    expect(workflow).toContain("'next.config.ts'");
    const mounts = [...workflow.matchAll(/--mount type=bind,src="([^"]+)",dst=([^,\s]+),readonly/gu)]
      .map(([, source, destination]) => ({ source, destination }));
    expect(mounts).toEqual([
      { source: '$PWD/scripts/container-runtime-smoke.sh', destination: '/tmp/container-runtime-smoke.sh' },
      { source: '$PWD/scripts/own-invoice-pdfa/container-smoke.mjs', destination: '/tmp/own-invoice-container-smoke.mjs' },
      { source: '$PWD/lib/__tests__/fixtures/incoming-validation', destination: '/tmp/validator-fixtures' },
      { source: '$PWD/node_modules/sax', destination: '/tmp/smoke-sax' },
      { source: '$PWD/node_modules', destination: '/tmp/own-invoice-test/node_modules' },
    ]);
    expect(workflow.match(/--mount\b/gu)).toHaveLength(mounts.length);
    expect(workflow).not.toMatch(/--(?:privileged|cap-add|security-opt|volume)(?:[=\s]|$)|--(?:network|pid|ipc|userns)=host/gu);
    expect(workflow).toContain('docker cp bivaro-runtime-smoke:/tmp/bivaro-own-invoice-container-smoke/.');
    expect(workflow).toContain('npm ci --ignore-scripts');
  });
  it('checks actual entrypoint, database, renderer and real offline validation with bounded polling',()=>{
    const script=read('scripts/container-runtime-smoke.sh');
    expect(script).toContain('DATABASE_MIGRATION_MODE=manual sh /app/docker-entrypoint.sh');
    expect(script).toContain('DATABASE_URL=file:/tmp/bivaro-container-smoke.db');
    expect(script).toContain('for format in cii ubl');
    expect(script).toContain("['val-xml','val-xsd','val-sch.1','val-sch.2']");
    expect(script).toContain('node /app/scripts/container-healthcheck.mjs');
    const healthcheck = read('scripts/container-healthcheck.mjs');
    expect(healthcheck).toContain('AbortSignal.timeout(2_000)');
    expect(healthcheck).toContain("redirect: 'error'");
    expect(healthcheck).toContain("health?.checks?.database?.status !== 'up'");
    expect(script).toContain('sh /app/scripts/assert-no-ghostscript.sh');
    expect(script).not.toMatch(/sDEVICE|smoke\.(?:ps|pdf|png)|timeout \d+ gs/);
    expect(script).toContain('timeout 150 node /app/scripts/ai-pdf/native-smoke.mjs');
    expect(script).toContain('util-linux-misc setpriv');
    expect(script).toContain('[ "$(id -u)" != 0 ]');
  });
});
