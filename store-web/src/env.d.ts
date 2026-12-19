/// <reference types="astro/client" />

interface ImportMetaEnv {
  readonly PUBLIC_STORE_API_BASE?: string;
  readonly PUBLIC_STORE_WECHAT_ID?: string;
  readonly PUBLIC_MAIN_SITE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
