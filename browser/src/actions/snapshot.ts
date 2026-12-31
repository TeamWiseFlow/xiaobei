import { setTimeout as delay } from "node:timers/promises";

// Retake read-only snapshots after a render race. Interaction refs are never
// retried or retargeted: callers must use the newly returned snapshot.
export async function captureStableSnapshot<T>(capture: () => Promise<T>, wait = delay): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await capture(); }
    catch (error) {
      if (attempt >= 2 || !(error instanceof Error) || (error as Error & { code?: string }).code !== "STALE_REF") throw error;
      await wait(150 * (attempt + 1));
    }
  }
}
