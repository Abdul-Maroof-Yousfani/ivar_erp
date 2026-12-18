/**
 * Normalizes stored upload paths so `/uploads/...` resolves through `/api/uploads/...`.
 */
export function formatUploadUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.includes('/uploads/') && !url.includes('/api/uploads/')) {
    return url.replace('/uploads/', '/api/uploads/');
  }
  return url;
}
