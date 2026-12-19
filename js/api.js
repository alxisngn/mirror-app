/**
 * Notify backend that the journal session for a given date is completed.
 * Placeholder for v0.3 Cloudflare Worker integration.
 * @param {string} date - Journal date in "YYYY-MM-DD" format.
 * @returns {Promise<void>}
 */
export async function markDone(date) {
  console.log(`markDone called with ${date}`);
}