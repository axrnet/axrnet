# @axrnet/mail

Message validation and mail transport abstractions for AXRNET.

`MemoryMailTransport` is for tests. `NodemailerTransport` adapts an already configured Nodemailer transporter; install `nodemailer` in the consuming application and configure SMTP, authentication and TLS there.

```ts
import nodemailer from 'nodemailer';
import { Mailer, NodemailerTransport } from '@axrnet/mail';

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT ?? 587),
  secure: process.env.SMTP_SECURE === 'true',
  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
});

const mailer = new Mailer(new NodemailerTransport(transporter), {
  from: { email: 'no-reply@example.com', name: 'Example' },
});
await mailer.send({ to: { email: 'user@example.com' }, subject: 'Welcome', text: 'Hello.' });
```

SMTP delivery, retries, bounce processing, suppression lists and delivery telemetry need external configuration/services and live integration testing.
