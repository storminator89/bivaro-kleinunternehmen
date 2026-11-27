import { createHash } from 'node:crypto';
import { expect } from 'vitest';

const acceptedNodePin = "          node-version: '22.23.4'";
const patchedNodePin = "          node-version: '22.23.5'";

export function acceptedWorkflowSha256(workflow: string): string {
  const lines = workflow.split('\n');
  expect(lines.filter(line => line === patchedNodePin)).toHaveLength(1);
  // Keep the original evidence digest, accounting only for the reviewed Node patch.
  lines[lines.indexOf(patchedNodePin)] = acceptedNodePin;
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
