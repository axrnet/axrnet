export interface MailAddress { readonly email: string; readonly name?: string; }
export interface MailAttachment { readonly filename: string; readonly content: Uint8Array; readonly contentType?: string; }
export interface MailMessage {
  readonly to: MailAddress | readonly MailAddress[];
  readonly from: MailAddress;
  readonly subject: string;
  readonly text?: string;
  readonly html?: string;
  readonly replyTo?: MailAddress;
  readonly cc?: readonly MailAddress[];
  readonly bcc?: readonly MailAddress[];
  readonly attachments?: readonly MailAttachment[];
}
export interface MailTransport { send(message: MailMessage): Promise<{ readonly messageId?: string }>; }
export class Mailer {
  public constructor(private readonly transport: MailTransport, private readonly defaults?: { readonly from: MailAddress }) {}
  public async send(message: Omit<MailMessage, 'from'> & { readonly from?: MailAddress }): Promise<{ readonly messageId?: string }> {
    const complete: MailMessage = { ...message, from: message.from ?? this.defaults?.from ?? missingFrom() };
    if (!complete.subject.trim() || /[\r\n]/.test(complete.subject)) throw new TypeError('Mail subject is required and must not contain line breaks');
    if (!complete.text && !complete.html) throw new TypeError('Mail must contain text or HTML content');
    const recipients = Array.isArray(complete.to) ? complete.to : [complete.to];
    const optionalRecipients = [...(complete.cc ?? []), ...(complete.bcc ?? []), ...(complete.replyTo ? [complete.replyTo] : [])];
    if (!recipients.length || recipients.some((address) => !isEmail(address.email)) || optionalRecipients.some((address) => !isEmail(address.email))) throw new TypeError('A valid mail recipient is required');
    if (!isEmail(complete.from.email)) throw new TypeError('A valid sender address is required');
    if (complete.attachments?.some((attachment) => !attachment.filename.trim() || /[\r\n\\/]/.test(attachment.filename))) throw new TypeError('Attachment filenames must be non-empty and must not contain path separators or line breaks');
    return this.transport.send(complete);
  }
}
export class MemoryMailTransport implements MailTransport {
  public readonly sent: MailMessage[] = [];
  public async send(message: MailMessage): Promise<{ messageId: string }> {
    this.sent.push(message);
    return { messageId: `memory-${this.sent.length}` };
  }
}
function isEmail(value: string): boolean { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value); }
function missingFrom(): MailAddress { throw new TypeError('Mail sender address is required'); }

export interface NodemailerLikeTransporter {
  sendMail(message: Record<string, unknown>): Promise<{ readonly messageId?: string }>;
}

/** Adapter for a configured Nodemailer transporter; configure SMTP/TLS in Nodemailer itself. */
export class NodemailerTransport implements MailTransport {
  public constructor(private readonly transporter: NodemailerLikeTransporter) {}
  public async send(message: MailMessage): Promise<{ readonly messageId?: string }> {
    const formatAddress = (address: MailAddress): string => address.name
      ? `${quoteDisplayName(address.name)} <${address.email}>`
      : address.email;
    const recipients = (value: MailAddress | readonly MailAddress[]): string | string[] => Array.isArray(value)
      ? value.map((address) => formatAddress(address))
      : formatAddress(value as MailAddress);
    const result = await this.transporter.sendMail({
      from: formatAddress(message.from),
      to: recipients(message.to),
      ...(message.cc?.length ? { cc: recipients(message.cc) } : {}),
      ...(message.bcc?.length ? { bcc: recipients(message.bcc) } : {}),
      ...(message.replyTo ? { replyTo: formatAddress(message.replyTo) } : {}),
      subject: message.subject,
      ...(message.text !== undefined ? { text: message.text } : {}),
      ...(message.html !== undefined ? { html: message.html } : {}),
      ...(message.attachments?.length ? { attachments: message.attachments.map((attachment) => ({ filename: attachment.filename, content: attachment.content, contentType: attachment.contentType })) } : {}),
    });
    return result.messageId ? { messageId: result.messageId } : {};
  }
}

function quoteDisplayName(value: string): string {
  const safe = value.replace(/[\r\n\u0000-\u001f\u007f]/g, '').trim();
  return `"${safe.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}
