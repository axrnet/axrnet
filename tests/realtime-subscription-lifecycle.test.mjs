import test from 'node:test';
import assert from 'node:assert/strict';
import { RedisPubSubRealtimeAdapter } from '../packages/realtime/dist/index.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('Redis Pub/Sub shares one in-flight subscription for concurrent handlers', async () => {
  const gate = deferred();
  const started = deferred();
  const received = [];
  const callbacks = [];
  let subscribeCalls = 0;
  let unsubscribeCalls = 0;

  const subscriber = {
    async subscribe(_channel, listener) {
      subscribeCalls += 1;
      callbacks.push(listener);
      started.resolve();
      await gate.promise;
    },
    async unsubscribe() { unsubscribeCalls += 1; },
  };
  const adapter = new RedisPubSubRealtimeAdapter({ async publish() { return 1; } }, subscriber);

  const first = adapter.subscribe('shared', (message) => received.push(`first:${message.payload}`));
  await started.promise;
  const second = adapter.subscribe('shared', (message) => received.push(`second:${message.payload}`));
  await sleep(10);
  assert.equal(subscribeCalls, 1, 'one backend subscribe must be in flight per channel');

  gate.resolve();
  const [unsubscribeFirst, unsubscribeSecond] = await Promise.all([first, second]);
  callbacks[0](JSON.stringify({ channel: 'shared', event: 'changed', payload: 'ok', publishedAt: 1 }));
  await sleep(0);
  assert.deepEqual(received, ['first:ok', 'second:ok']);

  await unsubscribeFirst();
  assert.equal(unsubscribeCalls, 0, 'one remaining handler must keep the backend subscription');
  await unsubscribeSecond();
  assert.equal(unsubscribeCalls, 1, 'last handler must unsubscribe exactly once');
  await adapter.close();
});

test('Redis Pub/Sub close waits for an in-flight subscribe and cleans it up', async () => {
  const gate = deferred();
  const started = deferred();
  let subscribeCalls = 0;
  let unsubscribeCalls = 0;

  const subscriber = {
    async subscribe() { subscribeCalls += 1; started.resolve(); await gate.promise; },
    async unsubscribe() { unsubscribeCalls += 1; },
  };
  const adapter = new RedisPubSubRealtimeAdapter({ async publish() { return 1; } }, subscriber);

  const subscribing = adapter.subscribe('pending', () => {});
  await started.promise;

  let closed = false;
  const closing = adapter.close().then(() => { closed = true; });
  await sleep(10);
  assert.equal(closed, false, 'close must wait while the backend subscribe is unresolved');
  assert.equal(unsubscribeCalls, 0);

  gate.resolve();
  await assert.rejects(subscribing, /closed/i);
  await closing;
  assert.equal(subscribeCalls, 1);
  assert.equal(unsubscribeCalls, 1, 'close must undo the backend subscription that completed late');
  await assert.rejects(adapter.subscribe('after-close', () => {}), /closed/i);
});
