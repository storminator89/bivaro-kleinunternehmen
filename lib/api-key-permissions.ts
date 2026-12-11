const restScopes = new Set(['read', 'write', 'delete', '*']);
const mcpScopes = new Set(['mcp:read', 'mcp:write']);

export function validKeyScopes(value: unknown): value is string[] {
  if (!Array.isArray(value) || !value.length) return false;
  return value.every(scope => restScopes.has(scope)) ||
    (value.includes('mcp:read') && value.every(scope => mcpScopes.has(scope)));
}

export function storedKeyScopes(raw: string | null): string[] | null {
  // Only SQL NULL represents a legacy REST key. Corrupt text conveys no rights.
  if (raw === null) return ['read', 'write'];
  try {
    const value: unknown = JSON.parse(raw);
    return validKeyScopes(value) ? [...new Set(value)] : null;
  } catch {
    return null;
  }
}

export function keyExpired(expiresAt: Date | string | null): boolean {
  return expiresAt !== null && !(new Date(expiresAt).getTime() > Date.now());
}
