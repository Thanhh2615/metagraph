const DEFAULT_MIME_TYPE = 'application/octet-stream';

const MIME_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['avif', 'image/avif'],
  ['bmp', 'image/bmp'],
  ['svg', 'image/svg+xml'],
  ['mp4', 'video/mp4'],
  ['mov', 'video/quicktime'],
  ['webm', 'video/webm'],
  ['mkv', 'video/x-matroska'],
  ['avi', 'video/x-msvideo'],
  ['m4v', 'video/x-m4v'],
  ['mp3', 'audio/mpeg'],
  ['wav', 'audio/wav'],
  ['ogg', 'audio/ogg'],
  ['m4a', 'audio/mp4'],
  ['aac', 'audio/aac'],
  ['pdf', 'application/pdf'],
  ['json', 'application/json'],
  ['txt', 'text/plain'],
];

const EXT_TO_MIME: ReadonlyMap<string, string> = new Map(MIME_ENTRIES);

const MIME_TO_EXT: ReadonlyMap<string, string> = (() => {
  const reverse = new Map<string, string>();
  for (const [ext, mime] of MIME_ENTRIES) {
    if (!reverse.has(mime)) {
      reverse.set(mime, ext);
    }
  }
  return reverse;
})();

function extractExtension(filePathOrExt: string): string {
  const segments = filePathOrExt.trim().split(/[\\/]/);
  const base = segments.at(-1) ?? '';
  if (base.length === 0) {
    return '';
  }
  const dotIndex = base.lastIndexOf('.');
  if (dotIndex < 0) {
    return base.toLowerCase();
  }
  return base.slice(dotIndex + 1).toLowerCase();
}

/** Resolves a MIME type from a file path or extension, defaulting to application/octet-stream. */
export function getMimeType(filePathOrExt: string): string {
  const ext = extractExtension(filePathOrExt);
  if (ext.length === 0) {
    return DEFAULT_MIME_TYPE;
  }
  return EXT_TO_MIME.get(ext) ?? DEFAULT_MIME_TYPE;
}

/** Resolves the canonical file extension for a MIME type, stripping any parameters. */
export function getExtensionForMime(mimeType: string): string | undefined {
  const separatorIndex = mimeType.indexOf(';');
  const essence = (separatorIndex >= 0 ? mimeType.slice(0, separatorIndex) : mimeType)
    .trim()
    .toLowerCase();
  if (essence.length === 0) {
    return undefined;
  }
  return MIME_TO_EXT.get(essence);
}
