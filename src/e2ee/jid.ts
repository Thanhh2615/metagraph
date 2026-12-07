import { DEFAULT_E2EE_PROFILE } from './profile.js';
import type { ParsedPeerJid, ProtocolAddressParts } from './types.js';

function parseDeviceNumber(raw: string): number {
  if (raw.length === 0) {
    return 0;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}

/** Parses `user:device@server`, `user.device@server`, or `user.agent:device@server` into parts. */
export function parsePeerJid(jid: string): ParsedPeerJid {
  const atIndex = jid.indexOf('@');
  const userPart = atIndex === -1 ? jid : jid.slice(0, atIndex);
  const server = atIndex === -1 ? '' : jid.slice(atIndex + 1);
  const colonIndex = userPart.indexOf(':');
  const dotIndex = userPart.indexOf('.');
  const userEnd =
    dotIndex !== -1 ? dotIndex : colonIndex !== -1 ? colonIndex : userPart.length;
  const user = userPart.slice(0, userEnd) || userPart;
  const rawDevice =
    colonIndex !== -1
      ? userPart.slice(colonIndex + 1)
      : dotIndex !== -1
        ? userPart.slice(dotIndex + 1)
        : '0';
  return { user, device: parseDeviceNumber(rawDevice), server };
}

/** Normalizes a peer JID to its primary bare form (`user.0@serverDomain`) when matching `serverDomain`. */
export function toBarePeerJid(
  jid: string,
  serverDomain: string = DEFAULT_E2EE_PROFILE.serverDomain,
): string {
  const parsed = parsePeerJid(jid);
  return parsed.server === serverDomain ? `${parsed.user}.0@${serverDomain}` : jid;
}

/** Normalizes a raw user/thread identifier or partial JID into a bare peer JID. */
export function normalizeThreadToJid(
  threadId: string,
  serverDomain: string = DEFAULT_E2EE_PROFILE.serverDomain,
): string {
  const withDomain = threadId.includes('@')
    ? threadId
    : threadId.includes('.') || threadId.includes(':')
      ? `${threadId}@${serverDomain}`
      : `${threadId}.0@${serverDomain}`;
  return toBarePeerJid(withDomain, serverDomain);
}

/** Returns true when two JIDs belong to the same user within `serverDomain`. */
export function samePeerUser(
  a: string,
  b: string,
  serverDomain: string = DEFAULT_E2EE_PROFILE.serverDomain,
): boolean {
  const pa = parsePeerJid(a);
  const pb = parsePeerJid(b);
  return pa.server === serverDomain && pb.server === serverDomain && pa.user === pb.user;
}

/** Returns true when two JIDs identify the exact same user device within `serverDomain`. */
export function samePeerDevice(
  a: string,
  b: string,
  serverDomain: string = DEFAULT_E2EE_PROFILE.serverDomain,
): boolean {
  const pa = parsePeerJid(a);
  const pb = parsePeerJid(b);
  return (
    pa.server === serverDomain &&
    pb.server === serverDomain &&
    pa.user === pb.user &&
    pa.device === pb.device
  );
}

/** Deduplicates a JID list while preserving first-seen formatting and order. */
export function uniqueJids(
  jids: readonly string[],
  serverDomain: string = DEFAULT_E2EE_PROFILE.serverDomain,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const jid of jids) {
    if (jid.length === 0) {
      continue;
    }
    const parsed = parsePeerJid(jid);
    const key =
      parsed.server === serverDomain ? `${parsed.user}:${parsed.device}@${parsed.server}` : jid;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(jid);
  }
  return result;
}

/** Converts a peer or agent-device JID into pure Signal protocol address parts. */
export function jidToProtocolAddress(
  jid: string,
  serverDomain: string = DEFAULT_E2EE_PROFILE.serverDomain,
): ProtocolAddressParts {
  const parsed = parsePeerJid(jid);
  if (parsed.server === serverDomain) {
    return { name: parsed.user, deviceId: parsed.device };
  }
  const atIndex = jid.indexOf('@');
  const userPart = atIndex === -1 ? jid : jid.slice(0, atIndex);
  const colonIndex = userPart.indexOf(':');
  const userAndAgent = colonIndex === -1 ? userPart : userPart.slice(0, colonIndex);
  const rawDevice = colonIndex === -1 ? '0' : userPart.slice(colonIndex + 1);
  const dotIndex = userAndAgent.indexOf('.');
  const user = dotIndex === -1 ? userAndAgent : userAndAgent.slice(0, dotIndex);
  const agent = dotIndex === -1 ? '' : userAndAgent.slice(dotIndex + 1);
  return {
    name: agent.length > 0 ? `${user}_${agent}` : user,
    deviceId: parseDeviceNumber(rawDevice),
  };
}

/** Formats `ProtocolAddressParts` into the canonical storage key (`name.deviceId`). */
export function formatProtocolAddress(address: ProtocolAddressParts): string {
  return `${address.name}.${address.deviceId}`;
}
