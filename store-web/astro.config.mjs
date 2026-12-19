import { defineConfig } from 'astro/config';

const site = process.env.STORE_SITE_URL || 'https://shop.quceku.app';
const base = process.env.STORE_ASTRO_BASE || '/';

export default defineConfig({
  site,
  base,
  trailingSlash: 'ignore',
  output: 'static',
  build: {
    format: 'directory',
  },
});
