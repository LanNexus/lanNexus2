import tailwindcss from '@tailwindcss/vite';

export default defineNuxtConfig({
  compatibilityDate: '2026-11-29',
  css: ['~/assets/css/main.css'],
  vite: {
    plugins: [tailwindcss()],
  },
  devServer: {
    host: 'localhost',
    port: 8080,
  },
  runtimeConfig: {
    identityPath: '',
    catalogToken: '',
    catalogPath: './data/cloud-catalog.json',
    catalogVisibility: 'private',
  },
  app: {
    head: {
      htmlAttrs: { lang: 'en' },
    },
  },
});
