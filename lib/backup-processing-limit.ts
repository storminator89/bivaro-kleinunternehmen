import { ProcessingCapacityError } from '@/lib/processing-limit';

declare global {
  var bivaroBackupProcessingActive: boolean | undefined;
}

/** Reserve before reading request bodies or loading export snapshots.
 * Separate from document slots so nested photo validation can acquire its own.
 * Shared by route bundles in the same process. Replicas have separate capacity.
 */
export function acquireBackupProcessingSlot(): () => void {
  if (globalThis.bivaroBackupProcessingActive) throw new ProcessingCapacityError();
  globalThis.bivaroBackupProcessingActive = true;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    globalThis.bivaroBackupProcessingActive = false;
  };
}
