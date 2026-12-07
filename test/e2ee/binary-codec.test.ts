import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BINARY_TAG,
  DEFAULT_E2EE_PROFILE,
  DEFAULT_TOKEN_DICTIONARY,
  buildReverseTokenLookup,
  buildUnifiedSessionId,
  encodeIq,
  encodeKeepAlive,
  encodeNode,
  encodePackedString,
  encodePreKeyUpload,
  encodePresenceAvailable,
  encodePrimingNode,
  encodeSetPassive,
  findChildNode,
  jidToProtocolAddress,
  loadTokenDictionary,
  marshalNode,
  mergeE2EEProfile,
  normalizeThreadToJid,
  parseDeviceListNode,
  parsePeerJid,
  samePeerDevice,
  samePeerUser,
  toBarePeerJid,
  uniqueJids,
  unmarshalNode,
  type BinaryNode,
  type TokenDictionary,
} from '../../src/e2ee/index.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'metagraph-e2ee-codec-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('e2ee profile', () => {
  it('exposes neutral defaults and merges nested overrides without mutating base', () => {
    expect(DEFAULT_E2EE_PROFILE.socketUrl).toBe('wss://realtime.example.invalid/ws/chat');
    expect(DEFAULT_E2EE_PROFILE.serverDomain).toBe('chat.invalid');
    expect(DEFAULT_E2EE_PROFILE.noisePrologue).toBe('EX\x06\x03');

    const merged = mergeE2EEProfile({
      serverDomain: 'custom.example',
      mediaHkdfInfo: { image: 'Custom Image Keys' },
      registration: { appId: '999000111' },
    });

    expect(merged.serverDomain).toBe('custom.example');
    expect(merged.mediaHkdfInfo.image).toBe('Custom Image Keys');
    expect(merged.mediaHkdfInfo.video).toBe(DEFAULT_E2EE_PROFILE.mediaHkdfInfo.video);
    expect(merged.registration.appId).toBe('999000111');
    expect(merged.registration.userIdField).toBe(DEFAULT_E2EE_PROFILE.registration.userIdField);
    expect(DEFAULT_E2EE_PROFILE.serverDomain).toBe('chat.invalid');
  });
});

describe('e2ee jid helpers', () => {
  it('parses dot, colon, and agent device JIDs parameterized by serverDomain', () => {
    expect(parsePeerJid('10042.3@chat.invalid')).toEqual({
      user: '10042',
      device: 3,
      server: 'chat.invalid',
    });
    expect(parsePeerJid('10042.0:7@chat.invalid')).toEqual({
      user: '10042',
      device: 7,
      server: 'chat.invalid',
    });
    expect(parsePeerJid('10042:12@peer.example')).toEqual({
      user: '10042',
      device: 12,
      server: 'peer.example',
    });

    expect(toBarePeerJid('10042.5@chat.invalid')).toBe('10042.0@chat.invalid');
    expect(toBarePeerJid('10042.5@other.invalid')).toBe('10042.5@other.invalid');
    expect(normalizeThreadToJid('10042', 'peer.example')).toBe('10042.0@peer.example');
    expect(normalizeThreadToJid('10042.4', 'peer.example')).toBe('10042.0@peer.example');

    expect(samePeerUser('10042.1@chat.invalid', '10042:2@chat.invalid')).toBe(true);
    expect(samePeerUser('10042.1@chat.invalid', '10042.1@other.invalid')).toBe(false);
    expect(samePeerDevice('10042.2@chat.invalid', '10042:2@chat.invalid')).toBe(true);
    expect(samePeerDevice('10042.2@chat.invalid', '10042.3@chat.invalid')).toBe(false);

    expect(
      uniqueJids(['10042.2@chat.invalid', '10042:2@chat.invalid', '10042.3@chat.invalid', '']),
    ).toEqual(['10042.2@chat.invalid', '10042.3@chat.invalid']);

    expect(jidToProtocolAddress('10042.7@chat.invalid')).toEqual({ name: '10042', deviceId: 7 });
    expect(jidToProtocolAddress('555.1:9@svc.chat.invalid')).toEqual({
      name: '555_1',
      deviceId: 9,
    });
  });
});

describe('e2ee token dictionary', () => {
  it('defines expected wire tags and loads validated external JSON dictionary', () => {
    expect(BINARY_TAG).toEqual({
      LIST_EMPTY: 0,
      DICTIONARY_0: 236,
      DICTIONARY_1: 237,
      DICTIONARY_2: 238,
      DICTIONARY_3: 239,
      PEER_JID: 246,
      AD_JID: 247,
      LIST_8: 248,
      LIST_16: 249,
      JID_PAIR: 250,
      HEX_8: 251,
      BINARY_8: 252,
      BINARY_20: 253,
      BINARY_32: 254,
      NIBBLE_8: 255,
    });

    const dir = createTempDir();
    const validPath = join(dir, 'tokens.json');
    const custom: TokenDictionary = {
      singleByte: ['', 'iq', 'to', 'constructor'],
      doubleByte: [['custom_zero'], ['custom_one'], ['custom_two'], ['custom_three']],
    };
    writeFileSync(validPath, JSON.stringify(custom), 'utf8');

    const loaded = loadTokenDictionary(validPath);
    expect(loaded).toEqual(custom);
    const reverse = buildReverseTokenLookup(loaded);
    expect(reverse.single.get('iq')).toBe(1);
    expect(reverse.single.get('constructor')).toBe(3);
    expect(reverse.double.get('custom_two')).toEqual({ dict: 2, index: 0 });

    const invalidPath = join(dir, 'bad.json');
    writeFileSync(invalidPath, JSON.stringify({ singleByte: [123], doubleByte: [] }), 'utf8');
    expect(() => loadTokenDictionary(invalidPath)).toThrow(/dictionary/i);
  });
});

describe('e2ee binary codec and stanza encoders', () => {
  it('round-trips single/double-byte dicts, PEER_JID, AD_JID, JID_PAIR, and zlib flag', () => {
    const dict: TokenDictionary = {
      singleByte: [...DEFAULT_TOKEN_DICTIONARY.singleByte],
      doubleByte: [['dbl_tag'], ['dbl_attr_val'], [], ['dbl_fourth']],
    };
    const node: BinaryNode = {
      tag: 'dbl_tag',
      attrs: {
        to: '10042.7@chat.invalid',
        from: '20099.1:4@svc.chat.invalid',
        recipient: 'alt.domain.invalid',
        participant: 'userx@alt.domain.invalid',
        mode: 'dbl_attr_val',
        extra: 'dbl_fourth',
      },
      content: [
        { tag: 'enc', attrs: { v: '2', type: 'msg' }, content: Buffer.from([1, 2, 3, 4, 5]) },
        { tag: 'text', attrs: {}, content: 'hello-world' },
      ],
    };

    const wire = marshalNode(node, { dict });
    expect(wire[0]).toBe(0);
    expect(wire.includes(BINARY_TAG.PEER_JID)).toBe(true);
    expect(wire.includes(BINARY_TAG.AD_JID)).toBe(true);
    expect(wire.includes(BINARY_TAG.JID_PAIR)).toBe(true);
    expect(wire.includes(BINARY_TAG.DICTIONARY_0)).toBe(true);
    expect(wire.includes(BINARY_TAG.DICTIONARY_1)).toBe(true);
    expect(wire.includes(BINARY_TAG.DICTIONARY_3)).toBe(true);

    const decoded = unmarshalNode(wire, { dict });
    expect(decoded.tag).toBe('dbl_tag');
    expect(decoded.attrs).toEqual(node.attrs);
    const enc = findChildNode(decoded, 'enc');
    expect(Buffer.isBuffer(enc?.content) && enc.content.equals(Buffer.from([1, 2, 3, 4, 5]))).toBe(
      true,
    );

    const compressed = Buffer.concat([Buffer.from([2]), deflateSync(wire.subarray(1))]);
    expect(unmarshalNode(compressed, { dict }).attrs).toEqual(node.attrs);
  });

  it('decodes LIST_16, BINARY_20, BINARY_32, NIBBLE_8, and HEX_8 wire formats', () => {
    const manyChildren: BinaryNode[] = Array.from({ length: 260 }, (_, idx) => ({
      tag: 'device',
      attrs: { id: String(idx) },
    }));
    const list16Wire = marshalNode({ tag: 'devices', attrs: {}, content: manyChildren });
    expect(list16Wire.includes(BINARY_TAG.LIST_16)).toBe(true);
    const list16Decoded = unmarshalNode(list16Wire);
    expect(Array.isArray(list16Decoded.content) ? list16Decoded.content.length : 0).toBe(260);

    const mediumBuf = Buffer.alloc(300, 0x41);
    const bin20Wire = marshalNode({ tag: 'value', attrs: {}, content: mediumBuf });
    expect(bin20Wire.includes(BINARY_TAG.BINARY_20)).toBe(true);
    const bin20Decoded = unmarshalNode(bin20Wire);
    expect(Buffer.isBuffer(bin20Decoded.content) && bin20Decoded.content.equals(mediumBuf)).toBe(
      true,
    );

    const largeBuf = Buffer.alloc(1_048_580, 0x2b);
    const bin32Wire = marshalNode({ tag: 'value', attrs: {}, content: largeBuf });
    expect(bin32Wire.includes(BINARY_TAG.BINARY_32)).toBe(true);
    const bin32Decoded = unmarshalNode(bin32Wire);
    expect(Buffer.isBuffer(bin32Decoded.content) && bin32Decoded.content.length).toBe(1_048_580);

    const nibbleOdd = encodePackedString('123-45.67', 'nibble');
    const hexOdd = encodePackedString('DEADBEE', 'hex');
    const hexEven = encodePackedString('0123CAFE', 'hex');
    const rawPacked = Buffer.concat([
      Buffer.from([0, BINARY_TAG.LIST_8, 7]),
      Buffer.from([BINARY_TAG.BINARY_8, 4, ...Buffer.from('item')]),
      Buffer.from([BINARY_TAG.BINARY_8, 1, ...Buffer.from('n')]),
      nibbleOdd,
      Buffer.from([BINARY_TAG.BINARY_8, 2, ...Buffer.from('ho')]),
      hexOdd,
      Buffer.from([BINARY_TAG.BINARY_8, 2, ...Buffer.from('he')]),
      hexEven,
    ]);
    const packedDecoded = unmarshalNode(rawPacked);
    expect(packedDecoded.attrs).toEqual({
      n: '123-45.67',
      ho: 'DEADBEE',
      he: '0123CAFE',
    });
  });

  it('rejects empty input, truncated frames, and forbidden prototype attribute keys', () => {
    expect(() => unmarshalNode(Buffer.alloc(0))).toThrow();
    expect(() => unmarshalNode(Buffer.from([0, BINARY_TAG.LIST_8, 5]))).toThrow();
    const evilKey = Buffer.from('__proto__');
    const evilVal = Buffer.from('polluted');
    const evilWire = Buffer.concat([
      Buffer.from([0, BINARY_TAG.LIST_8, 3]),
      Buffer.from([BINARY_TAG.BINARY_8, 2, ...Buffer.from('iq')]),
      Buffer.from([BINARY_TAG.BINARY_8, evilKey.length, ...evilKey]),
      Buffer.from([BINARY_TAG.BINARY_8, evilVal.length, ...evilVal]),
    ]);
    expect(() => unmarshalNode(evilWire)).toThrow(/forbidden/i);

    const nestedJidPairs = Buffer.concat([
      Buffer.from([0, BINARY_TAG.LIST_8, 3, BINARY_TAG.BINARY_8, 2, ...Buffer.from('iq'), BINARY_TAG.BINARY_8, 2, ...Buffer.from('to')]),
      Buffer.alloc(200, BINARY_TAG.JID_PAIR),
    ]);
    expect(() => unmarshalNode(nestedJidPairs, { maxDepth: 16 })).toThrow(/depth/i);

    const snapshot = parseDeviceListNode(
      {
        tag: 'iq',
        attrs: { type: 'result' },
        content: [
          {
            tag: 'users',
            attrs: {},
            content: [
              { tag: 'user', attrs: { jid: 'bad:0:9@foreign.invalid' }, content: [{ tag: 'devices', attrs: {}, content: [] }] },
              {
                tag: 'user',
                attrs: { jid: '10042.0@chat.invalid' },
                content: [{ tag: 'devices', attrs: {}, content: [{ tag: 'device', attrs: { id: '2' } }] }],
              },
            ],
          },
        ],
      },
      ['10042.0@chat.invalid'],
    );
    expect(snapshot.devices).toEqual(['10042.2@chat.invalid']);
    expect(snapshot.confirmedUsers).toEqual(['10042.0@chat.invalid']);
  });

  it('encodes session priming, presence, keepalive, passive, iq, and prekey upload stanzas', () => {
    const sid = buildUnifiedSessionId(0);
    expect(sid).toBe(String(3 * 24 * 60 * 60 * 1000));

    expect(unmarshalNode(encodePresenceAvailable('false'))).toMatchObject({
      tag: 'presence',
      attrs: { type: 'available', passive: 'false' },
    });

    const priming = unmarshalNode(encodePrimingNode('999'));
    expect(priming.tag).toBe('ib');
    expect(findChildNode(priming, 'unified_session')?.attrs['id']).toBe('999');

    expect(unmarshalNode(encodeKeepAlive('ping-1'))).toMatchObject({
      tag: 'iq',
      attrs: { id: 'ping-1', to: 'svc.chat.invalid', type: 'get', xmlns: 'w:p' },
    });

    const passive = unmarshalNode(encodeSetPassive('p-1', true));
    expect(findChildNode(passive, 'passive')?.tag).toBe('passive');

    const iq = unmarshalNode(encodeIq({ id: 'iq-1', type: 'get', xmlns: 'encrypt' }));
    expect(iq.attrs['id']).toBe('iq-1');

    const agentPeer = unmarshalNode(marshalNode(encodeNode('user', { jid: '10042.0:7@chat.invalid' })));
    expect(agentPeer.attrs['jid']).toBe('10042.7@chat.invalid');

    const upload = unmarshalNode(
      encodePreKeyUpload(
        4242,
        Buffer.alloc(32, 1),
        { id: 0x010203, pubKey: Buffer.alloc(32, 2), signature: Buffer.alloc(64, 3) },
        [{ id: 7, pubKey: Buffer.alloc(32, 4) }],
        { iqId: 'pk-fixed' },
      ),
    );
    expect(upload.attrs).toEqual({
      id: 'pk-fixed',
      to: 'svc.chat.invalid',
      type: 'set',
      xmlns: 'encrypt',
    });
    const skey = findChildNode(upload, 'skey');
    const skeyId = findChildNode(skey, 'id')?.content;
    expect(Buffer.isBuffer(skeyId) && skeyId.equals(Buffer.from([1, 2, 3]))).toBe(true);
  });
});
