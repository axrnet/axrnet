# @axrnet/events

A small typed asynchronous in-process event bus for AXRNET applications.

## Installation

```bash
pnpm add @axrnet/events
```

Requires Node.js 22.16.0 or later.

## Usage

```ts
import { EventBus } from '@axrnet/events';

type AppEvents = {
  'user.created': {
    id: string;
    email: string;
  };
};

const events = new EventBus<AppEvents>();

const unsubscribe = events.on('user.created', async (user) => {
  console.log('Created user:', user.id);
});

await events.emit('user.created', {
  id: 'user-1',
  email: 'user@example.com'
});

unsubscribe();
```

## API

- `on(name, listener)` registers a listener and returns an unsubscribe function.
- `once(name, listener)` registers a listener for one emission.
- `off(name, listener)` removes a listener.
- `emit(name, payload)` awaits listeners in registration order.
- `listenerCount(name)` returns the current listener count.
- `clear()` removes every listener.

Listeners can return either `void` or a Promise.

## Execution semantics

Listener execution is sequential, not parallel. `emit()` waits for each listener before continuing.

A rejected listener causes `emit()` to reject. Later listeners in that emission are not guaranteed to run after such a failure.

The bus is in-process and does not persist events.

## Limitations

This package does not provide a durable event log, replay, distributed delivery, retries, an outbox or exactly-once processing.

For cross-process fan-out, use an appropriate external messaging adapter. Do not treat this EventBus as a replacement for a durable queue.

## Public exports

`EventBus`, `EventListener` and `EventMap`.