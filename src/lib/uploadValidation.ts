// Shared allow-list for files that are stored on public Vercel Blob URLs.
//
// Vercel Blob serves a file with a content-type inferred from its pathname extension. Taking that extension from the
// client-supplied filename (or accepting any MIME type) lets someone upload `.html` / `.svg` / `.js`, which the blob
// host then serves as active content - a ready-made phishing / script-hosting page on a URL the CRM hands out.
// Everything that reaches put() should go through safeUploadTarget() so both the stored extension and the served
// content-type come from this list, never from the request.

const SAFE_TYPES: Record<string, { ext: string; contentType: string }> = {
  pdf: { ext: 'pdf', contentType: 'application/pdf' },
  jpg: { ext: 'jpg', contentType: 'image/jpeg' },
  jpeg: { ext: 'jpg', contentType: 'image/jpeg' },
  png: { ext: 'png', contentType: 'image/png' },
  gif: { ext: 'gif', contentType: 'image/gif' },
  webp: { ext: 'webp', contentType: 'image/webp' },
  heic: { ext: 'heic', contentType: 'image/heic' },
  doc: { ext: 'doc', contentType: 'application/msword' },
  docx: { ext: 'docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  xls: { ext: 'xls', contentType: 'application/vnd.ms-excel' },
  xlsx: { ext: 'xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  csv: { ext: 'csv', contentType: 'text/csv' },
  txt: { ext: 'txt', contentType: 'text/plain' },
};

const EXT_BY_MIME: Record<string, string> = Object.fromEntries(
  Object.values(SAFE_TYPES).map(({ ext, contentType }) => [contentType, ext]),
);
EXT_BY_MIME['image/jpg'] = 'jpg';

export const DOCUMENT_AND_IMAGE_EXTENSIONS = Object.keys(SAFE_TYPES);
export const IMAGE_AND_PDF_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'gif', 'heic'];

/**
 * Returns the extension + content-type to store the file under, or null when the file is not an allowed type.
 * The filename's extension must be on the allow-list (and in `allowed` when given); when the browser declared a
 * MIME type that maps to a different allowed type, the file is rejected rather than trusted either way.
 */
export function safeUploadTarget(
  file: Pick<File, 'name' | 'type'>,
  allowed: string[] = DOCUMENT_AND_IMAGE_EXTENSIONS,
): { ext: string; contentType: string } | null {
  const nameExt = String(file.name || '').split('.').pop()?.toLowerCase() || '';
  const mimeExt = EXT_BY_MIME[String(file.type || '').toLowerCase()];
  const key = SAFE_TYPES[nameExt] ? nameExt : mimeExt;
  if (!key || !allowed.includes(key) || !SAFE_TYPES[key]) return null;
  const target = SAFE_TYPES[key];
  if (mimeExt && mimeExt !== target.ext) return null;
  return target;
}
