// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import remarkYoutube from './src/plugins/remark-youtube.js';
import { SITE_URL } from './site.config.mjs';

export default defineConfig({
  site: SITE_URL,

  integrations: [
    // /posts/ pages are legacy redirects to /records/; listing them doubles
    // every crawler's pass over the archive for no benefit. /mobile/ is a
    // noindex reading view, so it stays out too.
    sitemap({ filter: (page) => !page.includes('/posts/') && !page.includes('/mobile/') })
  ],

  markdown: {
    remarkPlugins: [remarkYoutube]
  }
});
