import ts from 'typescript';
import { expect } from 'vitest';

/** Keep snapshots comparable to the original UUID calls at the reviewed call sites. */
export function browserRequestIdBaseline(
  source: string,
  previousCall: 'crypto.randomUUID()' | 'globalThis.crypto.randomUUID()',
  expectedUses: readonly string[],
): string {
  const tree = ts.createSourceFile('fixture.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  expect(tree.statements.filter(ts.isImportDeclaration).map(node => node.getText(tree)))
    .toContain("import { createBrowserRequestId } from '@/lib/browser-request-id';");

  const calls: ts.CallExpression[] = [];
  const directNativeCalls: ts.CallExpression[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(tree);
      if (callee === 'createBrowserRequestId' && node.arguments.length === 0 && !node.typeArguments && !node.questionDotToken) calls.push(node);
      if (callee === 'crypto.randomUUID' || callee === 'globalThis.crypto.randomUUID') directNativeCalls.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  expect(calls.map(node => node.parent.getText(tree).replace(/\s+/g, ' '))).toEqual(expectedUses);
  expect(directNativeCalls).toHaveLength(0);

  return calls.reduceRight((text, call) => text.slice(0, call.getStart(tree)) + previousCall + text.slice(call.end), source);
}
