/** Default HTML extraction regexes for page-level session and CSRF token scraping. */
export const DEFAULT_HTML_TOKEN_PATTERNS = {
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
} as const;

/** Default token extraction regexes for Business Manager and Ads endpoints. */
export const DEFAULT_TOKEN_PATTERNS = {
  businessAccessToken: /"apiAccessToken":"([^"]{1,1024})"/,
  adsToken: /TOK_ADS[A-Za-z0-9_-]{20,}/g,
} as const;
