# TOTP MFA verification example

This example shows the security boundary for verifying a TOTP factor after the application has already authenticated the user (for example, after validating a password and issuing a pending-MFA session). It is intentionally a small integration pattern, not a complete login system.

## Wire it into your application

```js
import { DatabaseTotpReplayStore } from '../../packages/auth/dist/index.js';
import { createAuthenticatedTotpVerifier } from './verify-totp.mjs';

const replayStore = new DatabaseTotpReplayStore(database);

const verifyMfa = createAuthenticatedTotpVerifier({
  replayStore,
  // This must query by the authenticated principal's user ID, return only an
  // enabled credential, and decrypt the secret only on the trusted server.
  async loadActiveCredential(userId) {
    const row = await mfaRepository.findActiveByUserId(userId);
    if (!row) return null;
    return {
      id: row.credentialId, // stable, opaque, non-secret ID unique per authenticator
      secret: await decryptTotpSecret(row.secretCiphertext),
    };
  },
  // Implement this with your app's distributed limiter (for example Redis).
  // Throw/reject when the user's verification budget is exhausted.
  async enforceRateLimit(userId) {
    const allowed = await mfaAttemptLimiter.allow(`mfa:${userId}`);
    if (!allowed) throw new Error('Too many MFA verification attempts');
  },
  window: 1,
});

// In a protected server action/route, obtain `principal` from the server-side
// authenticated/pending-MFA session. Do not accept principal.id from JSON/body.
const accepted = await verifyMfa({ principal, code: requestBody.code });
if (!accepted) {
  // Return a generic invalid-code response. Do not reveal enrollment state.
  return invalidMfaResponse();
}

// Only now complete the application's own MFA challenge/session transition.
return completeMfaChallenge(principal.id);
```

## Security requirements

- `principal` must be established by server-side session/authentication middleware. A client-supplied user ID is not an identity proof.
- `loadActiveCredential` must return an active authenticator for that principal; keep the TOTP secret encrypted at rest and decrypt it only in trusted server code.
- `credentialId` must be stable, non-secret, and unique per enrolled authenticator. Create a new ID when replacing an authenticator. Do not use the TOTP secret itself as the replay-store key.
- Use `DatabaseTotpReplayStore` (PostgreSQL or MySQL/MariaDB) or another durable store with atomic compare-and-set semantics in production and multi-instance deployments. `MemoryTotpReplayStore` is for tests and single-process local development only.
- Apply distributed rate limiting before credential lookup/verification. The injected limiter must reject requests when the limit is exceeded.
- After successful verification, perform the application's MFA-completion/session transition on the server. AXRNET's helper does not create sessions or assign authorization roles.
- The stateless `verifyTotpCode()` helper is not used here and must not be used as the sole verification gate in an authentication flow.

The database replay table (`axrnet_totp_replay`) is created lazily. Ensure the application database account has permission to create it during first use, or provision the table through your deployment migration process.
