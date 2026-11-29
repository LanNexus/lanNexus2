import { afterEach, expect, test } from 'bun:test';
import { api } from '../src/api/axios';
import { updateBranding, uploadBrandingLogo } from '../src/api/admin';

const originalAdapter = api.defaults.adapter;

afterEach(() => {
  api.defaults.adapter = originalAdapter;
});

test('saves the branding text independently of the logo', async () => {
  const settings = { signInName: 'Friday LAN', slogan: 'Play together', description: 'A monthly LAN party.' };
  api.defaults.adapter = async (config) => {
    expect(config.method).toBe('patch');
    expect(config.url).toBe('/admin/branding');
    expect(JSON.parse(config.data)).toEqual(settings);
    return {
      data: { logoUrl: null, ...settings },
      status: 200, statusText: 'OK', headers: {}, config,
    };
  };
  expect(await updateBranding(settings)).toEqual({ logoUrl: null, ...settings });
});

test('uploads SVG branding as a multipart file instead of JSON', async () => {
  const logo = new File([
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><rect width="100" height="40"/></svg>',
  ], 'logo.svg', { type: 'image/svg+xml' });

  api.defaults.adapter = async (config) => {
    expect(config.method).toBe('post');
    expect(config.url).toBe('/admin/branding/logo');
    expect(config.headers.get('Content-Type')).toBe('multipart/form-data');
    expect(config.data).toBeInstanceOf(FormData);
    const uploaded = config.data.get('logo');
    expect(uploaded).toBeInstanceOf(File);
    expect(uploaded.name).toBe('logo.svg');
    expect(await uploaded.text()).toBe(await logo.text());
    return {
      data: { logoUrl: 'data:image/png;base64,test' },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    };
  };

  expect(await uploadBrandingLogo(logo)).toEqual({ logoUrl: 'data:image/png;base64,test' });
});
