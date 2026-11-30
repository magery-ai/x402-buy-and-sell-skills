import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Every test that touches state gets its own X402_HOME. Nothing may read or
 * write the developer's real ~/.x402.
 * @returns {Promise<{ home: string, cleanup: () => Promise<void> }>}
 */
export async function makeHome() {
  const home = await mkdtemp(join(tmpdir(), "x402-home-"));
  return {
    home,
    cleanup: async () => {
      // Windows releases handles a moment after a spawned command exits.
      await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}