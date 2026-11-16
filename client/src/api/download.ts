import { api } from './axios';

/** Hand attachments to the browser, never buffer multi-gigabyte archives in JS. */
export function downloadAttachment(path: string): void {
  const url = new URL(api.getUri({ url: path }), window.location.origin);
  if (url.origin !== window.location.origin) {
    throw new Error('Archive downloads must use the same origin.');
  }

  // Same-origin navigation sends the session cookie. The server's attachment
  // header supplies the filename; completion and transfer errors belong to the
  // browser download manager, not to the initiating page's loading state.
  const link = document.createElement('a');
  link.href = url.href;
  link.download = '';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
  }
}
