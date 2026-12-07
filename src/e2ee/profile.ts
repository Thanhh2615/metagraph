/** Per-media HKDF context info strings used when expanding a 32-byte media key. */
export interface E2EEMediaHkdfInfo {
  readonly image: string;
  readonly video: string;
  readonly audio: string;
  readonly document: string;
}

/** Isolated registration endpoint form-key and application identifier mappings. */
export interface E2EERegistrationProfile {
  readonly appId: string;
  readonly userIdField: string;
  readonly catTokenField: string;
  readonly deviceIdField: string;
  readonly appIdField: string;
  readonly responseDeviceIdField: string;
}

/** Isolated wire-level E2EE endpoints, domains, Noise framing, and HKDF labels. */
export interface E2EEWireProfile {
  readonly socketUrl: string;
  readonly origin: string;
  readonly registerOrigin: string;
  readonly registerReferer: string;
  readonly icdcPath: string;
  readonly registerPath: string;
  readonly mediaUploadPathPrefix: string;
  readonly defaultMediaHost: string;
  readonly serverDomain: string;
  readonly serviceDomain: string;
  readonly deviceListXmlns: string;
  readonly noisePattern: string;
  readonly noisePrologue: string;
  readonly userAgent: string;
  readonly mediaHkdfInfo: E2EEMediaHkdfInfo;
  readonly registration: E2EERegistrationProfile;
}

/** Partial override input accepted by `mergeE2EEProfile`. */
export interface E2EEWireProfileOverride {
  readonly socketUrl?: string;
  readonly origin?: string;
  readonly registerOrigin?: string;
  readonly registerReferer?: string;
  readonly icdcPath?: string;
  readonly registerPath?: string;
  readonly mediaUploadPathPrefix?: string;
  readonly defaultMediaHost?: string;
  readonly serverDomain?: string;
  readonly serviceDomain?: string;
  readonly deviceListXmlns?: string;
  readonly noisePattern?: string;
  readonly noisePrologue?: string;
  readonly userAgent?: string;
  readonly mediaHkdfInfo?: Partial<E2EEMediaHkdfInfo>;
  readonly registration?: Partial<E2EERegistrationProfile>;
}

/** Neutral RFC 2606/6761 placeholder E2EE wire profile safe for public distribution. */
export const DEFAULT_E2EE_PROFILE: E2EEWireProfile = {
  socketUrl: 'wss://realtime.example.invalid/ws/chat',
  origin: 'https://web.example.invalid',
  registerOrigin: 'https://reg-e2ee.example.invalid',
  registerReferer: 'https://web.example.invalid/messages/',
  icdcPath: '/v2/icdc_fetch',
  registerPath: '/v2/register',
  mediaUploadPathPrefix: '/chat-media/mms',
  defaultMediaHost: 'upload.example.invalid',
  serverDomain: 'chat.invalid',
  serviceDomain: 'svc.chat.invalid',
  deviceListXmlns: 'peer:devices',
  noisePattern: 'Noise_XX_25519_AESGCM_SHA256\0\0\0\0',
  noisePrologue: 'EX\x06\x03',
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  mediaHkdfInfo: {
    image: 'Example Image Keys',
    video: 'Example Video Keys',
    audio: 'Example Audio Keys',
    document: 'Example Document Keys',
  },
  registration: {
    appId: '000000000000000',
    userIdField: 'user_id',
    catTokenField: 'auth_token',
    deviceIdField: 'device_id',
    appIdField: 'app_id',
    responseDeviceIdField: 'assigned_device_id',
  },
};

/** Returns a fresh `E2EEWireProfile` merging partial overrides over `base` (defaults to `DEFAULT_E2EE_PROFILE`). */
export function mergeE2EEProfile(
  override?: E2EEWireProfileOverride,
  base: E2EEWireProfile = DEFAULT_E2EE_PROFILE,
): E2EEWireProfile {
  const hkdf = override?.mediaHkdfInfo;
  const reg = override?.registration;
  return {
    socketUrl: override?.socketUrl ?? base.socketUrl,
    origin: override?.origin ?? base.origin,
    registerOrigin: override?.registerOrigin ?? base.registerOrigin,
    registerReferer: override?.registerReferer ?? base.registerReferer,
    icdcPath: override?.icdcPath ?? base.icdcPath,
    registerPath: override?.registerPath ?? base.registerPath,
    mediaUploadPathPrefix: override?.mediaUploadPathPrefix ?? base.mediaUploadPathPrefix,
    defaultMediaHost: override?.defaultMediaHost ?? base.defaultMediaHost,
    serverDomain: override?.serverDomain ?? base.serverDomain,
    serviceDomain: override?.serviceDomain ?? base.serviceDomain,
    deviceListXmlns: override?.deviceListXmlns ?? base.deviceListXmlns,
    noisePattern: override?.noisePattern ?? base.noisePattern,
    noisePrologue: override?.noisePrologue ?? base.noisePrologue,
    userAgent: override?.userAgent ?? base.userAgent,
    mediaHkdfInfo: {
      image: hkdf?.image ?? base.mediaHkdfInfo.image,
      video: hkdf?.video ?? base.mediaHkdfInfo.video,
      audio: hkdf?.audio ?? base.mediaHkdfInfo.audio,
      document: hkdf?.document ?? base.mediaHkdfInfo.document,
    },
    registration: {
      appId: reg?.appId ?? base.registration.appId,
      userIdField: reg?.userIdField ?? base.registration.userIdField,
      catTokenField: reg?.catTokenField ?? base.registration.catTokenField,
      deviceIdField: reg?.deviceIdField ?? base.registration.deviceIdField,
      appIdField: reg?.appIdField ?? base.registration.appIdField,
      responseDeviceIdField: reg?.responseDeviceIdField ?? base.registration.responseDeviceIdField,
    },
  };
}
