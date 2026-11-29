import { describe, expect, test } from 'bun:test';
import { renderDesktopSignInPage } from '@/modules/auth/desktop.view';

const brandLogo = await Bun.file(new URL('../../../../client/src/assets/logo.svg', import.meta.url)).text();

describe('desktop sign-in pages', () => {
  test('renders an escaped, responsive approval page without scripts or forms', () => {
    const html = renderDesktopSignInPage({
      status: 'pending',
      serverName: '<Server & "friends">',
      displayName: '<script>alert(1)</script>',
      authorizationUrl: 'https://discord.com/oauth2/authorize?state=test&client_id=123',
    });
    expect(html).toContain('&lt;Server &amp; &quot;friends&quot;&gt;');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('href="https://discord.com/oauth2/authorize?state=test&amp;client_id=123"');
    expect(html).toContain('name="viewport"');
    expect(html).toContain('prefers-color-scheme:dark');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<form');
  });

  test('renders consistent completion and failure pages without authorization links', () => {
    for (const page of [
      { status: 'approved' },
      { status: 'denied', reason: 'discord_denied' },
    ] as const) {
      const html = renderDesktopSignInPage({ ...page, serverName: 'LAN Server' });
      expect(html).toContain(brandLogo);
      expect(html).toContain('role="img" aria-label="LAN Nexus"');
      expect(html).not.toContain('<span>LAN NEXUS</span>');
      expect(html).toContain('LAN Server');
      expect(html).toContain(page.status === 'approved' ? 'Desktop sign-in approved' : 'Sign-in unsuccessful');
      expect(html).not.toContain('Continue with Discord');
    }
  });

  test('replaces the server-name label with the uploaded logo in every sign-in state', () => {
    for (const page of [
      { status: 'pending', displayName: 'Player', authorizationUrl: 'https://discord.com/' },
      { status: 'approved' },
      { status: 'denied', reason: 'oauth_error' },
    ] as const) {
      const html = renderDesktopSignInPage({
        ...page,
        serverName: 'LAN Server',
        logoUrl: 'data:image/png;base64,dGVzdA==',
      });
      expect(html).toContain('<img class="server-logo" src="data:image/png;base64,dGVzdA==" alt="LAN Server">');
      expect(html).not.toContain('<span class="server">');
    }
  });
});
