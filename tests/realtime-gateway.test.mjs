import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createServer } from 'node:http';
import { WebSocketGateway } from '../packages/realtime/gateway.mjs';

function maskedFrame(value) {
  const payload = Buffer.from(value);
  const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const header = payload.length < 126 ? Buffer.from([0x81, 0x80 | payload.length]) : Buffer.from([0x81, 0xfe, payload.length >> 8, payload.length & 255]);
  const body = Buffer.from(payload);
  for (let index = 0; index < body.length; index += 1) body[index] ^= mask[index & 3];
  return Buffer.concat([header, mask, body]);
}
function maskedControlFrame(opcode, value = Buffer.alloc(0)) {
  const payload = Buffer.from(value);
  const mask = Buffer.from([0x21, 0x43, 0x65, 0x87]);
  const body = Buffer.from(payload);
  for (let index = 0; index < body.length; index += 1) body[index] ^= mask[index & 3];
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | body.length]), mask, body]);
}
function waitFor(predicate, timeoutMs = 1500, label = 'WebSocket data') {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const value = predicate();
      if (value) { clearInterval(timer); resolve(value); }
      else if (Date.now() - started > timeoutMs) { clearInterval(timer); reject(new Error(`Timed out waiting for ${label}`)); }
    }, 5);
  });
}

test('WebSocket gateway accepts same-origin upgrade, handles subscription and broadcasts', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const gateway = new WebSocketGateway(server, { path: '/ws', pingIntervalMs: 0, allowedOrigins: [origin] });
  t.after(async () => { await gateway.close(); await new Promise((resolve) => server.close(resolve)); });

  const socket = net.connect(address.port, '127.0.0.1');
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  let received = Buffer.alloc(0);
  socket.on('data', (chunk) => { received = Buffer.concat([received, chunk]); });
  socket.write([
    'GET /ws HTTP/1.1', `Host: 127.0.0.1:${address.port}`, 'Upgrade: websocket', 'Connection: Upgrade',
    'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', `Origin: ${origin}`, '\r\n',
  ].join('\r\n'));
  await waitFor(() => received.includes(Buffer.from('\r\n\r\n')));
  assert.match(received.toString('latin1'), /^HTTP\/1\.1 101 Switching Protocols/);
  received = received.subarray(received.indexOf(Buffer.from('\r\n\r\n')) + 4);

  socket.write(maskedFrame(JSON.stringify({ type: 'subscribe', channel: 'news' })));
  await waitFor(() => gateway.channelCount === 1);
  gateway.broadcast('news', 'article.created', { id: 42 });
  await waitFor(() => received.length > 0);
  const opcode = received[0] & 0x0f;
  let length = received[1] & 0x7f;
  let offset = 2;
  if (length === 126) { length = received.readUInt16BE(2); offset = 4; }
  const payload = JSON.parse(received.subarray(offset, offset + length).toString('utf8'));
  assert.equal(opcode, 1);
  assert.equal(payload.type, 'subscribed');
  assert.equal(payload.channel, 'news');
  const frameTwo = received.subarray(offset + length);
  await waitFor(() => frameTwo.length > 0);
  let length2 = frameTwo[1] & 0x7f; let offset2 = 2;
  if (length2 === 126) { length2 = frameTwo.readUInt16BE(2); offset2 = 4; }
  const event = JSON.parse(frameTwo.subarray(offset2, offset2 + length2).toString('utf8'));
  assert.equal(event.event, 'article.created');
  assert.deepEqual(event.payload, { id: 42 });
  socket.destroy();
});

test('WebSocket gateway rejects untrusted Origin before upgrade', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const gateway = new WebSocketGateway(server, { path: '/ws', pingIntervalMs: 0, allowedOrigins: ['https://trusted.example'] });
  t.after(async () => { await gateway.close(); await new Promise((resolve) => server.close(resolve)); });
  const socket = net.connect(address.port, '127.0.0.1');
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  let received = '';
  socket.on('data', (chunk) => { received += chunk.toString('utf8'); });
  socket.write([
    'GET /ws HTTP/1.1', `Host: 127.0.0.1:${address.port}`, 'Upgrade: websocket', 'Connection: Upgrade',
    'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', 'Origin: https://evil.example', '\r\n',
  ].join('\r\n'));
  await waitFor(() => received.length > 0);
  assert.match(received, /^HTTP\/1\.1 403 Forbidden/);
  assert.equal(gateway.clientCount, 0);
  socket.destroy();
});

test('WebSocket gateway rejects missing authentication principals and counts pending handshakes', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  let releaseAuthentication;
  let authenticateStarted;
  const started = new Promise((resolve) => { authenticateStarted = resolve; });
  const authGate = new Promise((resolve) => { releaseAuthentication = resolve; });
  const gateway = new WebSocketGateway(server, {
    path: '/ws', pingIntervalMs: 0, maxClients: 1,
    authenticate: async () => { authenticateStarted(); await authGate; return undefined; },
  });
  t.after(async () => { releaseAuthentication(); await gateway.close(); await new Promise((resolve) => server.close(resolve)); });

  const first = net.connect(address.port, '127.0.0.1');
  await new Promise((resolve, reject) => { first.once('connect', resolve); first.once('error', reject); });
  let firstData = '';
  first.on('data', (chunk) => { firstData += chunk.toString('utf8'); });
  const request = [
    'GET /ws HTTP/1.1', `Host: 127.0.0.1:${address.port}`, 'Upgrade: websocket', 'Connection: Upgrade',
    'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', `Origin: ${origin}`, '\r\n',
  ].join('\r\n');
  first.write(request);
  await started;

  const second = net.connect(address.port, '127.0.0.1');
  await new Promise((resolve, reject) => { second.once('connect', resolve); second.once('error', reject); });
  let secondData = '';
  second.on('data', (chunk) => { secondData += chunk.toString('utf8'); });
  second.write(request);
  await waitFor(() => secondData.length > 0);
  assert.match(secondData, /^HTTP\/1\.1 503 Service Unavailable/);
  releaseAuthentication();
  await waitFor(() => firstData.length > 0);
  assert.match(firstData, /^HTTP\/1\.1 401 Unauthorized/);
  assert.equal(gateway.clientCount, 0);
  first.destroy(); second.destroy();
});

test('WebSocket gateway cleans up async Redis subscriptions when a client disconnects mid-subscribe', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  let finishSubscribe;
  let subscribeCalled;
  const started = new Promise((resolve) => { subscribeCalled = resolve; });
  const subscription = new Promise((resolve) => { finishSubscribe = resolve; });
  let unsubscribeCalls = 0;
  const realtime = { publish: async () => {}, subscribe: async () => { subscribeCalled(); return subscription; } };
  const gateway = new WebSocketGateway(server, { path: '/ws', pingIntervalMs: 0, realtime });
  t.after(async () => { finishSubscribe(() => {}); await gateway.close(); await new Promise((resolve) => server.close(resolve)); });

  const socket = net.connect(address.port, '127.0.0.1');
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  let received = Buffer.alloc(0);
  socket.on('data', (chunk) => { received = Buffer.concat([received, chunk]); });
  socket.write([
    'GET /ws HTTP/1.1', `Host: 127.0.0.1:${address.port}`, 'Upgrade: websocket', 'Connection: Upgrade',
    'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', `Origin: ${origin}`, '\r\n',
  ].join('\r\n'));
  await waitFor(() => received.includes(Buffer.from('\r\n\r\n')), 1500, 'WebSocket handshake');
  socket.write(maskedFrame(JSON.stringify({ type: 'subscribe', channel: 'slow-channel' })));
  await started;
  const closePayload = Buffer.alloc(2); closePayload.writeUInt16BE(1000);
  socket.write(maskedControlFrame(0x8, closePayload));
  await waitFor(() => gateway.clientCount === 0, 1500, 'gateway client disconnect');
  finishSubscribe(async () => { unsubscribeCalls += 1; });
  await waitFor(() => unsubscribeCalls === 1, 1500, 'async realtime unsubscribe cleanup');
  assert.equal(gateway.channelCount, 0);
});

test('WebSocket gateway pauses a client at the pending-message count limit and resumes after draining', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const handled = [];
  let markFirstStarted;
  const firstStarted = new Promise((resolve) => { markFirstStarted = resolve; });
  const gateway = new WebSocketGateway(server, {
    path: '/ws', pingIntervalMs: 0, allowedOrigins: [origin],
    maxPendingMessagesPerClient: 2,
    maxPendingMessageBytesPerClient: 4096,
    onMessage: async (_client, message) => {
      handled.push(message.id);
      if (message.id === 1) { markFirstStarted(); await firstGate; }
    },
  });
  t.after(async () => { releaseFirst(); await gateway.close(); await new Promise((resolve) => server.close(resolve)); });

  const socket = net.connect(address.port, '127.0.0.1');
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  let received = Buffer.alloc(0);
  socket.on('data', (chunk) => { received = Buffer.concat([received, chunk]); });
  socket.write([
    'GET /ws HTTP/1.1', `Host: 127.0.0.1:${address.port}`, 'Upgrade: websocket', 'Connection: Upgrade',
    'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', `Origin: ${origin}`, '\r\n',
  ].join('\r\n'));
  await waitFor(() => received.includes(Buffer.from('\r\n\r\n')), 1500, 'WebSocket handshake');
  received = received.subarray(received.indexOf(Buffer.from('\r\n\r\n')) + 4);

  const frames = Array.from({ length: 5 }, (_, index) => maskedFrame(JSON.stringify({ type: 'work', id: index + 1 })));
  const ping = maskedControlFrame(0x9, Buffer.from('p'));
  socket.write(Buffer.concat([...frames, ping]));
  await firstStarted;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(handled, [1]);
  assert.equal(received.includes(Buffer.from([0x8a, 0x01, 0x70])), false, 'ping after the queue high-water mark must remain unread');

  releaseFirst();
  await waitFor(() => handled.length === 5 && received.includes(Buffer.from([0x8a, 0x01, 0x70])), 2500, 'queued messages and deferred ping');
  assert.deepEqual(handled, [1, 2, 3, 4, 5]);
  socket.destroy();
});

test('WebSocket gateway applies the pending-payload byte limit independently of message count', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const payload = JSON.stringify({ type: 'work', data: 'x'.repeat(32) });
  const payloadBytes = Buffer.byteLength(payload);
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  let handled = 0;
  const gateway = new WebSocketGateway(server, {
    path: '/ws', pingIntervalMs: 0, allowedOrigins: [origin],
    maxPendingMessagesPerClient: 20,
    maxPendingMessageBytesPerClient: payloadBytes * 2,
    onMessage: async () => { handled += 1; if (handled === 1) await firstGate; },
  });
  t.after(async () => { releaseFirst(); await gateway.close(); await new Promise((resolve) => server.close(resolve)); });

  const socket = net.connect(address.port, '127.0.0.1');
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  let received = Buffer.alloc(0);
  socket.on('data', (chunk) => { received = Buffer.concat([received, chunk]); });
  socket.write([
    'GET /ws HTTP/1.1', `Host: 127.0.0.1:${address.port}`, 'Upgrade: websocket', 'Connection: Upgrade',
    'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', `Origin: ${origin}`, '\r\n',
  ].join('\r\n'));
  await waitFor(() => received.includes(Buffer.from('\r\n\r\n')), 1500, 'WebSocket handshake');
  received = received.subarray(received.indexOf(Buffer.from('\r\n\r\n')) + 4);
  socket.write(Buffer.concat([
    maskedFrame(payload), maskedFrame(payload), maskedFrame(payload), maskedControlFrame(0x9, Buffer.from('b')),
  ]));
  await waitFor(() => handled === 1, 1500, 'first queued message');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(handled, 1);
  assert.equal(received.includes(Buffer.from([0x8a, 0x01, 0x62])), false, 'byte limit must pause reads before the trailing ping');

  releaseFirst();
  await waitFor(() => handled === 3 && received.includes(Buffer.from([0x8a, 0x01, 0x62])), 2500, 'byte-limited queue drain');
  assert.equal(handled, 3);
  socket.destroy();
});

test('WebSocket gateway includes the new frame in its outbound writable-buffer limit', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const gateway = new WebSocketGateway(server, {
    path: '/ws', pingIntervalMs: 0, allowedOrigins: [origin], maxBufferedBytes: 64,
    onConnect: (client) => { client.send({ data: 'x'.repeat(256) }); },
  });
  t.after(async () => { await gateway.close(); await new Promise((resolve) => server.close(resolve)); });

  const socket = net.connect(address.port, '127.0.0.1');
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  let received = Buffer.alloc(0);
  socket.on('data', (chunk) => { received = Buffer.concat([received, chunk]); });
  socket.write([
    'GET /ws HTTP/1.1', `Host: 127.0.0.1:${address.port}`, 'Upgrade: websocket', 'Connection: Upgrade',
    'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', `Origin: ${origin}`, '\r\n',
  ].join('\r\n'));
  await waitFor(() => received.includes(Buffer.from('\r\n\r\n')) && received.includes(Buffer.from([0x88])), 1500, 'outbound backpressure close frame');
  const headerEnd = received.indexOf(Buffer.from('\r\n\r\n')) + 4;
  const closeFrame = received.subarray(headerEnd);
  assert.equal(closeFrame[0] & 0x0f, 0x8);
  assert.equal(closeFrame.readUInt16BE(2), 1013);
  socket.destroy();
});

test('WebSocket gateway validates pending-message backpressure options', () => {
  const server = createServer();
  assert.throws(() => new WebSocketGateway(server, { maxPendingMessagesPerClient: 0 }), /maxPendingMessagesPerClient/);
  assert.throws(() => new WebSocketGateway(server, { maxPendingMessageBytesPerClient: -1 }), /maxPendingMessageBytesPerClient/);
  assert.throws(() => new WebSocketGateway(server, { maxPendingMessageBytesPerClient: 1.5 }), /maxPendingMessageBytesPerClient/);
});
