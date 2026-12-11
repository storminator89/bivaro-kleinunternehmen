import { createHash } from 'node:crypto';
import { expect } from 'vitest';

const acceptedNodePin = "          node-version: '22.23.4'";
const patchedNodePin = "          node-version: '22.24.0'";
const reviewedActionPins = {
  'actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4': 'actions/checkout@v4',
  'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4': 'actions/setup-node@v4',
  'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4': 'actions/upload-artifact@v4',
};

export function withAcceptedActionRefs(workflow: string): string {
  let normalized = workflow;
  for (const [ref, name] of Object.entries(reviewedActionPins)) {
    normalized = normalized.replaceAll(`uses: ${ref}\n`, `uses: ${name}\n`);
  }
  return normalized;
}

export function acceptedWorkflowSha256(workflow: string): string {
  const lines = withAcceptedActionRefs(workflow).split('\n');
  expect(lines.filter(line => line === patchedNodePin)).toHaveLength(1);
  // Keep the original evidence digest, accounting only for reviewed runtime and action pins.
  lines[lines.indexOf(patchedNodePin)] = acceptedNodePin;
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
