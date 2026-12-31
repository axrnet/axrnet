import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createServer } from 'node:http';
import { WebSocketGateway } from '../packages/realtime/gateway.mjs';

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

function maskedFrame(value) {
  const payload = Buffer.from(value);
  const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const header = payload.length < 126
    ? Buffer.from([0x81, 0x80 | payload.length])
    : Buffer.from([0x81, 0xfe, payload.length >> 8, payload.length & 255]);
  const body = Buffer.from(payload);
  for (let index = 0; index < body.length; index += 1) body[index] ^= mask[index & 3];
  return Buffer.concat([header, mask, body]);
}

function waitFor(predicate, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const value = predicate();
      if (value) { clearInterval(timer); resolve(value); }
      else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error('Timed out waiting for WebSocket condition'));
      }
    }, 5);
  });
}

function connectWebSocket(port, origin) {
  const socket = net.connect(port, '127.0.0.1');
  let data = Buffer.alloc(0);
  const handshake = deferred();
  socket.on('data', (chunk) => {
    data = Buffer.concat([data, chunk]);
    if (!handshake.done && data.includes(Buffer.from('\r\n\r\n'))) {
      const boundary = data.indexOf(Buffer.from('\r\n\r\n')) + 4;
      data = data.subarray(boundary);
      handshake.done = true;
      handshake.resolve();
    }
  });
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.write([
        'GET /ws HTTP/1.1', `Host: 127.0.0.1:${port}`, 'Upgrade: websocket', 'Connection: Upgrade',
        'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', `Origin: ${origin}`, '\r\n',
      ].join('\r\n'));
    });
    handshake.promise.then(() => resolve({ socket, read: () => data, send: (value) => socket.write(maskedFrame(JSON.stringify(value))) }), reject);
  });
}

function parseTextFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    let length = second & 0x7f;
    let headerLength = 2;
    if (length === 126) {
      if (offset + 4 > buffer.length) break;
      length = buffer.readUInt16BE(offset + 2);
      headerLength = 4;
    } else if (length === 127) {
      break;
    }
    if (offset + headerLength + length > buffer.length) break;
    if ((first & 0x0f) === 1) {
      try { messages.push(JSON.parse(buffer.subarray(offset + headerLength, offset + headerLength + length).toString('utf8'))); }
      catch { /* Ignore non-JSON test frames. */ }
    }
    offset += headerLength + length;
  }
  return messages;
}

test('gateway does not acknowledge a second client before shared backend subscription is ready', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  const backendStarted = deferred();
  const backendGate = deferred();
  const realtime = {
    async publish() {},
    async subscribe() {
      backendStarted.resolve();
      await backendGate.promise;
      return async () => {};
    },
  };
  const gateway = new WebSocketGateway(server, {
    path: '/ws', pingIntervalMs: 0, allowedOrigins: [origin], realtime,
  });
  t.after(async () => {
    backendGate.resolve();
    await gateway.close();
    await new Promise((resolve) => server.close(resolve));
  });

  const first = await connectWebSocket(port, origin);
  const second = await connectWebSocket(port, origin);
  first.send({ type: 'subscribe', channel: 'race' });
  await backendStarted.promise;
  second.send({ type: 'subscribe', channel: 'race' });
  await new Promise((resolve) => setTimeout(resolve, 60));

  const beforeReady = parseTextFrames(second.read());
  assert.equal(
    beforeReady.some((message) => message.type === 'subscribed'),
    false,
    'second client must wait for the shared backend subscription acknowledgement',
  );

  backendGate.resolve();
  await waitFor(() => parseTextFrames(first.read()).some((message) => message.type === 'subscribed'));
  await waitFor(() => parseTextFrames(second.read()).some((message) => message.type === 'subscribed'));
  first.socket.destroy();
  second.socket.destroy();
});

test('gateway rejects all pending clients when the shared backend subscription fails', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  const backendStarted = deferred();
  const backendGate = deferred();
  const realtime = {
    async publish() {},
    async subscribe() {
      backendStarted.resolve();
      await backendGate.promise;
      throw new Error('simulated backend subscription failure');
    },
  };
  const gateway = new WebSocketGateway(server, {
    path: '/ws', pingIntervalMs: 0, allowedOrigins: [origin], realtime,
  });
  t.after(async () => {
    backendGate.resolve();
    await gateway.close();
    await new Promise((resolve) => server.close(resolve));
  });

  const first = await connectWebSocket(port, origin);
  const second = await connectWebSocket(port, origin);
  first.send({ type: 'subscribe', channel: 'failing' });
  await backendStarted.promise;
  second.send({ type: 'subscribe', channel: 'failing' });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(parseTextFrames(second.read()).some((message) => message.type === 'subscribed'), false);

  backendGate.resolve();
  await waitFor(() => gateway.clientCount === 0);
  assert.equal(gateway.channelCount, 0, 'failed shared subscription must not leave a stale channel bucket');
  first.socket.destroy();
  second.socket.destroy();
});
