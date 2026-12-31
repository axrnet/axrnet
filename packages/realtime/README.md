# @axrnet/realtime

In-process events, Redis Pub/Sub fan-out and an optional RFC 6455 WebSocket gateway for Node.js HTTP servers.

## WebSocket gateway

```js
import { createServer } from 'node:http';
import { WebSocketGateway } from '@axrnet/realtime/gateway';

const server = createServer();
const gateway = new WebSocketGateway(server, {
  path: '/ws',
  allowedOrigins: ['https://example.com'],
  authenticate: async (request) => resolveUserFromSession(request),
  authorizeSubscribe: async (principal, channel) => principal?.permissions?.includes(`realtime:${channel}`) === true,
  maxClients: 1_000,
  maxPayloadBytes: 64 * 1024,
  maxPendingMessagesPerClient: 64,
  maxPendingMessageBytesPerClient: 256 * 1024,
  maxBufferedBytes: 1 * 1024 * 1024,
});
server.listen(3000);
// During shutdown: await gateway.close(); server.close();
```

The gateway implements uncompressed text/binary RFC 6455 frames, masked client-frame validation, control frames, message-size limits, per-client backpressure limits, heartbeat and graceful close. Pending application messages are bounded per client by both count (`maxPendingMessagesPerClient`, default 64) and aggregate payload bytes (`maxPendingMessageBytesPerClient`, defaulting to `maxPayloadBytes` (1 MiB unless overridden)). The gateway pauses a client's socket at the high-water mark and resumes parsing buffered frames after the pending queue drains below the low-water mark. A single message larger than the configured pending-byte budget closes that client with code 1013. Outbound frame admission accounts for the existing socket writable queue plus the complete new frame, including its WebSocket header. These limits are per client; size them together with `maxClients` for the deployment's memory budget. No extension/compression negotiation is enabled. Keep origin checks restrictive, authenticate upgrades, authorize every channel subscription and bind the server behind TLS in production. When using Redis Pub/Sub, inject a dedicated publisher/subscriber pair and close the adapter on shutdown. Redis Pub/Sub is transient and does not provide durable message replay.
