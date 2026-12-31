# @axrnet/security

HTTP security middleware and distributed rate-limit primitives for AXRNET.

Includes security headers, CORS, session-bound signed double-submit CSRF tokens, process-local rate limiting, and Redis fixed-window rate limiting.

```ts
import { RedisRateLimitStore, distributedRateLimit } from '@axrnet/security';

const limits = distributedRateLimit({
  store: new RedisRateLimitStore(redis),
  windowMs: 60_000,
  max: 100,
  key: (context) => context.request.headers.get('x-client-id') ?? 'anonymous',
});
```

The Redis store uses one Lua script for atomic `INCR`/`PEXPIRE` and repairs counters that exist without a TTL. The process-local limiter is intended for a single process: when its bounded key map is full, expired entries are reclaimed and new keys receive a fail-closed `429` rather than evicting active counters. Use `distributedRateLimit()` with Redis for multi-instance deployments. Configure trusted proxy handling before deriving client identity from forwarded headers. Security middleware is not a substitute for threat modeling, CSRF/origin configuration, a production cookie policy or an independent security review.


## CSRF tokens

Bind every token to the authenticated session that receives it. Do not use a user ID shared by multiple sessions; use a stable, unguessable session identifier (or its server-side hash).

```ts
import { createCsrfToken, csrfCookie, csrfProtection } from '@axrnet/security';

const token = await createCsrfToken(csrfSecret, session.id);
const setCookie = csrfCookie(token, {
  name: '__Host-axrnet_csrf',
  path: '/',
  secure: true,
  sameSite: 'Lax',
});
// Add `setCookie` as a Set-Cookie response header and expose `token` to the page.

app.use(csrfProtection({
  secret: csrfSecret,
  cookieName: '__Host-axrnet_csrf',
  binding: async (context) => (await requireAuthenticatedSession(context)).id,
}));
```

The cookie is intentionally readable by same-origin browser code because the client must copy it into the configured request header. The application is responsible for session creation, token issuance/rotation, and exposing the token to the page. The middleware rejects tokens issued for a different session.
