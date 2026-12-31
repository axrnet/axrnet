export interface Notification { readonly type: string; readonly title: string; readonly body: string; readonly data?: Readonly<Record<string, unknown>>; }
export interface NotificationChannel { readonly name: string; send(recipient: string, notification: Notification): Promise<void>; }
export class NotificationDispatcher {
  private readonly channels = new Map<string, NotificationChannel>();
  public register(channel: NotificationChannel): this {
    if (this.channels.has(channel.name)) throw new Error(`Notification channel already registered: ${channel.name}`);
    this.channels.set(channel.name, channel);
    return this;
  }
  public async send(recipient: string, notification: Notification, channelNames: readonly string[]): Promise<void> {
    if (!recipient.trim()) throw new TypeError('Notification recipient is required');
    const missing = channelNames.filter((name) => !this.channels.has(name));
    if (missing.length) throw new Error(`Unknown notification channel(s): ${missing.join(', ')}`);
    const results = await Promise.allSettled(channelNames.map((name) => this.channels.get(name)!.send(recipient, notification)));
    const errors = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map((result) => result.reason);
    if (errors.length) throw new AggregateError(errors, 'One or more notification channels failed');
  }
}
