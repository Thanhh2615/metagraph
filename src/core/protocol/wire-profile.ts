/** Isolated wire-level endpoints, headers, form/cookie keys, and runtime symbols. */
export interface WireProfile {
  readonly origins: {
    readonly web: string;
    readonly business: string;
    readonly graph: string;
    readonly upload: string;
    readonly videoUpload: string;
    readonly edgeVideoUpload: string;
    readonly mobileGraph: string;
    readonly adsGraph: string;
    readonly realtimeSocket: string;
  };
  readonly paths: {
    readonly graphql: string;
    readonly bulkRoute: string;
    readonly legacyUserInfo: string;
    readonly photoUpload: string;
    readonly commentUpload: string;
    readonly switchProfile: string;
    readonly bootloader: string;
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
  readonly graphApiVersion?: string;
}

/** Default wire profile containing neutral placeholder endpoints, headers, and parameter keys. */
export const DEFAULT_WIRE_PROFILE: WireProfile = {
  origins: {
    web: 'https://web.example.invalid',
    business: 'https://business.example.invalid',
    graph: 'https://graph.example.invalid',
    upload: 'https://upload.example.invalid',
    videoUpload: 'https://media-upload.example.invalid',
    edgeVideoUpload: 'https://edge-upload.example.invalid',
    mobileGraph: 'https://mobile-graph.example.invalid',
    adsGraph: 'https://ads-graph.example.invalid',
    realtimeSocket: 'wss://realtime.example.invalid/ws/chat',
  },
  paths: {
    graphql: '/api/graphql/',
    bulkRoute: '/ajax/bulk-route-definitions/',
    legacyUserInfo: '/chat/user_info/',
    photoUpload: '/ajax/react_composer/attachments/photo/upload/',
    commentUpload: '/ajax/ufi/upload/',
    switchProfile: '/profile_switcher/switch_profile/',
    bootloader: '/ajax/bootloader-endpoint/',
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
    docId: 'doc_id',
    clientDocId: 'client_doc_id',
    friendlyName: 'req_friendly_name',
    callerClass: 'req_caller_class',
    variables: 'variables',
    csrfToken: 'csrf_token',
    csrfTokenAlt: 'csrf_token_alt',
    lsdToken: 'lsd',
    jazoest: 'jazoest',
    actorId: 'av',
    userId: '__user',
    asyncFlag: '__a',
    reqCounter: '__req',
    hasteSession: '__hs',
    rev: '__rev',
    spinR: '__spin_r',
    spinB: '__spin_b',
    spinT: '__spin_t',
    dyn: '__dyn',
    csr: '__csr',
    hsi: '__hsi',
    clientReq: '__client_req',
    crn: '__crn',
    ccg: '__ccg',
    serverTimestamps: 'server_timestamps',
    businessId: '__bid',
    analyticsTags: 'req_analytics_tags',
    qplFlowIds: 'qpl_active_flow_ids',
  },
  cookies: {
    userId: 'session_uid',
    activeActorId: 'actor_uid',
    sessionSecret: 'session_secret',
    deviceToken: 'device_token',
    browserToken: 'browser_token',
  },
  errorKeys: {
    traceId: 'trace_id',
  },
  callerClasses: {
    web: 'RelayModern',
    business: 'RelayModern',
    mobile: 'graphservice',
  },
  relayFlagPrefix: '__relay_internal__pv__',
  responsePrefixPattern: /^for\s*\(\s*;\s*;\s*\)\s*;/,
  runtimeModules: {
    bootloader: 'Bootloader',
    relayEnvironment: 'RelayEnvironment',
    currentUser: 'CurrentUser',
    currentUserInitial: 'CurrentUserInitialData',
    csrfToken: 'CsrfToken',
    csrfInitial: 'CsrfInitialData',
    siteData: 'SiteData',
    lsd: 'LSD',
  },
  htmlTokenPatterns: {
    csrf: [
      /"CsrfInitialData",\[\],\{"token":"([^"]{1,512})"/,
      /"CsrfInitialData":\{"token":"([^"]{1,512})"/,
      /name="csrf_token"\s{1,8}value="([^"]{1,512})"/,
      /"csrf":\{"token":"([^"]{1,512})"/,
    ],
    csrfAlt: [
      /"CsrfInitData",\[\],\{"token":"[^"]{1,512}","async_get_token":"([^"]{1,512})"/,
      /"async_get_token":"([^"]{1,512})"/,
      /name="csrf_token_alt"\s{1,8}value="([^"]{1,512})"/,
    ],
    lsd: [
      /"LSD",\[\],\{"token":"([^"]{1,256})"/,
      /"LSD":\{"token":"([^"]{1,256})"/,
      /name="lsd"\s{1,8}value="([^"]{1,256})"/,
    ],
    rev: [
      /"server_revision"\s{0,4}:\s{0,4}"?(\d{1,32})/,
      /"__rev"\s{0,4}:\s{0,4}"?(\d{1,32})/,
      /"client_revision"\s{0,4}:\s{0,4}"?(\d{1,32})/,
    ],
    spinR: [
      /"__spin_r"\s{0,4}:\s{0,4}"?(\d{1,32})/,
      /"__spin_r"\s{0,4}=\s{0,4}"?(\d{1,32})/,
    ],
    spinB: [
      /"__spin_b"\s{0,4}:\s{0,4}"([^"]{1,64})"/,
      /"spin_branch"\s{0,4}:\s{0,4}"([^"]{1,64})"/,
    ],
    spinT: [
      /"__spin_t"\s{0,4}:\s{0,4}"?(\d{1,32})/,
      /"serverTime"\s{0,4}:\s{0,4}"?(\d{10,16})/,
    ],
    hasteSession: [
      /"haste_session"\s{0,4}:\s{0,4}"([^"]{1,128})"/,
      /"__hs"\s{0,4}:\s{0,4}"([^"]{1,128})"/,
    ],
    hsi: [
      /"hsi"\s{0,4}:\s{0,4}"(\d{1,32})"/,
      /"__hsi"\s{0,4}:\s{0,4}"(\d{1,32})"/,
    ],
  },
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
    htmlTokenPatterns: {
      ...DEFAULT_WIRE_PROFILE.htmlTokenPatterns,
      ...override?.htmlTokenPatterns,
    },
    graphApiVersion: override?.graphApiVersion ?? DEFAULT_WIRE_PROFILE.graphApiVersion,
  };
}
