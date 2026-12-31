# @axrnet/notifications

A channel-based notification dispatcher for AXRNET applications.

## Installation

```bash
pnpm add @axrnet/notifications
```

Requires Node.js 22.16.0 or later.

## Define a channel

```ts
import {
  NotificationDispatcher,
  type Notification,
  type NotificationChannel
} from '@axrnet/notifications';

const emailChannel: NotificationChannel = {
  name: 'email',

  async send(recipient, notification) {
    console.log('Send to:', recipient);
    console.log(notification.title, notification.body);
  }
};

const dispatcher = new NotificationDispatcher();
dispatcher.register(emailChannel);

const message: Notification = {
  type: 'account.notice',
  title: 'Welcome',
  body: 'Your account is ready.'
};

await dispatcher.send(
  'user@example.com',
  message,
  ['email']
);
```

## API

- `register(channel)` registers a uniquely named channel and returns the dispatcher.
- `send(recipient, notification, channelNames)` sends to the selected channels.

A notification contains `type`, `title`, `body` and optional structured `data`.

## Delivery behavior

Selected channel names are validated before sending begins.

Channel sends run concurrently. The dispatcher waits for all selected sends to settle. If one or more fail, it throws an `AggregateError` containing the failures.

Successful sends are not rolled back when another channel fails.

## Limitations

The package does not bundle email, SMS, push or messaging-provider transports. Implement `NotificationChannel` using your provider of choice.

It does not provide retries, persistent delivery records, scheduling, deduplication, delivery receipts or automatic idempotency. Implement these policies in the channel or application layer.

## Public exports

`NotificationDispatcher`, `Notification`, `NotificationChannel`.