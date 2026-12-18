/**
 * Download a blob as a file.
 *
 * One shared helper so every document download in the app behaves the same way:
 * a temporary anchor, a real filename, an immediate remove and a short delay
 * before the object URL is revoked — revoking too early makes the browser cancel
 * the download it was just handed.
 */
export function downloadBlob(blob, filename) {
  if (!blob) return;
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename || 'download';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
