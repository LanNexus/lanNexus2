import path from 'node:path';
import { APP_ROOT } from '@/config';

const packagedBrandLogo = Bun.file(path.join(APP_ROOT, 'branding', 'logo.svg'));
const brandLogoFile = await packagedBrandLogo.exists()
  ? packagedBrandLogo
  : Bun.file(new URL('../../../../client/src/assets/logo.svg', import.meta.url));
const brandLogo = await brandLogoFile.text();

type DesktopSignInPage = { logoUrl?: string | null } & (
  | { status: 'pending'; serverName: string; displayName: string; authorizationUrl: string }
  | { status: 'approved' | 'denied'; serverName: string });

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

export function renderDesktopSignInPage(page: DesktopSignInPage): string {
  const title = page.status === 'pending'
    ? 'Connect your desktop'
    : page.status === 'approved' ? 'Desktop sign-in approved' : 'Sign-in unsuccessful';
  const content = page.status === 'pending'
    ? `<p>Continue with Discord to sign in to <strong>${escapeHtml(page.serverName)}</strong> using your server account and permissions.</p>
<div class="profile"><span class="label">Desktop profile</span><strong>${escapeHtml(page.displayName)}</strong></div>
<a class="button" href="${escapeHtml(page.authorizationUrl)}">Continue with Discord</a>
<p class="notice">Only continue if you started this sign-in from your own LAN Nexus desktop. Your Discord password is never shared with LAN Nexus.</p>`
    : page.status === 'approved'
      ? '<div class="status approved">Connected</div><p>Your desktop sign-in has been approved. You can close this tab and return to LAN Nexus.</p>'
      : '<div class="status denied">Not connected</div><p>We could not complete your Discord sign-in. Return to LAN Nexus and retry sign-in.</p>';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${title} | LAN Nexus</title>
<style>
:root{color-scheme:light dark;--background:#f2f2f2;--surface:#fff;--text:#1f2937;--muted:#526071;--border:#d9dfe7;--primary:#4a00ff;--primary-text:#fff;--inset:#f2f2f2}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:var(--background);color:var(--text);font-family:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:15px;line-height:1.6}
header{background:var(--surface);border-bottom:1px solid var(--border);padding:16px 24px;display:flex;align-items:center;justify-content:space-between;gap:16px}
.brand{display:flex;align-items:center;flex-shrink:0}
.brand svg{height:32px;width:auto}
.server{color:var(--muted);font-size:13px;overflow-wrap:anywhere;text-align:right}
.server-logo{display:block;max-width:180px;max-height:48px;object-fit:contain}
main{width:100%;max-width:520px;margin:64px auto;padding:0 20px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:32px;box-shadow:0 8px 24px #0000000a}
.eyebrow{margin:0 0 8px;color:var(--muted);font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase}
h1{font-size:26px;line-height:1.25;letter-spacing:-.025em;margin:0 0 16px}
p{color:var(--muted);margin:0 0 20px}
strong{color:var(--text);overflow-wrap:anywhere}
.profile{display:flex;flex-direction:column;gap:4px;padding:16px;margin:24px 0;background:var(--inset);border:1px solid var(--border);border-radius:10px}
.label{color:var(--muted);font-size:12px}
.button{display:block;text-align:center;background:var(--primary);color:var(--primary-text);font-weight:600;text-decoration:none;padding:13px 20px;border-radius:8px;min-height:48px}
.button:hover{filter:brightness(.92)}
.button:focus-visible{outline:3px solid var(--primary);outline-offset:4px}
.notice{font-size:12px;margin:24px 0 0;padding-top:20px;border-top:1px solid var(--border)}
.status{display:inline-block;border:1px solid currentColor;border-radius:999px;padding:3px 12px;font-size:12px;font-weight:600;margin:0 0 20px}
.approved{color:#15803d}.denied{color:#b91c1c}
footer{text-align:center;font-size:12px;color:var(--muted);margin-top:24px}
@media(prefers-color-scheme:dark){:root{--background:#191e24;--surface:#1d232a;--text:#e5e7eb;--muted:#a6adbb;--border:#374151;--primary:#7480ff;--primary-text:#101432;--inset:#191e24}.approved{color:#4ade80}.denied{color:#f87171}}
@media(max-width:480px){header{padding:14px 20px}.server{max-width:45%}main{margin:32px auto}.card{padding:24px}h1{font-size:24px}}
</style>
</head>
<body>
<header><div class="brand" role="img" aria-label="LAN Nexus">${brandLogo}</div>${page.logoUrl ? `<img class="server-logo" src="${escapeHtml(page.logoUrl)}" alt="${escapeHtml(page.serverName)}">` : `<span class="server">${escapeHtml(page.serverName)}</span>`}</header>
<main><section class="card" aria-labelledby="page-title"><p class="eyebrow">Desktop sign-in</p><h1 id="page-title">${title}</h1>${content}</section>
<footer>${page.status === 'pending' ? 'To cancel, close this tab and cancel in the desktop app.' : 'You can safely close this tab.'}</footer></main>
</body>
</html>`;
}
