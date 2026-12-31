import type { RealtimeAdapter } from './dist/index.js';
import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import type { IncomingMessage } from 'node:http';

export interface WebSocketClient {
  readonly id: string;
  readonly principal: unknown;
  readonly channels: readonly string[];
  send(value: unknown): boolean;
  close(code?: number, reason?: string): void;
}
export interface WebSocketGatewayOptions {
  readonly path?: string;
  readonly maxPayloadBytes?: number;
  readonly maxClients?: number;
  readonly maxSubscriptionsPerClient?: number;
  readonly maxBufferedBytes?: number;
  /** Maximum queued plus currently executing messages per connected client. Defaults to 64. */
  readonly maxPendingMessagesPerClient?: number;
  /** Maximum combined payload bytes queued or executing per client. Defaults to maxPayloadBytes (1 MiB unless overridden). */
  readonly maxPendingMessageBytesPerClient?: number;
  readonly allowNoOrigin?: boolean;
  readonly allowedOrigins?: readonly string[];
  readonly allowOrigin?: (origin: string | undefined, request: IncomingMessage) => boolean;
  readonly authenticate?: (request: IncomingMessage) => unknown | false | null | Promise<unknown | false | null>;
  readonly authorizeSubscribe?: (principal: unknown, channel: string, request: Readonly<{ method?: string; url?: string; headers: IncomingMessage['headers'] }>) => boolean | Promise<boolean>;
  readonly onMessage?: (client: WebSocketClient, message: unknown) => void | Promise<void>;
  readonly onConnect?: (client: WebSocketClient) => void | Promise<void>;
  readonly onDisconnect?: (client: WebSocketClient) => void | Promise<void>;
  readonly realtime?: RealtimeAdapter;
  readonly pingIntervalMs?: number;
  readonly closeTimeoutMs?: number;
  readonly protocol?: string;
}
export declare class WebSocketGateway {
  constructor(server: Server, options?: WebSocketGatewayOptions);
  readonly clientCount: number;
  readonly channelCount: number;
  publish(channel: string, event: string, payload: unknown): Promise<void>;
  broadcast(channel: string, event: string, payload: unknown): void;
  close(code?: number, reason?: string): Promise<void>;
}
