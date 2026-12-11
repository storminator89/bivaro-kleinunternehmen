import { ProcessingCapacityError } from '@/lib/processing-limit';

const MAX_ACTIVE_UPLOADS = 4;
const runtime = globalThis as typeof globalThis & {
  bivaroUploadProcessing?: { active: number };
};
const capacity = runtime.bivaroUploadProcessing ??= { active: 0 };

/** Reserve before buffering a multipart request, including across route bundles. */
export function acquireUploadProcessingSlot(): () => void {
  if (capacity.active >= MAX_ACTIVE_UPLOADS) throw new ProcessingCapacityError();
  capacity.active++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    capacity.active--;
  };
}
