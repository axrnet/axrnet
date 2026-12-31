import { verifyTotpCodeOnce } from '../../packages/auth/dist/index.js';

/**
 * Create a server-side TOTP verifier for an already-authenticated principal.
 *
 * `loadActiveCredential(userId)` must return the active authenticator's stable,
 * non-secret credential ID and decrypted secret, or null. `enforceRateLimit`
 * must throw/reject when the account has exceeded its verification budget.
 * The principal must come from trusted server-side authentication middleware,
 * never from a request-body user ID.
 */
export function createAuthenticatedTotpVerifier({
  replayStore,
  loadActiveCredential,
  enforceRateLimit,
  window = 1,
} = {}) {
  if (!replayStore || typeof replayStore.accept !== 'function') {
    throw new TypeError('A TOTP replay store is required');
  }
  if (typeof loadActiveCredential !== 'function') {
    throw new TypeError('loadActiveCredential must be a function');
  }
  if (typeof enforceRateLimit !== 'function') {
    throw new TypeError('enforceRateLimit must be a function');
  }
  if (!Number.isInteger(window) || window < 0 || window > 10) {
    throw new TypeError('TOTP window must be an integer between 0 and 10');
  }

  return async function verifyAuthenticatedTotp({ principal, code } = {}) {
    const userId = principal?.id;
    if (typeof userId !== 'string' || !userId.trim()) return false;

    // Count invalid codes and users without an enrolled credential too.
    await enforceRateLimit(userId);

    const credential = await loadActiveCredential(userId);
    if (!credential) return false;
    if (typeof credential.id !== 'string' || !credential.id.trim()) {
      throw new TypeError('The active TOTP credential must have a stable ID');
    }
    if (typeof credential.secret !== 'string' || !credential.secret) {
      throw new TypeError('The active TOTP credential must have a secret');
    }

    return verifyTotpCodeOnce(credential.secret, credential.id, code, replayStore, { window });
  };
}
