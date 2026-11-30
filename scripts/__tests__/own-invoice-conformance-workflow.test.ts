import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { acceptedWorkflowSha256 } from './helpers/accepted-workflow';

const workflow = readFileSync(new URL('../../.github/workflows/own-invoice-pdfa.yml', import.meta.url), 'utf8');
// Normalize the reviewed ceiling and runtime version pins to compare with the accepted workflow.
const acceptedFifteenMinuteWorkflowSha256 = 'baeed2e9869d536fcc8b668aaa502d579d56609b12825f16283ff6490048fb49';

describe('own-invoice native conformance orchestration budget', () => {
  it('preserves commands, resource overrides, trust, assertions and retention through the ceiling and Node updates', () => {
    expect(workflow.match(/^    timeout-minutes: 30$/gm)).toHaveLength(1);
    const verifierPin = 'm.verifier!=="1.30.4"';
    expect(workflow.split(verifierPin)).toHaveLength(2);
    const normalized = workflow.replace('    timeout-minutes: 30\n', '    timeout-minutes: 15\n')
      .replace(verifierPin, 'm.verifier!=="1.30.3"');
    expect(acceptedWorkflowSha256(normalized)).toBe(acceptedFifteenMinuteWorkflowSha256);
  });

  it('still requires both native architectures, every real case and every exact final page', () => {
    expect(workflow).toContain('architecture: x64');
    expect(workflow).toContain('architecture: arm64');
    expect(workflow).toContain("BIVARO_RUN_OWN_INVOICE_PDFA_ACCEPTANCE: '1'");
    expect(workflow).toContain('run: npm test -- lib/__tests__/own-invoice-pdfa-acceptance.test.ts');
    expect(workflow).toContain('m.cases.length!==10 || !m.malformedLogoPassed || !m.overlongIdentifierPassed || !m.overlongUnitPassed');
    expect(workflow).toContain('case "$pdf" in *-preview.pdf) continue ;; esac');
    expect(workflow).toContain('pdftoppm -scale-to 2000 -png "$pdf"');
    expect(workflow).toContain('retention-days: 1');
  });
});
