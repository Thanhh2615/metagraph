import type { Logger } from '../core/transport/contracts.js';
import type { HttpTransport } from '../core/transport/http-transport.js';
import type { E2EEWireProfileOverride } from './profile.js';

/** Supported content payload variants inside a decoded binary XML node. */
export type BinaryNodeContent = readonly BinaryNode[] | Buffer | string | null;

/** Decoded or encodable binary XML protocol node. */
export interface BinaryNode {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly content?: BinaryNodeContent;
}

/** Input child content accepted by binary node encoders. */
export type EncodableNodeContent =
  | readonly (BinaryNode | Buffer)[]
  | Buffer
  | string
  | null
  | undefined;

/** Externalizable single- and double-byte string token dictionary. */
export interface TokenDictionary {
  readonly singleByte: readonly string[];
  readonly doubleByte: readonly (readonly string[])[];
}

/** Reverse lookup tables constructed from a `TokenDictionary`. */
export interface ReverseTokenLookup {
  readonly single: ReadonlyMap<string, number>;
  readonly double: ReadonlyMap<string, { readonly dict: number; readonly index: number }>;
}

/** Parsed components of a peer device JID (`user.device@server` or `user:device@server`). */
export interface ParsedPeerJid {
  readonly user: string;
  readonly device: number;
  readonly server: string;
}

/** Pure value representation of a Signal protocol peer address. */
export interface ProtocolAddressParts {
  readonly name: string;
  readonly deviceId: number;
}

/** Supported encrypted media categories. */
export type MediaTypeKey = 'image' | 'video' | 'audio' | 'document';

/** Metadata fields encoded into encrypted media protobuf messages. */
export interface MediaFields {
  readonly mimeType: string;
  readonly fileSHA256: Buffer;
  readonly fileLength: number;
  readonly mediaKey: Buffer;
  readonly fileEncSHA256: Buffer;
  readonly directPath: string;
  readonly caption?: string;
  readonly objectId?: string;
  readonly mediaKeyTimestamp?: number;
  readonly width?: number;
  readonly height?: number;
  readonly seconds?: number;
  readonly ptt?: boolean;
  readonly fileName?: string;
}

/** Quoted message metadata attached to a `MessageApplication` envelope. */
export interface ReplyToMeta {
  readonly messageId: string;
  readonly chatJid: string;
  readonly senderJid?: string;
}

/** Options encoded into the Noise ClientFinish `ClientPayload` protobuf. */
export interface ClientPayloadOptions {
  readonly username: bigint;
  readonly deviceId: number;
  readonly catTokenBase64?: string;
  readonly userAgentBytes?: Buffer;
  readonly userAgent?: string;
  readonly osName?: string;
  readonly platformId?: number;
}

/** Result of encrypting an attachment before upload. */
export interface EncryptedMediaResult {
  readonly mediaKey: Buffer;
  readonly dataToUpload: Buffer;
  readonly fileSHA256: Buffer;
  readonly fileEncSHA256: Buffer;
  readonly fileLength: number;
}

/** Result returned by encrypted media CDN upload. */
export interface UploadedMediaResult {
  readonly directPath: string;
  readonly objectId: string;
}

/** Cached media connection host and upload auth token returned by `media_conn` IQ. */
export interface MediaUploadConfig {
  readonly host: string;
  readonly auth: string;
  readonly ttl?: number;
  readonly authTtl?: number;
  readonly fetchedAtMs?: number;
}

/** Raw key pair byte buffers for Signal identity and prekeys. */
export interface KeyPairBytes {
  readonly pubKey: Buffer;
  readonly privKey: Buffer;
}

/** Serialized device key pair entry stored in JSON state snapshots. */
export interface PersistedKeyPair {
  readonly public_key: string;
  readonly private_key: string;
}

/** Serialized device state written atomically with mode `0o600` (`schema_version: 2`). */
export interface DeviceStateSnapshot {
  readonly schema_version: 2;
  readonly signal_backend: 'signal-v2';
  readonly noise_key_priv: string;
  readonly identity_key_priv: string;
  readonly signed_pre_key_priv: string;
  readonly signed_pre_key_id: number;
  readonly signed_pre_key_sig: string;
  readonly registration_id: number;
  readonly adv_secret_key: string;
  readonly device_uuid: string;
  readonly jid_user?: string;
  readonly jid_device?: number;
  readonly next_pre_key_id: number;
  readonly sessions: Readonly<Record<string, unknown>>;
  readonly peer_identities: Readonly<Record<string, string>>;
  readonly pre_keys: Readonly<Record<string, PersistedKeyPair>>;
  readonly signed_pre_keys: Readonly<Record<string, PersistedKeyPair>>;
}

/** Minimal Signal session record contract managed by `DeviceKeyStore`. */
export interface SignalSessionRecord {
  haveOpenSession(): boolean;
  serialize(): unknown;
}

/** Remote peer prekey bundle fetched over the `encrypt` IQ namespace. */
export interface RawPreKeyBundle {
  readonly registrationId: number;
  readonly deviceId: number;
  readonly identityKey: Uint8Array;
  readonly signedPreKey: {
    readonly keyId: number;
    readonly publicKey: Uint8Array;
    readonly signature: Uint8Array;
  };
  readonly preKey?: {
    readonly keyId: number;
    readonly publicKey: Uint8Array;
  };
}

/** Pipeline stage at which per-device fanout failed. */
export type DeviceFailureStage = 'discovery' | 'session' | 'encryption';

/** Classified failure for an individual target device during send fanout. */
export interface DeviceFailure {
  readonly jid: string;
  readonly stage: DeviceFailureStage;
  readonly code: string;
}

/** Delivery encryption coverage summary for recipient or sender-sync devices. */
export interface DeviceCoverage {
  readonly expectedDeviceJids: readonly string[];
  readonly encryptedDeviceJids: readonly string[];
  readonly failedDevices: readonly DeviceFailure[];
}

/** Combined fanout breakdown across recipient and companion devices. */
export interface MessageFanout {
  readonly recipient: DeviceCoverage;
  readonly senderSync: DeviceCoverage;
}

/** Device discovery snapshot parsed from a device list IQ response. */
export interface DeviceSnapshot {
  readonly devices: readonly string[];
  readonly confirmedUsers: readonly string[];
}

/** Bounded in-memory retry entry (never stores plaintext media attachment bytes). */
export interface RetryEntry {
  readonly toJid: string;
  readonly messageApp: Buffer;
  readonly frankingTag: Buffer;
  readonly identities: Map<string, string>;
  readonly attempts: Map<string, number>;
  readonly delivered: Set<string>;
  readonly createdAt: number;
  readonly timestamp: number;
}

/** Result returned by `E2EEChannel.sendText` and `E2EEChannel.sendMedia`. */
export interface E2EESendResult {
  readonly messageId: string;
  readonly timestampMs: number;
  readonly fanout: MessageFanout;
  readonly coverage: 'complete' | 'partial' | 'unknown';
  readonly submission: 'accepted' | 'unconfirmed';
  readonly directPath?: string;
}

/** Supported typing indicator states for `E2EEChannel.sendChatState`. */
export type ChatState = 'composing' | 'paused';

/** Connection inputs supplied to `E2EEChannel.connect`. */
export interface E2EEConnectOptions {
  readonly userId: string;
  readonly catToken?: string;
  readonly resolveCatToken?: () => Promise<string>;
  readonly cookie?: string;
  readonly userAgent?: string;
  readonly deviceStorePath?: string;
  readonly deviceId?: number;
  readonly signal?: AbortSignal;
}

/** Optional parameters for `E2EEChannel.sendMedia`. */
export interface E2EESendMediaOptions {
  readonly mimeType?: string;
  readonly caption?: string;
  readonly ptt?: boolean;
  readonly replyToMessageId?: string;
  readonly signal?: AbortSignal;
}

/** Shared transport/runtime knobs for `E2EEChannelOptions`. */
export interface E2EEChannelBaseOptions {
  readonly profile?: E2EEWireProfileOverride;
  readonly tokenDict?: TokenDictionary;
  readonly httpTransport?: Pick<HttpTransport, 'requestRaw'>;
  readonly logger?: Logger;
  readonly handshakeTimeoutMs?: number;
  readonly iqTimeoutMs?: number;
  readonly ackTimeoutMs?: number;
  readonly keepaliveIntervalMs?: number;
  readonly now?: () => number;
  readonly verifyServerCertificate?: (certificate: Buffer, serverStaticKey: Buffer) => void;
}
