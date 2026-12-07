import type { MobileOperationLookup } from './types.js';

/** Default fallback descriptors mirroring `registry/mobile/operations.json`. */
const FALLBACK_MOBILE_OPERATIONS: Readonly<
  Record<string, { readonly friendlyName: string; readonly docId?: string; readonly clientDocId?: string; readonly callerClass?: string }>
> = {
  'mobile.loginScreen': { friendlyName: 'MobileLoginScreenQuery', clientDocId: '2000000000001001', callerClass: 'graphservice' },
  'mobile.verifyTwoFactor': { friendlyName: 'MobileVerifyTwoFactorQuery', clientDocId: '2000000000001002', callerClass: 'graphservice' },
  'mobile.createPost': { friendlyName: 'MobileCreatePostMutation', clientDocId: '2000000000001003', callerClass: 'graphservice' },
  'mobile.sendFriendRequest': { friendlyName: 'MobileSendFriendRequestMutation', docId: '2000000000001004', callerClass: 'graphservice' },
  'mobile.getCurrentUser': { friendlyName: 'MobileGetCurrentUserQuery', clientDocId: '2000000000001005', callerClass: 'graphservice' },
  'mobile.getSessionCookies': { friendlyName: 'MobileGetSessionCookiesQuery', clientDocId: '2000000000001006', callerClass: 'graphservice' },
  'mobile.switchProfile': { friendlyName: 'MobileSwitchProfileQuery', clientDocId: '2000000000001007', callerClass: 'graphservice' },
  'mobile.getRankerSprouts': { friendlyName: 'MobileGetRankerSproutsQuery', clientDocId: '2000000000001008', callerClass: 'graphservice' },
};

/** Resolves mobile operation metadata from an optional `OperationRegistry`, falling back to neutral defaults. */
export function resolveMobileOperation(
  operationKey: string,
  registry?: MobileOperationLookup,
): { readonly friendlyName: string; readonly docId?: string; readonly clientDocId?: string; readonly callerClass?: string } {
  if (registry !== undefined) {
    const resolved = registry.resolve(operationKey);
    return {
      friendlyName: resolved.friendlyName,
      ...(resolved.docId !== undefined ? { docId: resolved.docId } : {}),
      ...(resolved.clientDocId !== undefined ? { clientDocId: resolved.clientDocId } : {}),
      ...(resolved.callerClass !== undefined ? { callerClass: resolved.callerClass } : {}),
    };
  }
  const fallback = FALLBACK_MOBILE_OPERATIONS[operationKey];
  if (fallback !== undefined) return fallback;
  return { friendlyName: operationKey };
}

/** Neutral wire-level configuration profile for the `metagraph/mobile` transport and domain modules. */
export interface MobileWireProfile {
  readonly origins: {
    readonly graph: string;
    readonly altGraph: string;
    readonly videoUpload: string;
    readonly resumableUpload: string;
  };
  readonly paths: {
    readonly graphql: string;
    readonly passwordKeyFetch: string;
    readonly restLogin: string;
    readonly photoUpload: string;
    readonly videoUploadVersionPrefix: string;
  };
  readonly appId: string;
  readonly appSecret: string;
  readonly clientName: string;
  readonly packageName: string;
  readonly passwordPrefix: string;
  readonly apiVersion: string;
  readonly appBuildVersion: string;
  readonly osVersion: string;
  readonly stylesId: string;
  readonly screenVersion: string;
  readonly platformName: string;
  readonly authCallerClass: string;
  readonly graphCallerClass: string;
  readonly screenRootKey: string;
  readonly screenActionKey: string;
  readonly screenPayloadKey: string;
  readonly screenVersionField: string;
  readonly screenVersioningField: string;
  readonly loginScreenAppId: string;
  readonly twoFactorScreenAppId: string;
  readonly videoPathPrefix: string;
  readonly videoChunkField: string;
  readonly videoWaterfallTag: string;
  readonly defaultLocale: string;
  readonly defaultCountryCode: string;
  readonly defaultCarrier: string;
  readonly defaultUserAgent: string;
  readonly headers: {
    readonly friendlyName: string;
    readonly connectionType: string;
    readonly httpEngine: string;
    readonly clientIp: string;
    readonly serverCluster: string;
    readonly isRetry: string;
    readonly graphqlClientLibrary: string;
    readonly graphqlRequestPurpose: string;
    readonly privacyContext: string;
    readonly deviceGroup: string;
    readonly simHni: string;
    readonly netHni: string;
    readonly connectionQuality: string;
    readonly qplActiveFlows: string;
    readonly requestAnalyticsTags: string;
    readonly loggingIds: string;
    readonly routingMetadata: string;
    readonly region: string;
    readonly videoUploadMethod: string;
    readonly videoWaterfallId: string;
    readonly proberUploadId: string;
    readonly proberUploadTrigger: string;
  };
  readonly formKeys: {
    readonly friendlyName: string;
    readonly callerClass: string;
    readonly analyticsTags: string;
    readonly clientContext: string;
    readonly docId: string;
    readonly clientDocId: string;
    readonly metaInfo: string;
  };
  readonly uaTokens: {
    readonly appName: string;
    readonly appVersion: string;
    readonly buildVersion: string;
    readonly displayMetrics: string;
    readonly locale: string;
    readonly rev: string;
    readonly carrier: string;
    readonly manufacturer: string;
    readonly brand: string;
    readonly packageName: string;
    readonly device: string;
    readonly systemVersion: string;
    readonly extraOp: string;
    readonly cpuAbi: string;
  };
}

/** Partial section-level overrides accepted by `mergeMobileProfile`. */
export interface MobileWireProfileOverride {
  readonly origins?: Partial<MobileWireProfile['origins']>;
  readonly paths?: Partial<MobileWireProfile['paths']>;
  readonly appId?: string;
  readonly appSecret?: string;
  readonly clientName?: string;
  readonly packageName?: string;
  readonly passwordPrefix?: string;
  readonly apiVersion?: string;
  readonly appBuildVersion?: string;
  readonly osVersion?: string;
  readonly stylesId?: string;
  readonly screenVersion?: string;
  readonly platformName?: string;
  readonly authCallerClass?: string;
  readonly graphCallerClass?: string;
  readonly screenRootKey?: string;
  readonly screenActionKey?: string;
  readonly screenPayloadKey?: string;
  readonly screenVersionField?: string;
  readonly screenVersioningField?: string;
  readonly loginScreenAppId?: string;
  readonly twoFactorScreenAppId?: string;
  readonly videoPathPrefix?: string;
  readonly videoChunkField?: string;
  readonly videoWaterfallTag?: string;
  readonly defaultLocale?: string;
  readonly defaultCountryCode?: string;
  readonly defaultCarrier?: string;
  readonly defaultUserAgent?: string;
  readonly headers?: Partial<MobileWireProfile['headers']>;
  readonly formKeys?: Partial<MobileWireProfile['formKeys']>;
  readonly uaTokens?: Partial<MobileWireProfile['uaTokens']>;
}

/** Default mobile wire profile populated strictly with neutral placeholder values. */
export const DEFAULT_MOBILE_PROFILE: MobileWireProfile = {
  origins: {
    graph: 'https://mobile-graph.example.invalid',
    altGraph: 'https://mobile-alt-graph.example.invalid',
    videoUpload: 'https://mobile-video.example.invalid',
    resumableUpload: 'https://mobile-upload.example.invalid',
  },
  paths: {
    graphql: '/graphql',
    passwordKeyFetch: '/pwd_key_fetch',
    restLogin: '/auth/login',
    photoUpload: '/me/photos',
    videoUploadVersionPrefix: '/v2.3',
  },
  appId: '000000000000',
  appSecret: '',
  clientName: 'APP_CLIENT',
  packageName: 'com.example.app',
  passwordPrefix: '#PWD_APP',
  apiVersion: '100.0.0.1.0',
  appBuildVersion: '100000001',
  osVersion: '13',
  stylesId: '00000000000000000000000000000000',
  screenVersion: '0000000000000000000000000000000000000000000000000000000000000000',
  platformName: 'MOBILE_APP',
  authCallerClass: 'MobileAuthHandler',
  graphCallerClass: 'graphservice',
  screenRootKey: 'screen_action',
  screenActionKey: 'screen_bundle_action',
  screenPayloadKey: 'screen_payload',
  screenVersionField: 'screen_version',
  screenVersioningField: 'screen_versioning_id',
  loginScreenAppId: 'com.example.screen.login.send',
  twoFactorScreenAppId: 'com.example.screen.two_factor.verify',
  videoPathPrefix: '/media_video/',
  videoChunkField: 'uploader_video_file_chunk',
  videoWaterfallTag: 'Mixed_0',
  defaultLocale: 'en_US',
  defaultCountryCode: 'US',
  defaultCarrier: 'ExampleCarrier',
  defaultUserAgent:
    '[APPN/APP_CLIENT;APPV/100.0.0.1.0;APPBV/100000001;APPDM/{density=3,width=1080,height=1920};APPLC/en_US;APPRV/0;APPCR/ExampleCarrier;APPMF/PixelLabs;APPBD/PixelLabs;APPPN/com.example.app;APPDV/PL-701;APPSV/13;APPOP/1;APPCA/x86_64:arm64-v8a;]',
  headers: {
    friendlyName: 'X-Client-Friendly-Name',
    connectionType: 'X-Client-Connection-Type',
    httpEngine: 'X-Client-Http-Engine',
    clientIp: 'X-Client-Ip',
    serverCluster: 'X-Client-Server-Cluster',
    isRetry: 'X-Client-Is-Retry',
    graphqlClientLibrary: 'X-Graphql-Client-Library',
    graphqlRequestPurpose: 'X-Graphql-Request-Purpose',
    privacyContext: 'X-Client-Privacy-Context',
    deviceGroup: 'X-Client-Device-Group',
    simHni: 'X-Client-Sim-Hni',
    netHni: 'X-Client-Net-Hni',
    connectionQuality: 'X-Client-Connection-Quality',
    qplActiveFlows: 'X-Client-Qpl-Active-Flows-Json',
    requestAnalyticsTags: 'X-Client-Request-Analytics-Tags',
    loggingIds: 'X-Client-Ta-Logging-Ids',
    routingMetadata: 'X-Client-Rmd',
    region: 'X-Client-Region',
    videoUploadMethod: 'X-Client-Video-Upload-Method',
    videoWaterfallId: 'X-Client-Video-Waterfall-Id',
    proberUploadId: 'X-Client-Sonar-Prober-Upload-Id',
    proberUploadTrigger: 'X-Client-Sonar-Prober-Upload-Trigger',
  },
  formKeys: {
    friendlyName: 'api_req_friendly_name',
    callerClass: 'api_caller_class',
    analyticsTags: 'api_analytics_tags',
    clientContext: 'api_client_context',
    docId: 'doc_id',
    clientDocId: 'client_doc_id',
    metaInfo: 'client_meta_info',
  },
  uaTokens: {
    appName: 'APPN',
    appVersion: 'APPV',
    buildVersion: 'APPBV',
    displayMetrics: 'APPDM',
    locale: 'APPLC',
    rev: 'APPRV',
    carrier: 'APPCR',
    manufacturer: 'APPMF',
    brand: 'APPBD',
    packageName: 'APPPN',
    device: 'APPDV',
    systemVersion: 'APPSV',
    extraOp: 'APPOP',
    cpuAbi: 'APPCA',
  },
};

/** Returns a fresh `MobileWireProfile` merging partial overrides over `DEFAULT_MOBILE_PROFILE`. */
export function mergeMobileProfile(override?: MobileWireProfileOverride): MobileWireProfile {
  if (override === undefined) {
    return {
      ...DEFAULT_MOBILE_PROFILE,
      origins: { ...DEFAULT_MOBILE_PROFILE.origins },
      paths: { ...DEFAULT_MOBILE_PROFILE.paths },
      headers: { ...DEFAULT_MOBILE_PROFILE.headers },
      formKeys: { ...DEFAULT_MOBILE_PROFILE.formKeys },
      uaTokens: { ...DEFAULT_MOBILE_PROFILE.uaTokens },
    };
  }
  return {
    ...DEFAULT_MOBILE_PROFILE,
    ...override,
    origins: { ...DEFAULT_MOBILE_PROFILE.origins, ...override.origins },
    paths: { ...DEFAULT_MOBILE_PROFILE.paths, ...override.paths },
    headers: { ...DEFAULT_MOBILE_PROFILE.headers, ...override.headers },
    formKeys: { ...DEFAULT_MOBILE_PROFILE.formKeys, ...override.formKeys },
    uaTokens: { ...DEFAULT_MOBILE_PROFILE.uaTokens, ...override.uaTokens },
  };
}
