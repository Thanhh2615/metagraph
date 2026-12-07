import { DEFAULT_HTML_TOKEN_PATTERNS, DEFAULT_TOKEN_PATTERNS } from './default-patterns.js';

/** Isolated wire-level endpoints, headers, form/cookie keys, and runtime symbols. */
export interface WireProfile {
  readonly origins: {
    readonly web: string;
    readonly business: string;
    readonly graph: string;
    readonly altGraph: string;
    readonly upload: string;
    readonly videoUpload: string;
    readonly edgeVideoUpload: string;
    readonly graphVideo: string;
    readonly mobileGraph: string;
    readonly adsGraph: string;
    readonly realtimeSocket: string;
    readonly e2eeRegister: string;
    readonly mobileWeb: string;
  };
  readonly paths: {
    readonly graphql: string;
    readonly bulkRoute: string;
    readonly legacyUserInfo: string;
    readonly photoUpload: string;
    readonly commentUpload: string;
    readonly switchProfile: string;
    readonly bootloader: string;
    readonly videoUploadStart: string;
    readonly videoUploadReceive: string;
    readonly videoUploadTransferPrefix: string;
    readonly checkpointMediaUploadPrefix: string;
    readonly accountNameChange: string;
    readonly accountIdentify: string;
    readonly businessCreate: string;
    readonly pageSwitchFallback: string;
    readonly liveViewHeartbeat: string;
    readonly passwordReauth: string;
    readonly adsLibrary: string;
    readonly loginIdentify: string;
    readonly recoverInitiate: string;
  };
  readonly headers: {
    readonly friendlyName: string;
    readonly lsd: string;
    readonly asbdId: string;
    readonly asbdValue: string;
    readonly userAgent: string;
    readonly anonymousUserAgent: string;
    readonly secChUa: string;
    readonly secChUaMobile: string;
    readonly secChUaPlatform: string;
  };
  readonly formKeys: {
    readonly docId: string;
    readonly clientDocId: string;
    readonly friendlyName: string;
    readonly callerClass: string;
    readonly variables: string;
    readonly csrfToken: string;
    readonly csrfTokenAlt: string;
    readonly lsdToken: string;
    readonly jazoest: string;
    readonly actorId: string;
    readonly userId: string;
    readonly asyncFlag: string;
    readonly reqCounter: string;
    readonly hasteSession: string;
    readonly rev: string;
    readonly spinR: string;
    readonly spinB: string;
    readonly spinT: string;
    readonly dyn: string;
    readonly csr: string;
    readonly hsi: string;
    readonly clientReq: string;
    readonly crn: string;
    readonly ccg: string;
    readonly serverTimestamps: string;
    readonly businessId: string;
    readonly analyticsTags: string;
    readonly qplFlowIds: string;
    readonly videoChunkField: string;
    readonly photoIdField: string;
    readonly waterfallApp: string;
    readonly passwordPrefix: string;
  };
  readonly cookies: {
    readonly userId: string;
    readonly activeActorId: string;
    readonly sessionSecret: string;
    readonly deviceToken: string;
    readonly browserToken: string;
  };
  readonly errorKeys: {
    readonly traceId: string;
  };
  readonly callerClasses: {
    readonly web: string;
    readonly business: string;
    readonly mobile: string;
  };
  readonly relayFlagPrefix: string;
  readonly responsePrefixPattern: RegExp;
  readonly runtimeModules: {
    readonly bootloader: string;
    readonly relayEnvironment: string;
    readonly currentUser: string;
    readonly currentUserInitial: string;
    readonly csrfToken: string;
    readonly csrfInitial: string;
    readonly siteData: string;
    readonly lsd: string;
  };
  readonly htmlTokenPatterns: {
    readonly csrf: readonly RegExp[];
    readonly csrfAlt: readonly RegExp[];
    readonly lsd: readonly RegExp[];
    readonly rev: readonly RegExp[];
    readonly spinR: readonly RegExp[];
    readonly spinB: readonly RegExp[];
    readonly spinT: readonly RegExp[];
    readonly hasteSession: readonly RegExp[];
    readonly hsi: readonly RegExp[];
  };
  readonly tokenPatterns: {
    readonly businessAccessToken: RegExp;
    readonly adsToken: RegExp;
  };
  readonly graphApiVersion: string;
}

/** Section-level overrides accepted by `mergeWireProfile`. */
export interface WireProfileOverride {
  readonly origins?: Partial<WireProfile['origins']>;
  readonly paths?: Partial<WireProfile['paths']>;
  readonly headers?: Partial<WireProfile['headers']>;
  readonly formKeys?: Partial<WireProfile['formKeys']>;
  readonly cookies?: Partial<WireProfile['cookies']>;
  readonly errorKeys?: Partial<WireProfile['errorKeys']>;
  readonly callerClasses?: Partial<WireProfile['callerClasses']>;
  readonly relayFlagPrefix?: string;
  readonly responsePrefixPattern?: RegExp;
  readonly runtimeModules?: Partial<WireProfile['runtimeModules']>;
  readonly htmlTokenPatterns?: Partial<WireProfile['htmlTokenPatterns']>;
  readonly tokenPatterns?: Partial<WireProfile['tokenPatterns']>;
  readonly graphApiVersion?: string;
}

/** Default wire profile containing neutral placeholder endpoints, headers, and parameter keys. */
export const DEFAULT_WIRE_PROFILE: WireProfile = {
  origins: {
    web: 'https://web.example.invalid',
    business: 'https://business.example.invalid',
    graph: 'https://graph.example.invalid',
    altGraph: 'https://alt-graph.example.invalid',
    upload: 'https://upload.example.invalid',
    videoUpload: 'https://media-upload.example.invalid',
    edgeVideoUpload: 'https://edge-upload.example.invalid',
    graphVideo: 'https://graph-video.example.invalid',
    mobileGraph: 'https://mobile-graph.example.invalid',
    adsGraph: 'https://ads-graph.example.invalid',
    realtimeSocket: 'wss://realtime.example.invalid/ws/chat',
    e2eeRegister: 'https://reg-e2ee.example.invalid',
    mobileWeb: 'https://m.example.invalid',
  },
  paths: {
    graphql: '/api/graphql/',
    bulkRoute: '/ajax/bulk-route-definitions/',
    legacyUserInfo: '/chat/user_info/',
    photoUpload: '/ajax/react_composer/attachments/photo/upload/',
    commentUpload: '/ajax/ufi/upload/',
    switchProfile: '/profile_switcher/switch_profile/',
    bootloader: '/ajax/bootloader-endpoint/',
    videoUploadStart: '/ajax/video/upload/start/',
    videoUploadReceive: '/ajax/video/upload/receive/',
    videoUploadTransferPrefix: '/ajax/video/upload/transfer/',
    checkpointMediaUploadPrefix: '/ajax/checkpoint/media/upload/',
    accountNameChange: '/ajax/account/name/change/',
    accountIdentify: '/ajax/account/identify/',
    businessCreate: '/ajax/business/create/',
    pageSwitchFallback: '/ajax/profile/switch/fallback/',
    liveViewHeartbeat: '/ajax/live/heartbeat/',
    passwordReauth: '/ajax/security/reauth/',
    adsLibrary: '/ads/library/',
    loginIdentify: '/login/identify/',
    recoverInitiate: '/recover/initiate/',
  },
  headers: {
    friendlyName: 'x-graph-friendly-name',
    lsd: 'x-graph-lsd',
    asbdId: 'x-client-asbd-id',
    asbdValue: '129477',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    anonymousUserAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15',
    secChUa: '"Chromium";v="130", "Google Chrome";v="130", "Not?A_Brand";v="99"',
    secChUaMobile: '?0',
    secChUaPlatform: '"Windows"',
  },
  formKeys: {
    docId: 'doc_id', clientDocId: 'client_doc_id', friendlyName: 'req_friendly_name',
    callerClass: 'req_caller_class', variables: 'variables', csrfToken: 'csrf_token',
    csrfTokenAlt: 'csrf_token_alt', lsdToken: 'lsd', jazoest: 'jazoest', actorId: 'av',
    userId: '__user', asyncFlag: '__a', reqCounter: '__req', hasteSession: '__hs',
    rev: '__rev', spinR: '__spin_r', spinB: '__spin_b', spinT: '__spin_t', dyn: '__dyn',
    csr: '__csr', hsi: '__hsi', clientReq: '__client_req', crn: '__crn', ccg: '__ccg',
    serverTimestamps: 'server_timestamps', businessId: '__bid', analyticsTags: 'req_analytics_tags',
    qplFlowIds: 'qpl_active_flow_ids', videoChunkField: 'video_file_chunk',
    photoIdField: 'media_id', waterfallApp: 'client', passwordPrefix: '#PWD_BROWSER',
  },
  cookies: {
    userId: 'session_uid', activeActorId: 'actor_uid', sessionSecret: 'session_secret',
    deviceToken: 'device_token', browserToken: 'browser_token',
  },
  errorKeys: { traceId: 'trace_id' },
  callerClasses: { web: 'RelayModern', business: 'RelayModern', mobile: 'graphservice' },
  relayFlagPrefix: '__relay_internal__pv__',
  responsePrefixPattern: /^for\s*\(\s*;\s*;\s*\)\s*;/,
  runtimeModules: {
    bootloader: 'Bootloader', relayEnvironment: 'RelayEnvironment', currentUser: 'CurrentUser',
    currentUserInitial: 'CurrentUserInitialData', csrfToken: 'CsrfToken',
    csrfInitial: 'CsrfInitialData', siteData: 'SiteData', lsd: 'LSD',
  },
  htmlTokenPatterns: DEFAULT_HTML_TOKEN_PATTERNS,
  tokenPatterns: DEFAULT_TOKEN_PATTERNS,
  graphApiVersion: 'v24.0',
};

/** Returns a fresh `WireProfile` merging partial overrides over `DEFAULT_WIRE_PROFILE`. */
export function mergeWireProfile(override?: WireProfileOverride): WireProfile {
  return {
    origins: { ...DEFAULT_WIRE_PROFILE.origins, ...override?.origins },
    paths: { ...DEFAULT_WIRE_PROFILE.paths, ...override?.paths },
    headers: { ...DEFAULT_WIRE_PROFILE.headers, ...override?.headers },
    formKeys: { ...DEFAULT_WIRE_PROFILE.formKeys, ...override?.formKeys },
    cookies: { ...DEFAULT_WIRE_PROFILE.cookies, ...override?.cookies },
    errorKeys: { ...DEFAULT_WIRE_PROFILE.errorKeys, ...override?.errorKeys },
    callerClasses: { ...DEFAULT_WIRE_PROFILE.callerClasses, ...override?.callerClasses },
    relayFlagPrefix: override?.relayFlagPrefix ?? DEFAULT_WIRE_PROFILE.relayFlagPrefix,
    responsePrefixPattern:
      override?.responsePrefixPattern ?? DEFAULT_WIRE_PROFILE.responsePrefixPattern,
    runtimeModules: { ...DEFAULT_WIRE_PROFILE.runtimeModules, ...override?.runtimeModules },
    htmlTokenPatterns: { ...DEFAULT_WIRE_PROFILE.htmlTokenPatterns, ...override?.htmlTokenPatterns },
    tokenPatterns: { ...DEFAULT_WIRE_PROFILE.tokenPatterns, ...override?.tokenPatterns },
    graphApiVersion: override?.graphApiVersion ?? DEFAULT_WIRE_PROFILE.graphApiVersion,
  };
}
