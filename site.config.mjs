// The one place the site's public address lives. astro.config.mjs, the
// robots.txt route, the home page's WebSite data and the manifest build
// (which reads the deployed layout to keep the Field stable) all follow it.
export const SITE_URL = 'https://ydnil-poh.pages.dev';

// IndexNow (Bing, Naver, Yandex, …; not Google). The key is public by
// design: it is served as /<key>.txt so engines can check that a ping
// really comes from this site. scripts/indexnow.mjs uses it after deploys.
export const INDEXNOW_KEY = '2fac0512ab2002f6e4dcc1cf6c2f53a2';
