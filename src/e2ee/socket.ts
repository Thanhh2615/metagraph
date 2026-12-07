import { EventEmitter } from 'node:events';
import { MetaGraphError } from '../core/protocol/errors.js';
import { type Logger, NOOP_LOGGER } from '../core/transport/contracts.js';
import { isRecord } from '../core/utils/guard.js';
import { KEEPALIVE_FRAME, NoiseFrameReader, encodeNoiseFrame, performNoiseClientHandshake, type NoiseCipher } from './noise-session.js';
import { DEFAULT_E2EE_PROFILE } from './profile.js';

const WS_OPEN_STATE = 1;
const DEFAULT_KEEPALIVE_MS = 15_000;

/** Minimal WebSocket contract supporting both optional `ws` and offline test fakes. */
export interface WebSocketLike {
  readonly readyState: number;
  binaryType?: string;
  send(data: Buffer): void;
  close(code?: number, reason?: string): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeAllListeners?(): unknown;
}

/** Factory signature creating a WebSocket connection for `E2EESocket`. */
export type WebSocketFactory = (
  url: string,
  options: { readonly headers: Readonly<Record<string, string>>; readonly perMessageDeflate?: boolean },
) => WebSocketLike | Promise<WebSocketLike>;

/** Construction options for `E2EESocket`. */
export interface E2EESocketOptions {
  readonly url?: string;
  readonly origin?: string;
  readonly noisePattern?: string | Buffer;
  readonly noisePrologue?: string | Buffer;
  readonly keepaliveIntervalMs?: number;
  readonly maxFrameLength?: number;
  readonly webSocketFactory?: WebSocketFactory;
  readonly logger?: Logger;
  readonly verifyServerCertificate?: (certificate: Buffer, serverStaticKey: Buffer) => void;
}

/** Per-connection handshake inputs for `E2EESocket.connect`. */
export interface E2EESocketConnectOptions {
  readonly noisePrivateKey: Buffer;
  readonly clientPayload: Buffer;
  readonly cookie?: string;
  readonly userAgent?: string;
  readonly signal?: AbortSignal;
}

function isWebSocketLike(value: unknown): value is WebSocketLike {
  return (
    isRecord(value) &&
    typeof value['readyState'] === 'number' &&
    typeof value['send'] === 'function' &&
    typeof value['close'] === 'function' &&
    typeof value['on'] === 'function'
  );
}

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
  return typeof value === 'object' && value !== null && 'then' in value && typeof value.then === 'function';
}

function toRawBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (Array.isArray(data) && data.every((item) => Buffer.isBuffer(item))) return Buffer.concat(data);
  throw new MetaGraphError({ category: 'parse', message: 'Unsupported WebSocket binary frame payload' });
}

/** Lazily loads the optional `'ws'` peer dependency at runtime (avoids static `TS2307`). */
export async function loadDefaultWebSocketFactory(moduleName = 'ws'): Promise<WebSocketFactory> {
  const specifier: string = moduleName;
  let loaded: unknown;
  try {
    loaded = await import(specifier);
  } catch (error: unknown) {
    throw new MetaGraphError({
      category: 'validation',
      message: `Optional peer dependency '${specifier}' is not installed. Install '${specifier}' or inject a custom webSocketFactory.`,
      cause: error,
    });
  }
  const ctor =
    isRecord(loaded) && typeof loaded['default'] === 'function'
      ? loaded['default']
      : isRecord(loaded) && typeof loaded['WebSocket'] === 'function'
        ? loaded['WebSocket']
        : undefined;
  if (ctor === undefined) {
    throw new MetaGraphError({ category: 'validation', message: `Loaded module '${specifier}' does not export a WebSocket constructor` });
  }
  return (url, options) => {
    const instance: unknown = Reflect.construct(ctor, [url, options]);
    if (!isWebSocketLike(instance)) {
      throw new MetaGraphError({ category: 'validation', message: `Invalid WebSocket instance from '${specifier}'` });
    }
    return instance;
  };
}

/** Noise-encrypted WebSocket transport with 3-byte BE framing and unref'd 15s keepalive timer. */
export class E2EESocket extends EventEmitter {
  private readonly url: string;
  private readonly origin: string;
  private readonly noisePattern: string | Buffer;
  private readonly noisePrologue: string | Buffer;
  private readonly keepaliveIntervalMs: number;
  private readonly maxHandshakeBytes: number;
  private readonly frameReader: NoiseFrameReader;
  private readonly logger: Logger;
  private readonly verifyServerCertificate?: (cert: Buffer, staticKey: Buffer) => void;
  private factory?: WebSocketFactory;
  private ws: WebSocketLike | null = null;
  private sendCipher: NoiseCipher | null = null;
  private recvCipher: NoiseCipher | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private handshakeQueue: Buffer[] = [];
  private handshakeBytes = 0;
  private waitingRead: { readonly length: number; readonly resolve: (data: Buffer) => void; readonly reject: (err: Error) => void } | null = null;
  private connected = false;

  constructor(options?: E2EESocketOptions) {
    super();
    this.url = options?.url ?? DEFAULT_E2EE_PROFILE.socketUrl;
    this.origin = options?.origin ?? DEFAULT_E2EE_PROFILE.origin;
    this.noisePattern = options?.noisePattern ?? DEFAULT_E2EE_PROFILE.noisePattern;
    this.noisePrologue = options?.noisePrologue ?? DEFAULT_E2EE_PROFILE.noisePrologue;
    this.keepaliveIntervalMs = options?.keepaliveIntervalMs ?? DEFAULT_KEEPALIVE_MS;
    this.maxHandshakeBytes = (options?.maxFrameLength ?? 16_777_215) + 64;
    this.frameReader = new NoiseFrameReader(
      options?.maxFrameLength !== undefined ? { maxFrameLength: options.maxFrameLength } : undefined,
    );
    this.logger = options?.logger ?? NOOP_LOGGER;
    if (options?.webSocketFactory !== undefined) this.factory = options.webSocketFactory;
    if (options?.verifyServerCertificate !== undefined) this.verifyServerCertificate = options.verifyServerCertificate;
  }

  get isConnected(): boolean { return this.connected && this.ws?.readyState === WS_OPEN_STATE; }

  async connect(options: E2EESocketConnectOptions): Promise<void> {
    if (options.signal?.aborted) throw new MetaGraphError({ category: 'aborted', message: 'E2EE socket connect aborted' });
    const factory = this.factory ?? (await loadDefaultWebSocketFactory());
    if (options.signal?.aborted) throw new MetaGraphError({ category: 'aborted', message: 'E2EE socket connect aborted' });
    this.factory = factory;
    const endpoint = new URL(this.url);
    if (!endpoint.searchParams.has('cid')) endpoint.searchParams.set('cid', `client-${Date.now()}`);
    const headers: Record<string, string> = {
      Origin: this.origin,
      'User-Agent': options.userAgent ?? DEFAULT_E2EE_PROFILE.userAgent,
      ...(options.cookie !== undefined && options.cookie.length > 0 ? { Cookie: options.cookie } : {}),
    };
    const created = factory(endpoint.toString(), { headers, perMessageDeflate: true });
    const ws = isPromiseLike(created) ? await created : created;
    if (options.signal?.aborted) { ws.close(); throw new MetaGraphError({ category: 'aborted', message: 'E2EE socket connect aborted' }); }
    ws.binaryType = 'arraybuffer';
    this.resetBuffers();
    this.ws = ws;
    await this.runHandshakeLifecycle(ws, options);
  }

  async sendFrame(plaintext: Buffer): Promise<void> {
    if (!this.isConnected || this.ws === null || this.sendCipher === null) {
      throw new MetaGraphError({ category: 'network', message: 'E2EE socket is not connected' });
    }
    this.ws.send(encodeNoiseFrame(this.sendCipher.encrypt(plaintext)));
  }

  close(): void {
    const active = this.ws;
    this.connected = false;
    this.sendCipher = null;
    this.recvCipher = null;
    this.ws = null;
    this.stopKeepalive();
    this.rejectWaitingRead(new MetaGraphError({ category: 'network', message: 'E2EE socket closed' }));
    this.resetBuffers();
    if (active !== null) {
      active.removeAllListeners?.();
      active.close();
    }
  }

  private runHandshakeLifecycle(ws: WebSocketLike, options: E2EESocketConnectOptions): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (err?: unknown): void => {
        if (settled) return;
        settled = true;
        options.signal?.removeEventListener('abort', onAbort);
        if (err !== undefined) reject(err); else resolve();
      };
      const onAbort = (): void => {
        settle(new MetaGraphError({ category: 'aborted', message: 'E2EE socket connect aborted' }));
        this.close();
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
      ws.on('message', (raw: unknown) => this.handleIncoming(ws, raw));
      ws.on('close', () => {
        if (this.ws !== ws) return;
        this.handleDisconnect();
        settle(new MetaGraphError({ category: 'network', message: 'WebSocket closed during handshake' }));
      });
      ws.on('error', (err: unknown) => {
        if (this.ws !== ws) return;
        const normalized = err instanceof Error ? err : new Error(String(err));
        settle(normalized);
        if (this.listenerCount('error') > 0) this.emit('error', normalized);
      });
      ws.on('open', () => {
        void this.completeHandshake(ws, options).then(() => settle(), (err: unknown) => { this.close(); settle(err); });
      });
    });
  }

  private async completeHandshake(ws: WebSocketLike, options: E2EESocketConnectOptions): Promise<void> {
    const session = await performNoiseClientHandshake(
      {
        send: (data) => { if (this.ws === ws && ws.readyState === WS_OPEN_STATE) ws.send(data); },
        readExact: (length) => this.readHandshakeExact(ws, length),
      },
      {
        clientStaticPrivateKey: options.noisePrivateKey,
        clientPayload: options.clientPayload,
        pattern: this.noisePattern,
        prologue: this.noisePrologue,
        ...(this.verifyServerCertificate !== undefined ? { verifyServerCertificate: this.verifyServerCertificate } : {}),
      },
    );
    if (this.ws !== ws) throw new MetaGraphError({ category: 'network', message: 'E2EE socket closed before handshake finished' });
    this.sendCipher = session.sendCipher;
    this.recvCipher = session.recvCipher;
    this.connected = true;
    this.startKeepalive(ws);
    this.emit('connected');
    if (this.handshakeBytes > 0) this.processEncryptedChunk(this.drainHandshake(this.handshakeBytes));
  }

  private handleIncoming(ws: WebSocketLike, raw: unknown): void {
    if (this.ws !== ws) return;
    let chunk: Buffer;
    try { chunk = toRawBuffer(raw); } catch (error: unknown) { this.emitFailure(error); return; }
    if (this.recvCipher !== null) { this.processEncryptedChunk(chunk); return; }
    if (this.handshakeBytes + chunk.length > this.maxHandshakeBytes) {
      this.emitFailure(new MetaGraphError({ category: 'parse', message: 'Noise handshake buffer exceeded limit' }));
      this.close();
      return;
    }
    this.handshakeQueue.push(chunk);
    this.handshakeBytes += chunk.length;
    if (this.waitingRead !== null && this.handshakeBytes >= this.waitingRead.length) {
      const waiter = this.waitingRead;
      this.waitingRead = null;
      waiter.resolve(this.drainHandshake(waiter.length));
    }
  }

  private processEncryptedChunk(chunk: Buffer): void {
    if (this.recvCipher === null) return;
    try {
      for (const frame of this.frameReader.push(chunk)) this.decryptAndEmit(frame);
    } catch (error: unknown) {
      this.emitFailure(error);
    }
  }

  private decryptAndEmit(frame: Buffer): void {
    if (!this.connected || this.recvCipher === null) return;
    const plaintext = this.recvCipher.decrypt(frame);
    if (plaintext.length > 0) this.emit('frame', plaintext);
  }

  private emitFailure(error: unknown): void {
    const normalized = error instanceof Error ? error : new Error(String(error));
    this.logger.warn('[metagraph:e2ee] Socket frame error', { message: normalized.message });
    if (this.listenerCount('error') > 0) this.emit('error', normalized);
  }

  private readHandshakeExact(ws: WebSocketLike, length: number): Promise<Buffer> {
    if (length <= 0) return Promise.resolve(Buffer.alloc(0));
    if (this.handshakeBytes >= length) return Promise.resolve(this.drainHandshake(length));
    if (this.ws !== ws || ws.readyState !== WS_OPEN_STATE) {
      return Promise.reject(new MetaGraphError({ category: 'network', message: 'WebSocket not open' }));
    }
    return new Promise<Buffer>((resolve, reject) => { this.waitingRead = { length, resolve, reject }; });
  }

  private drainHandshake(length: number): Buffer {
    const out = Buffer.alloc(length);
    let offset = 0;
    while (offset < length && this.handshakeQueue.length > 0) {
      const head = this.handshakeQueue[0];
      if (head === undefined) break;
      const take = Math.min(head.length, length - offset);
      head.copy(out, offset, 0, take);
      offset += take;
      if (take === head.length) this.handshakeQueue.shift();
      else this.handshakeQueue[0] = head.subarray(take);
    }
    this.handshakeBytes -= length;
    return out;
  }

  private startKeepalive(ws: WebSocketLike): void {
    this.stopKeepalive();
    if (this.keepaliveIntervalMs <= 0) return;
    const timer = setInterval(() => this.sendKeepaliveTick(ws), this.keepaliveIntervalMs);
    timer.unref?.();
    this.keepaliveTimer = timer;
  }

  private sendKeepaliveTick(ws: WebSocketLike): void {
    if (!this.connected || this.ws !== ws || ws.readyState !== WS_OPEN_STATE) return;
    try { ws.send(KEEPALIVE_FRAME); } catch (error: unknown) {
      this.logger.warn('[metagraph:e2ee] Keepalive send failed', { message: error instanceof Error ? error.message : String(error) });
    }
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer !== null) { clearInterval(this.keepaliveTimer); this.keepaliveTimer = null; }
  }

  private handleDisconnect(): void {
    this.connected = false;
    this.sendCipher = null;
    this.recvCipher = null;
    this.stopKeepalive();
    this.rejectWaitingRead(new MetaGraphError({ category: 'network', message: 'WebSocket closed' }));
    this.resetBuffers();
    this.emit('disconnected');
  }

  private rejectWaitingRead(error: Error): void {
    if (this.waitingRead === null) return;
    const waiter = this.waitingRead;
    this.waitingRead = null;
    waiter.reject(error);
  }

  private resetBuffers(): void {
    this.handshakeQueue = [];
    this.handshakeBytes = 0;
    this.frameReader.clear();
  }
}
