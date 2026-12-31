export interface RealtimeMessage<T = unknown> { readonly channel: string; readonly event: string; readonly payload: T; readonly publishedAt: number; }
export type RealtimeHandler<T = unknown> = (message: RealtimeMessage<T>) => void | Promise<void>;
export interface RealtimeAdapter {
  publish<T>(channel: string, event: string, payload: T): Promise<void>;
  subscribe<T>(channel: string, handler: RealtimeHandler<T>): Promise<() => Promise<void>>;
  close(): Promise<void>;
}
/** Single-process adapter for development and tests only; use Redis/NATS/PubSub for multiple instances. */
export class MemoryRealtimeAdapter implements RealtimeAdapter {
  private readonly handlers = new Map<string, Set<RealtimeHandler>>();
  private closed = false;
  public async publish<T>(channel: string, event: string, payload: T): Promise<void> {
    this.assertOpen();
    const message: RealtimeMessage<T> = { channel, event, payload, publishedAt: Date.now() };
    for (const handler of [...(this.handlers.get(channel) ?? [])]) await handler(message);
  }
  public async subscribe<T>(channel: string, handler: RealtimeHandler<T>): Promise<() => Promise<void>> {
    this.assertOpen();
    const bucket = this.handlers.get(channel) ?? new Set<RealtimeHandler>();
    bucket.add(handler as RealtimeHandler);
    this.handlers.set(channel, bucket);
    return async () => { bucket.delete(handler as RealtimeHandler); if (!bucket.size) this.handlers.delete(channel); };
  }
  public async close(): Promise<void> { this.closed = true; this.handlers.clear(); }
  private assertOpen(): void { if (this.closed) throw new Error('Realtime adapter has been closed'); }
}

export interface RedisPublisherClient { publish(channel: string, message: string): Promise<number>; }
export interface RedisSubscriberClient {
  subscribe(channel: string, listener: (message: string, channel?: string) => void): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
}

interface RedisChannelSubscription {
  readonly handlers: Set<RealtimeHandler>;
  ready: Promise<void>;
  subscribed: boolean;
  unsubscribing?: Promise<void>;
}

/** Redis Pub/Sub adapter for cross-process event fan-out; pair with a WebSocket gateway for browser clients. */
export class RedisPubSubRealtimeAdapter implements RealtimeAdapter {
  private readonly channels = new Map<string, RedisChannelSubscription>();
  private closed = false;
  private closePromise?: Promise<void>;
  public constructor(private readonly publisher: RedisPublisherClient, private readonly subscriber: RedisSubscriberClient, private readonly prefix = 'axrnet:realtime:') {}

  public async publish<T>(channel: string, event: string, payload: T): Promise<void> {
    this.assertOpen();
    if (!channel.trim() || !event.trim()) throw new TypeError('Realtime channel and event are required');
    const message: RealtimeMessage<T> = { channel, event, payload, publishedAt: Date.now() };
    await this.publisher.publish(`${this.prefix}${channel}`, JSON.stringify(message));
  }

  public async subscribe<T>(channel: string, handler: RealtimeHandler<T>): Promise<() => Promise<void>> {
    this.assertOpen();
    if (!channel.trim()) throw new TypeError('Realtime channel is required');

    let state: RedisChannelSubscription;
    while (true) {
      this.assertOpen();
      const existing = this.channels.get(channel);
      if (existing?.unsubscribing) {
        try { await existing.unsubscribing; }
        catch { /* Keep the existing subscription available for a later retry. */ }
        continue;
      }

      if (existing) {
        state = existing;
      } else {
        state = { handlers: new Set<RealtimeHandler>(), ready: Promise.resolve(), subscribed: false };
        this.channels.set(channel, state);
        state.ready = Promise.resolve().then(async () => {
          await this.subscriber.subscribe(`${this.prefix}${channel}`, (raw) => {
            if (this.closed || this.channels.get(channel) !== state) return;
            let message: RealtimeMessage;
            try { message = JSON.parse(raw) as RealtimeMessage; }
            catch { return; }
            if (!message || message.channel !== channel || typeof message.event !== 'string') return;
            for (const listener of [...state.handlers]) {
              Promise.resolve(listener(message)).catch(() => undefined);
            }
          });
          state.subscribed = true;
        });
      }

      state.handlers.add(handler as RealtimeHandler);
      try {
        await state.ready;
        this.assertOpen();
        if (this.channels.get(channel) !== state || !state.subscribed) {
          throw new Error('Realtime channel subscription is no longer active');
        }
      } catch (error) {
        state.handlers.delete(handler as RealtimeHandler);
        if (!this.closed && !state.handlers.size && this.channels.get(channel) === state && !state.subscribed) {
          this.channels.delete(channel);
        }
        throw error;
      }
      break;
    }

    let active = true;
    return async () => {
      if (!active) return;
      active = false;
      await this.releaseHandler(channel, state, handler as RealtimeHandler);
    };
  }

  public close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.closePromise = (async () => {
      const entries = [...this.channels.entries()];
      const results = await Promise.allSettled(entries.map(async ([channel, state]) => {
        if (state.unsubscribing) {
          try { await state.unsubscribing; }
          catch { /* Retry the unsubscribe below if the channel is still active. */ }
        }
        try { await state.ready; }
        catch { /* A failed subscribe has no active server subscription to close. */ }
        if (state.subscribed) {
          await this.subscriber.unsubscribe(`${this.prefix}${channel}`);
          state.subscribed = false;
        }
      }));
      this.channels.clear();
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failures.length) {
        throw new AggregateError(failures.map((failure) => failure.reason), 'Failed to close Redis realtime subscriptions');
      }
    })();
    return this.closePromise;
  }

  private async releaseHandler(channel: string, state: RedisChannelSubscription, handler: RealtimeHandler): Promise<void> {
    state.handlers.delete(handler);
    if (state.handlers.size || this.closed || this.channels.get(channel) !== state) return;
    if (state.unsubscribing) return state.unsubscribing;

    const unsubscribe = (async () => {
      try { await state.ready; }
      catch {
        if (!state.handlers.size && this.channels.get(channel) === state) this.channels.delete(channel);
        return;
      }
      if (this.closed || state.handlers.size || this.channels.get(channel) !== state) return;
      if (state.subscribed) {
        await this.subscriber.unsubscribe(`${this.prefix}${channel}`);
        state.subscribed = false;
      }
      if (!state.handlers.size && this.channels.get(channel) === state) this.channels.delete(channel);
    })();
    state.unsubscribing = unsubscribe;
    try { await unsubscribe; }
    finally { if (state.unsubscribing === unsubscribe) state.unsubscribing = undefined; }
  }

  private assertOpen(): void { if (this.closed) throw new Error('Realtime adapter has been closed'); }
}
