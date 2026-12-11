import bcrypt from "bcrypt";
import { validatePassword } from "@/lib/password-policy";

export const PASSWORD_HASH_COST = 12;

// Cost-12 hash of a random, discarded input used only for absent credentials.
const DUMMY_BCRYPT_HASH = "$2b$12$jkrumHPu1qtridAb0o/Fs.QQJJoP5VyvLf0XMjBbtpsbawPQi/zs2";

export async function hashPassword(password: string): Promise<string> {
  const validation = validatePassword(password);
  if (!validation.valid) throw new Error(validation.message);
  return bcrypt.hash(password, PASSWORD_HASH_COST);
}

export async function verifyPassword(password: string, passwordHash: string | null): Promise<boolean> {
  const matches = await bcrypt.compare(password, passwordHash ?? DUMMY_BCRYPT_HASH);
  return passwordHash !== null && matches;
}
