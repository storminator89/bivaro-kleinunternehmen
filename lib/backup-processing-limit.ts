import { ProcessingCapacityError } from '@/lib/processing-limit';

let active = false;

/** Reserve before reading bodies; do not queue callbacks retaining backups.
 * Separate from document slots so nested photo validation can acquire its own.
 * Per-process bound: replicas each maintain their own capacity.
 */
export function acquireBackupProcessingSlot(): () => void {
  if (active) throw new ProcessingCapacityError();
  active = true;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    active = false;
  };
}
