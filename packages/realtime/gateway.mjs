import { createHash, randomUUID } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const RESERVED_CLOSE_CODES = new Set([1004, 1005, 1006, 1015]);

/**
 * RFC 6455 WebSocket gateway attached to a Node HTTP server's `upgrade` event.
 * The gateway intentionally implements no compression or extension negotiation.
 */
export class WebSocketGateway {
  #server;
  #options;
  #clients = new Map();
  #channels = new Map();
  #pendingUpgrades = 0;
  #onUpgrade;
  #heartbeat;
  #closed = false;

  constructor(server, options = {}) {
    if (!server || typeof server.on !== 'function' || typeof server.removeListener !== 'function') {
      throw new TypeError('WebSocketGateway requires a Node HTTP server.');
    }
    this.#server = server;
    this.#options = {
      path: options.path ?? '/ws',
      maxPayloadBytes: options.maxPayloadBytes ?? 1024 * 1024,
      maxClients: options.maxClients ?? 1000,
      maxSubscriptionsPerClient: options.maxSubscriptionsPerClient ?? 50,
      maxBufferedBytes: options.maxBufferedBytes ?? 1024 * 1024,
      maxPendingMessagesPerClient: options.maxPendingMessagesPerClient ?? 64,
      maxPendingMessageBytesPerClient: options.maxPendingMessageBytesPerClient ?? (options.maxPayloadBytes ?? 1024 * 1024),
      allowNoOrigin: options.allowNoOrigin ?? false,
      allowedOrigins: options.allowedOrigins,
      allowOrigin: options.allowOrigin,
      authenticate: options.authenticate,
      authorizeSubscribe: options.authorizeSubscribe,
      onMessage: options.onMessage,
      onConnect: options.onConnect,
      onDisconnect: options.onDisconnect,
      realtime: options.realtime,
      pingIntervalMs: options.pingIntervalMs ?? 30_000,
      closeTimeoutMs: options.closeTimeoutMs ?? 2_000,
      protocol: options.protocol,
    };
    validateOptions(this.#options);
    this.#onUpgrade = (request, socket, head) => { void this.#accept(request, socket, head).catch(() => rejectUpgrade(socket, 500, 'Internal Server Error')); };
    server.on('upgrade', this.#onUpgrade);
    if (this.#options.pingIntervalMs > 0) {
      this.#heartbeat = setInterval(() => this.#heartbeatClients(), this.#options.pingIntervalMs);
      this.#heartbeat.unref?.();
    }
  }

  get clientCount() { return this.#clients.size; }
  get channelCount() { return this.#channels.size; }

  async publish(channel, event, payload) {
    this.#assertOpen();
    validateChannel(channel);
    if (typeof event !== 'string' || !event.trim()) throw new TypeError('Realtime event is required.');
    if (this.#options.realtime) {
      await this.#options.realtime.publish(channel, event, payload);
      return;
    }
    this.#fanout({ channel, event, payload, publishedAt: Date.now() });
  }

  broadcast(channel, event, payload) {
    this.#assertOpen();
    validateChannel(channel);
    this.#fanout({ channel, event, payload, publishedAt: Date.now() });
  }

  async close(code = 1001, reason = 'Server shutting down') {
    if (this.#closed) return;
    this.#closed = true;
    this.#server.removeListener('upgrade', this.#onUpgrade);
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    const clients = [...this.#clients.values()];
    for (const client of clients) closeClient(client, code, reason);
    const deadline = Date.now() + this.#options.closeTimeoutMs;
    while (this.#clients.size && Date.now() < deadline) await delay(10);
    for (const client of [...this.#clients.values()]) client.socket.destroy();
    await Promise.all([...this.#channels.keys()].map((channel) => this.#unsubscribeChannel(channel)));
  }

  async #accept(request, socket, head) {
    if (this.#closed) return rejectUpgrade(socket, 503, 'Service Unavailable');
    if (request.method !== 'GET') return rejectUpgrade(socket, 405, 'Method Not Allowed');
    let url;
    try { url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`); }
    catch { return rejectUpgrade(socket, 400, 'Bad Request'); }
    if (url.pathname !== this.#options.path) return rejectUpgrade(socket, 404, 'Not Found');
    if (!isWebSocketUpgrade(request)) return rejectUpgrade(socket, 400, 'Bad Request');
    if (this.#clients.size + this.#pendingUpgrades >= this.#options.maxClients) return rejectUpgrade(socket, 503, 'Service Unavailable');
    const key = request.headers['sec-websocket-key'];
    if (typeof key !== 'string' || !isValidWebSocketKey(key)) return rejectUpgrade(socket, 400, 'Invalid WebSocket Key');
    if (!this.#isOriginAllowed(request, socket)) return rejectUpgrade(socket, 403, 'Forbidden');

    this.#pendingUpgrades += 1;
    try {
      let principal;
      if (this.#options.authenticate) {
        try { principal = await this.#options.authenticate(request); }
        catch { return rejectUpgrade(socket, 401, 'Unauthorized'); }
        if (principal === false || principal === null || principal === undefined) return rejectUpgrade(socket, 401, 'Unauthorized');
      }
      if (this.#closed || socket.destroyed) return rejectUpgrade(socket, 503, 'Service Unavailable');
      const requestedProtocols = String(request.headers['sec-websocket-protocol'] ?? '').split(',').map((item) => item.trim()).filter(Boolean);
      const protocol = this.#options.protocol && requestedProtocols.includes(this.#options.protocol) ? this.#options.protocol : undefined;
      const accept = createHash('sha1').update(key + GUID).digest('base64');
      const headers = [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []),
        '\r\n',
      ];
      socket.write(headers.join('\r\n'));

      const client = {
        id: randomUUID(), socket, request, principal, channels: new Set(), buffer: Buffer.alloc(0),
        fragmented: undefined, alive: true, closing: false, messageChain: Promise.resolve(),
        pendingMessageCount: 0, pendingMessageBytes: 0, socketPaused: false,
      };
      this.#clients.set(client.id, client);
      socket.setNoDelay(true);
      socket.on('data', (chunk) => this.#consume(client, chunk));
      socket.on('error', () => this.#removeClient(client));
      socket.on('close', () => this.#removeClient(client));
      if (head?.length) this.#consume(client, head);
      try { await this.#options.onConnect?.(publicClient(client, this.#options.maxBufferedBytes)); }
      catch { closeClient(client, 1011, 'Connection initialization failed'); }
    } finally {
      this.#pendingUpgrades = Math.max(0, this.#pendingUpgrades - 1);
    }
  }

  #isOriginAllowed(request, socket) {
    const origin = request.headers.origin;
    if (typeof this.#options.allowOrigin === 'function') return this.#options.allowOrigin(origin, request) === true;
    if (Array.isArray(this.#options.allowedOrigins)) return typeof origin === 'string' && this.#options.allowedOrigins.includes(origin);
    if (typeof origin !== 'string') return this.#options.allowNoOrigin;
    try {
      const expected = `${socket.encrypted ? 'https' : 'http'}://${request.headers.host}`;
      return new URL(origin).origin === new URL(expected).origin;
    } catch { return false; }
  }

  #consume(client, chunk) {
    if (client.closing || !this.#clients.has(client.id)) return;
    client.buffer = client.buffer.length ? Buffer.concat([client.buffer, chunk]) : Buffer.from(chunk);
    while (client.buffer.length >= 2) {
      const first = client.buffer[0];
      const second = client.buffer[1];
      const fin = Boolean(first & 0x80);
      const rsv = first & 0x70;
      const opcode = first & 0x0f;
      const masked = Boolean(second & 0x80);
      let length = second & 0x7f;
      let offset = 2;
      if (rsv !== 0 || !masked) return closeClient(client, 1002, 'Invalid WebSocket frame');
      if (length === 126) {
        if (client.buffer.length < 4) return;
        length = client.buffer.readUInt16BE(2); offset = 4;
      } else if (length === 127) {
        if (client.buffer.length < 10) return;
        const bigLength = client.buffer.readBigUInt64BE(2);
        if (bigLength > BigInt(Number.MAX_SAFE_INTEGER)) return closeClient(client, 1009, 'Payload too large');
        length = Number(bigLength); offset = 10;
      }
      const control = opcode >= 0x8;
      if (control && (!fin || length > 125)) return closeClient(client, 1002, 'Invalid control frame');
      if (length > this.#options.maxPayloadBytes || (client.fragmented && client.fragmented.length + length > this.#options.maxPayloadBytes)) {
        return closeClient(client, 1009, 'Payload too large');
      }
      if ([0x0, 0x1, 0x2].includes(opcode)) {
        const projectedMessageBytes = opcode === 0x0 && client.fragmented
          ? client.fragmented.length + length
          : length;
        if (projectedMessageBytes > this.#options.maxPendingMessageBytesPerClient) {
          return closeClient(client, 1013, 'Message queue limit exceeded');
        }
        if (client.pendingMessageCount > 0 &&
            client.pendingMessageBytes > this.#options.maxPendingMessageBytesPerClient - projectedMessageBytes) {
          this.#pauseClient(client);
          return;
        }
      }
      if (client.buffer.length < offset + 4 + length) return;
      const mask = client.buffer.subarray(offset, offset + 4); offset += 4;
      const payload = Buffer.from(client.buffer.subarray(offset, offset + length));
      client.buffer = client.buffer.subarray(offset + length);
      for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index & 3];
      this.#handleFrame(client, { fin, opcode, payload });
      if (client.closing || client.socketPaused) return;
    }
  }

  #handleFrame(client, frame) {
    const { fin, opcode, payload } = frame;
    if (opcode === 0x8) {
      let code = 1000; let reason = '';
      if (payload.length === 1) return closeClient(client, 1002, 'Invalid close payload');
      if (payload.length >= 2) {
        code = payload.readUInt16BE(0);
        if (!isValidCloseCode(code)) return closeClient(client, 1002, 'Invalid close code');
        try { reason = new TextDecoder('utf-8', { fatal: true }).decode(payload.subarray(2)); }
        catch { return closeClient(client, 1007, 'Invalid close reason'); }
      }
      closeClient(client, code, reason);
      return;
    }
    if (opcode === 0x9) { sendFrame(client, 0xA, payload, this.#options.maxBufferedBytes); return; }
    if (opcode === 0xA) { client.alive = true; return; }
    if (![0x0, 0x1, 0x2].includes(opcode)) return closeClient(client, 1002, 'Unsupported opcode');

    if (opcode === 0x0) {
      if (!client.fragmented) return closeClient(client, 1002, 'Unexpected continuation frame');
      client.fragmented.parts.push(payload); client.fragmented.length += payload.length;
      if (fin) {
        const complete = { opcode: client.fragmented.opcode, payload: Buffer.concat(client.fragmented.parts, client.fragmented.length) };
        client.fragmented = undefined;
        this.#dispatchMessage(client, complete.opcode, complete.payload);
      }
      return;
    }
    if (client.fragmented) return closeClient(client, 1002, 'Interleaved fragmented message');
    if (fin) return this.#dispatchMessage(client, opcode, payload);
    client.fragmented = { opcode, parts: [payload], length: payload.length };
  }

  #dispatchMessage(client, opcode, payload) {
    let message = payload;
    let parsed;
    if (opcode === 0x1) {
      try { message = new TextDecoder('utf-8', { fatal: true }).decode(payload); }
      catch { return closeClient(client, 1007, 'Invalid UTF-8'); }
      try { parsed = JSON.parse(message); }
      catch { return sendJson(client, { type: 'error', code: 'INVALID_JSON' }, this.#options.maxBufferedBytes); }
    }

    const messageBytes = payload.length;
    const maxMessages = this.#options.maxPendingMessagesPerClient;
    const maxBytes = this.#options.maxPendingMessageBytesPerClient;
    if (messageBytes > maxBytes || client.pendingMessageCount >= maxMessages || client.pendingMessageBytes > maxBytes - messageBytes) {
      return closeClient(client, 1013, 'Message queue limit exceeded');
    }

    client.pendingMessageCount += 1;
    client.pendingMessageBytes += messageBytes;
    if (client.pendingMessageCount >= maxMessages || client.pendingMessageBytes >= maxBytes) this.#pauseClient(client);

    const task = client.messageChain.then(async () => {
      if (client.closing || !this.#clients.has(client.id)) return;
      if (opcode === 0x1) await this.#handleJson(client, parsed);
      else await this.#options.onMessage?.(publicClient(client, this.#options.maxBufferedBytes), message);
    });
    client.messageChain = task
      .catch(() => closeClient(client, 1011, 'Message handler failed'))
      .finally(() => this.#releasePendingMessage(client, messageBytes));
  }

  #pauseClient(client) {
    if (client.socketPaused || client.closing || client.socket.destroyed) return;
    client.socketPaused = true;
    client.socket.pause();
  }

  #releasePendingMessage(client, messageBytes) {
    client.pendingMessageCount = Math.max(0, client.pendingMessageCount - 1);
    client.pendingMessageBytes = Math.max(0, client.pendingMessageBytes - messageBytes);
    const belowMessageWatermark = client.pendingMessageCount <= Math.floor(this.#options.maxPendingMessagesPerClient / 2);
    const belowByteWatermark = client.pendingMessageBytes <= Math.floor(this.#options.maxPendingMessageBytesPerClient / 2);
    if (!client.socketPaused || !belowMessageWatermark || !belowByteWatermark || client.closing || !this.#clients.has(client.id)) return;

    client.socketPaused = false;
    if (client.buffer.length) this.#consume(client, Buffer.alloc(0));
    if (!client.socketPaused && !client.closing && !client.socket.destroyed) client.socket.resume();
  }

  async #handleJson(client, message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      sendJson(client, { type: 'error', code: 'INVALID_MESSAGE' }, this.#options.maxBufferedBytes); return;
    }
    if (message.type === 'subscribe') {
      const channel = message.channel;
      try { validateChannel(channel); }
      catch { sendJson(client, { type: 'error', code: 'INVALID_CHANNEL' }, this.#options.maxBufferedBytes); return; }
      if (!client.channels.has(channel) && client.channels.size >= this.#options.maxSubscriptionsPerClient) {
        sendJson(client, { type: 'error', code: 'SUBSCRIPTION_LIMIT' }, this.#options.maxBufferedBytes); return;
      }
      if (this.#options.authorizeSubscribe && !await this.#options.authorizeSubscribe(client.principal, channel, requestView(client.request))) {
        sendJson(client, { type: 'error', code: 'FORBIDDEN', channel }, this.#options.maxBufferedBytes); return;
      }
      await this.#subscribeClient(client, channel);
      if (client.closing || !this.#clients.has(client.id) || !client.channels.has(channel)) return;
      sendJson(client, { type: 'subscribed', channel }, this.#options.maxBufferedBytes);
      return;
    }
    if (message.type === 'unsubscribe') {
      if (typeof message.channel === 'string') await this.#unsubscribeClient(client, message.channel);
      sendJson(client, { type: 'unsubscribed', channel: message.channel }, this.#options.maxBufferedBytes);
      return;
    }
    await this.#options.onMessage?.(publicClient(client, this.#options.maxBufferedBytes), message);
  }

  async #subscribeClient(client, channel) {
    if (client.channels.has(channel) || client.closing || !this.#clients.has(client.id)) return;
    client.channels.add(channel);

    let bucket = this.#channels.get(channel);
    while (bucket?.disposing) {
      try { await bucket.disposing; }
      catch { /* A later subscriber may create a fresh channel subscription. */ }
      bucket = this.#channels.get(channel);
    }

    if (!bucket) {
      bucket = {
        clients: new Set(),
        pending: new Set(),
        unsubscribe: undefined,
        ready: Promise.resolve(),
        disposing: undefined,
      };
      this.#channels.set(channel, bucket);
      if (this.#options.realtime) {
        bucket.ready = Promise.resolve().then(() =>
          this.#options.realtime.subscribe(channel, (message) => this.#fanout(message)),
        ).then((unsubscribe) => {
          bucket.unsubscribe = unsubscribe;
        });
      }
    }

    bucket.pending.add(client);
    try {
      // Every client sharing a channel waits for the same backend subscription.
      await bucket.ready;
    } catch (error) {
      bucket.pending.delete(client);
      client.channels.delete(channel);
      if (!bucket.clients.size && !bucket.pending.size) {
        await this.#disposeChannelBucket(channel, bucket);
      }
      throw error;
    }

    bucket.pending.delete(client);
    if (client.closing || !this.#clients.has(client.id) || !client.channels.has(channel) || this.#channels.get(channel) !== bucket) {
      client.channels.delete(channel);
      if (!bucket.clients.size && !bucket.pending.size) {
        await this.#disposeChannelBucket(channel, bucket);
      }
      return;
    }
    bucket.clients.add(client);
  }

  async #unsubscribeClient(client, channel) {
    if (!client.channels.delete(channel)) return;
    const bucket = this.#channels.get(channel);
    if (!bucket) return;
    bucket.pending.delete(client);
    bucket.clients.delete(client);
    if (!bucket.clients.size && !bucket.pending.size) {
      await this.#disposeChannelBucket(channel, bucket);
    }
  }

  async #unsubscribeChannel(channel) {
    const bucket = this.#channels.get(channel);
    if (!bucket) return;
    // Gateway shutdown owns cleanup even when subscriptions are still pending.
    bucket.pending.clear();
    bucket.clients.clear();
    await this.#disposeChannelBucket(channel, bucket, true);
  }

  async #disposeChannelBucket(channel, bucket, force = false) {
    if (bucket.disposing) return bucket.disposing;
    const disposal = (async () => {
      try { await bucket.ready; }
      catch { /* A failed backend subscription has nothing to unsubscribe. */ }
      if (!force && (bucket.clients.size || bucket.pending.size)) return;
      if (this.#channels.get(channel) === bucket) this.#channels.delete(channel);
      await bucket.unsubscribe?.();
    })();
    bucket.disposing = disposal;
    try { await disposal; }
    finally { if (bucket.disposing === disposal) bucket.disposing = undefined; }
  }

  #fanout(message) {
    const bucket = this.#channels.get(message.channel);
    if (!bucket) return;
    const data = JSON.stringify({ type: 'event', channel: message.channel, event: message.event, payload: message.payload, publishedAt: message.publishedAt });
    for (const client of [...bucket.clients]) sendFrame(client, 0x1, Buffer.from(data), this.#options.maxBufferedBytes);
  }

  #heartbeatClients() {
    for (const client of this.#clients.values()) {
      if (!client.alive) { client.socket.destroy(); continue; }
      client.alive = false;
      sendFrame(client, 0x9, Buffer.from(randomUUID()), this.#options.maxBufferedBytes);
    }
  }

  #removeClient(client) {
    if (!this.#clients.delete(client.id)) return;
    client.closing = true;
    client.buffer = Buffer.alloc(0);
    client.fragmented = undefined;
    for (const channel of [...client.channels]) void this.#unsubscribeClient(client, channel).catch(() => undefined);
    void Promise.resolve(this.#options.onDisconnect?.(publicClient(client, this.#options.maxBufferedBytes))).catch(() => undefined);
  }

  #assertOpen() { if (this.#closed) throw new Error('WebSocketGateway is closed.'); }
}

function validateOptions(options) {
  if (!options.path.startsWith('/')) throw new TypeError('WebSocket path must start with /.');
  for (const key of ['maxPayloadBytes', 'maxClients', 'maxSubscriptionsPerClient', 'maxBufferedBytes', 'maxPendingMessagesPerClient', 'maxPendingMessageBytesPerClient']) {
    if (!Number.isSafeInteger(options[key]) || options[key] < 1) throw new TypeError(`${key} must be a positive safe integer.`);
  }
  if (!Number.isFinite(options.pingIntervalMs) || options.pingIntervalMs < 0) throw new TypeError('pingIntervalMs must be non-negative.');
  if (!Number.isFinite(options.closeTimeoutMs) || options.closeTimeoutMs < 0) throw new TypeError('closeTimeoutMs must be non-negative.');
}
function validateChannel(channel) {
  if (typeof channel !== 'string' || !/^[A-Za-z0-9:_./-]{1,128}$/.test(channel) || channel.includes('..')) throw new TypeError('Invalid realtime channel.');
}
function isWebSocketUpgrade(request) {
  return String(request.headers.upgrade ?? '').toLowerCase() === 'websocket'
    && String(request.headers.connection ?? '').toLowerCase().split(',').map((v) => v.trim()).includes('upgrade')
    && request.headers['sec-websocket-version'] === '13';
}
function isValidWebSocketKey(key) {
  try { const decoded = Buffer.from(key, 'base64'); return decoded.length === 16 && decoded.toString('base64') === key; }
  catch { return false; }
}
function isValidCloseCode(code) { return code >= 1000 && code < 5000 && !RESERVED_CLOSE_CODES.has(code) && !(code >= 1016 && code < 3000); }
function sendJson(client, value, maxBufferedBytes) { sendFrame(client, 0x1, Buffer.from(JSON.stringify(value)), maxBufferedBytes); }
function sendFrame(client, opcode, payload, maxBufferedBytes) {
  if (client.closing || client.socket.destroyed) return false;
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let header;
  if (body.length < 126) { header = Buffer.from([0x80 | opcode, body.length]); }
  else if (body.length <= 0xffff) { header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(body.length, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(body.length), 2); }
  const frameLength = header.length + body.length;
  if (frameLength > maxBufferedBytes || client.socket.writableLength > maxBufferedBytes - frameLength) {
    closeClient(client, 1013, 'Client is too slow');
    return false;
  }
  return client.socket.write(Buffer.concat([header, body]));
}
function closeClient(client, code, reason) {
  if (client.closing) return;
  client.closing = true;
  let safeText = '';
  let safeLength = 0;
  for (const character of String(reason)) {
    const characterBytes = Buffer.byteLength(character);
    if (safeLength + characterBytes > 123) break;
    safeText += character;
    safeLength += characterBytes;
  }
  const safeReason = Buffer.from(safeText);
  const payload = Buffer.alloc(2 + safeReason.length);
  payload.writeUInt16BE(isValidCloseCode(code) ? code : 1000, 0); safeReason.copy(payload, 2);
  const body = Buffer.concat([Buffer.from([0x88, payload.length]), payload]);
  try { client.socket.end(body); } catch { client.socket.destroy(); }
}
function rejectUpgrade(socket, status, message) {
  if (socket.destroyed) return;
  const body = `${message}\n`;
  socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}
function publicClient(client, maxBufferedBytes) {
  return Object.freeze({ id: client.id, principal: client.principal, channels: Object.freeze([...client.channels]), send: (value) => sendJson(client, value, maxBufferedBytes), close: (code, reason) => closeClient(client, code ?? 1000, reason ?? '') });
}
function requestView(request) { return Object.freeze({ method: request.method, url: request.url, headers: request.headers }); }
function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
