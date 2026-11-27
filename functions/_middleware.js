// Machine Attention Layer — edge observation point.
//
// Runs on every request served by Cloudflare Pages. Classifies the
// User-Agent into search / crawler / ai / unknown and records the
// observation in Supabase without blocking the response.
//
// Principle (see supabase/archive-schema.sql): store observations, not
// interpretations. The raw User-Agent is always stored; agent/category/
// confidence are derived labels that can be recomputed later.

// Order matters: more specific patterns must precede broader ones
// (e.g. Applebot-Extended before Applebot, Perplexity-User before PerplexityBot).
const KNOWN_AGENTS = [
  // ai — fetches made on behalf of a user's live question.
  { pattern: /ChatGPT-User/i, agent: 'ChatGPT-User', category: 'ai' },
  { pattern: /Claude-User/i, agent: 'Claude-User', category: 'ai' },
  { pattern: /Perplexity-User/i, agent: 'Perplexity-User', category: 'ai' },
  { pattern: /Meta-ExternalFetcher/i, agent: 'Meta-ExternalFetcher', category: 'ai' },
  { pattern: /DuckAssistBot/i, agent: 'DuckAssistBot', category: 'ai' },
  { pattern: /Gemini-Deep-Research/i, agent: 'Gemini-Deep-Research', category: 'ai' },
  // Google-GeminiNotebook is NotebookLM's current token; the old name was
  // documented as supported until August 2026, so both stay.
  { pattern: /Google-GeminiNotebook/i, agent: 'Google-GeminiNotebook', category: 'ai' },
  { pattern: /Google-NotebookLM/i, agent: 'Google-NotebookLM', category: 'ai' },
  { pattern: /GoogleAgent-Mariner/i, agent: 'GoogleAgent-Mariner', category: 'ai' },
  // Google-Agent: agents on Google infrastructure browsing for a user. Its
  // UA is a full Chrome string (mobile and desktop) with no bot token.
  { pattern: /Google-Agent/i, agent: 'Google-Agent', category: 'ai' },
  { pattern: /MistralAI-User/i, agent: 'MistralAI-User', category: 'ai' },
  // ExaUser fetches a page live when a person or Exa API app requests it.
  { pattern: /ExaUser/i, agent: 'ExaUser', category: 'ai' },

  // preview — link unfurlers acting on a human paste. Not machine interest in
  // the content but the mechanical echo of a human share; observed, not scored.
  // Ordering: kakaotalk-scrap and Blueno (Naver's scraper, observed in
  // machine_events as "facebookexternalhit/1.1 (compatible; Blueno/1.0)")
  // must precede facebookexternalhit, whose token their UAs also carry.
  // TelegramBot precedes Twitterbot (Telegram's UA is literally
  // "TelegramBot (like TwitterBot)").
  { pattern: /kakaotalk-scrap/i, agent: 'KakaoTalk-Scrap', category: 'preview' },
  { pattern: /Blueno/i, agent: 'Naver-Blueno', category: 'preview' },
  { pattern: /facebookexternalhit/i, agent: 'FacebookExternalHit', category: 'preview' },
  { pattern: /TelegramBot/i, agent: 'TelegramBot', category: 'preview' },
  { pattern: /Twitterbot/i, agent: 'Twitterbot', category: 'preview' },
  { pattern: /Slackbot/i, agent: 'Slackbot', category: 'preview' },
  { pattern: /Discordbot/i, agent: 'Discordbot', category: 'preview' },
  { pattern: /LinkedInBot/i, agent: 'LinkedInBot', category: 'preview' },
  { pattern: /WhatsApp/i, agent: 'WhatsApp', category: 'preview' },
  { pattern: /Bluesky/i, agent: 'Bluesky-Cardyb', category: 'preview' },
  { pattern: /SkytabBot/i, agent: 'SkytabBot', category: 'preview' },
  { pattern: /Google Web Preview/i, agent: 'Google-Web-Preview', category: 'preview' },
  { pattern: /GoogleMessages/i, agent: 'GoogleMessages', category: 'preview' },

  // search — index crawlers, classical and AI search alike.
  { pattern: /OAI-SearchBot/i, agent: 'OAI-SearchBot', category: 'search' },
  { pattern: /Claude-SearchBot/i, agent: 'Claude-SearchBot', category: 'search' },
  { pattern: /PerplexityBot/i, agent: 'PerplexityBot', category: 'search' },
  { pattern: /Googlebot/i, agent: 'Googlebot', category: 'search' },
  { pattern: /bingbot/i, agent: 'Bingbot', category: 'search' },
  { pattern: /DuckDuckBot/i, agent: 'DuckDuckBot', category: 'search' },
  { pattern: /YandexBot/i, agent: 'YandexBot', category: 'search' },
  { pattern: /Baiduspider/i, agent: 'Baiduspider', category: 'search' },
  // Korean engines: Yeti is Naver Search (registered in Search Advisor, so
  // expected imminently), Daumoa is Kakao's Daum. Neither UA carries a
  // bot/crawl token in its name, so without entries they land in unknown.
  { pattern: /Yeti/i, agent: 'Yeti', category: 'search' },
  { pattern: /Daumoa/i, agent: 'Daumoa', category: 'search' },
  // BingPreview renders page snapshots for Bing results (and Copilot rides
  // Bing's index); no bot token, so it needs an explicit entry.
  { pattern: /BingPreview/i, agent: 'BingPreview', category: 'search' },
  { pattern: /Applebot-Extended/i, agent: 'Applebot-Extended', category: 'crawler' },
  { pattern: /Applebot/i, agent: 'Applebot', category: 'search' },
  { pattern: /ExaSearchBot/i, agent: 'ExaSearchBot', category: 'search' },
  { pattern: /KeenableBot/i, agent: 'KeenableBot', category: 'search' },
  { pattern: /ShapBot/i, agent: 'ShapBot', category: 'search' },
  { pattern: /Google-InspectionTool/i, agent: 'Google-InspectionTool', category: 'search' },
  { pattern: /Google-Site-Verification/i, agent: 'Google-Site-Verification', category: 'search' },
  { pattern: /Google-Safety/i, agent: 'Google-Safety', category: 'search' },
  // Observed in machine_events as Unknown Bot through 2026-11-24.
  { pattern: /xAI-SearchBot/i, agent: 'xAI-SearchBot', category: 'search' },
  { pattern: /Aranet-SearchBot/i, agent: 'Aranet-SearchBot', category: 'search' },
  { pattern: /Bravebot/i, agent: 'Bravebot', category: 'search' },
  // Meta's indexer for Meta AI search results — not the share unfurler.
  { pattern: /meta-webindexer/i, agent: 'Meta-WebIndexer', category: 'search' },

  // crawler — corpus / training collection.
  { pattern: /GPTBot/i, agent: 'GPTBot', category: 'crawler' },
  { pattern: /ClaudeBot/i, agent: 'ClaudeBot', category: 'crawler' },
  { pattern: /CCBot/i, agent: 'CCBot', category: 'crawler' },
  { pattern: /Amazonbot/i, agent: 'Amazonbot', category: 'crawler' },
  { pattern: /Bytespider/i, agent: 'Bytespider', category: 'crawler' },
  { pattern: /Meta-ExternalAgent/i, agent: 'Meta-ExternalAgent', category: 'crawler' },
  { pattern: /Google-CloudVertexBot/i, agent: 'Google-CloudVertexBot', category: 'crawler' },
  { pattern: /cohere-training-data-crawler/i, agent: 'Cohere-Training-Data-Crawler', category: 'crawler' },
  // GoogleOther is Google's shared crawler for non-Search product teams,
  // including AI corpus collection. No "bot" token, so the generic fallback
  // never catches it — it needs an explicit entry.
  { pattern: /GoogleOther/i, agent: 'GoogleOther', category: 'crawler' },
  { pattern: /Reflectionbot/i, agent: 'Reflectionbot', category: 'crawler' },
  { pattern: /SERankingBacklinksBot/i, agent: 'SERankingBacklinksBot', category: 'crawler' },
  { pattern: /AgentTrustBot/i, agent: 'AgentTrustBot', category: 'crawler' },
  { pattern: /LivelapBot/i, agent: 'LivelapBot', category: 'crawler' },
  // Observed in machine_events as Unknown Bot through 2026-11-24: AI
  // corpus, media-monitoring, SEO and archiving crawlers.
  { pattern: /DeepSeekBot/i, agent: 'DeepSeekBot', category: 'crawler' },
  { pattern: /ElevenlabsCrawler/i, agent: 'ElevenlabsCrawler', category: 'crawler' },
  { pattern: /trendictionbot/i, agent: 'TrendictionBot', category: 'crawler' },
  { pattern: /DotBot/i, agent: 'DotBot', category: 'crawler' },
  { pattern: /\bYaK\//, agent: 'Linkfluence-YaK', category: 'crawler' },
  { pattern: /archive\.org_bot/i, agent: 'Archive.org-Bot', category: 'crawler' },

  // Google tool / product fetchers (documented 2026-11-23 in Google's
  // crawling docs, long active). They act for ads, measurement, Workspace
  // or developer tooling — not search, not AI reading — and none carries a
  // bot token. Named so they stop vanishing, but kept in unknown so they
  // are observed and never scored. AppEngine-Google is appended to any
  // custom UA, so it sits last.
  { pattern: /Google-analytics-postbacks/i, agent: 'Google-Analytics-Postbacks', category: 'unknown' },
  { pattern: /Google-Calendar-Importer/i, agent: 'Google-Calendar-Importer', category: 'unknown' },
  { pattern: /GoogleDocs/i, agent: 'GoogleDocs', category: 'unknown' },
  { pattern: /Google-Edu/i, agent: 'Google-Edu', category: 'unknown' },
  { pattern: /pageburst/i, agent: 'Google-Pageburst', category: 'unknown' },
  { pattern: /PlayStore-Google/i, agent: 'PlayStore-Google', category: 'unknown' },
  { pattern: /Google-Apps-Script/i, agent: 'Google-Apps-Script', category: 'unknown' },
  { pattern: /Google-Cloud-Tasks/i, agent: 'Google-Cloud-Tasks', category: 'unknown' },
  { pattern: /GoogleImageProxy/i, agent: 'GoogleImageProxy', category: 'unknown' },
  { pattern: /Chrome-Lighthouse/i, agent: 'Chrome-Lighthouse', category: 'unknown' },
  { pattern: /APIs-Google/i, agent: 'APIs-Google', category: 'unknown' },
  // Also seen in machine_events: ads checks, reading a page aloud for a
  // user, and Chrome prefetching a search result before a human click.
  { pattern: /AdsBot-Google/i, agent: 'AdsBot-Google', category: 'unknown' },
  { pattern: /Mediapartners-Google/i, agent: 'Mediapartners-Google', category: 'unknown' },
  { pattern: /Google-Read-Aloud/i, agent: 'Google-Read-Aloud', category: 'unknown' },
  { pattern: /Chrome Privacy Preserving Prefetch Proxy/i, agent: 'Chrome-Prefetch-Proxy', category: 'unknown' },
  { pattern: /AppEngine-Google/i, agent: 'AppEngine-Google', category: 'unknown' },
];

const GENERIC_BOT = /bot|crawl|spider|slurp|fetch|scrape/i;

// Bare HTTP-library UAs identify the tool, not the operator — and they are
// exactly how AI fetchers without a self-identifying UA reach records unseen
// (2026-08-25 experiment: Naver AI read post19 as "python-httpx/0.28.1" from
// NAVER Cloud ASN, invisible to every filter above, Cloudflare bot score 99).
// Observed on record paths only, category unknown, never scored; operator
// attribution stays in metadata (asOrganization / x-caller) for post-hoc
// analysis rather than being baked into the classifier.
const GENERIC_CLIENTS = [
  { pattern: /python-httpx/i, agent: 'python-httpx' },
  { pattern: /python-requests/i, agent: 'python-requests' },
  { pattern: /aiohttp/i, agent: 'aiohttp' },
  { pattern: /Go-http-client/i, agent: 'Go-http-client' },
  { pattern: /node-fetch/i, agent: 'node-fetch' },
  { pattern: /axios/i, agent: 'axios' },
  { pattern: /okhttp/i, agent: 'okhttp' },
  { pattern: /^curl\//i, agent: 'curl' },
  { pattern: /^Wget\//i, agent: 'wget' },
  { pattern: /libwww/i, agent: 'libwww' },
];

export function classifyGenericClient(userAgent) {
  if (!userAgent) return null;
  for (const entry of GENERIC_CLIENTS) {
    if (entry.pattern.test(userAgent)) {
      return { agent: entry.agent, category: 'unknown', confidence: 0.3 };
    }
  }
  return null;
}

// Static assets carry no per-record attention signal; skip them to keep
// machine_events readable and Supabase writes low.
const ASSET_EXTENSIONS = /\.(css|js|mjs|png|jpe?g|webp|avif|gif|svg|ico|woff2?|ttf|otf|map|mp4|webm)$/i;

export function classify(userAgent) {
  if (!userAgent) return null;
  for (const entry of KNOWN_AGENTS) {
    if (entry.pattern.test(userAgent)) {
      return { agent: entry.agent, category: entry.category, confidence: 0.6 };
    }
  }
  if (GENERIC_BOT.test(userAgent)) {
    return { agent: 'Unknown Bot', category: 'unknown', confidence: 0.3 };
  }
  return null;
}

function recordSlugFromPath(pathname) {
  const match = pathname.match(/^\/(?:posts|records)\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

async function logMachineEvent(env, request, hit, status) {
  const supabaseUrl = (env.SUPABASE_URL ?? '').replace(/\/$/, '');
  const supabaseKey = env.SUPABASE_ANON_KEY ?? '';
  if (!supabaseUrl || !supabaseKey) return;

  const url = new URL(request.url);
  const cf = request.cf ?? {};

  // Cloudflare validates well-known bots against published IP ranges;
  // a verified hit upgrades confidence from "UA string matched" to
  // "UA matched and the source network checks out".
  const verifiedCategory = cf.verifiedBotCategory ?? null;
  const confidence = verifiedCategory ? 1.0 : hit.confidence;

  await fetch(`${supabaseUrl}/rest/v1/rpc/record_machine_event`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: supabaseKey,
      Authorization: `Bearer ${supabaseKey}`,
    },
    body: JSON.stringify({
      event_path: url.pathname,
      agent_name: hit.agent,
      agent_category: hit.category,
      agent_confidence: confidence,
      agent_user_agent: request.headers.get('user-agent') ?? '',
      record_slug: recordSlugFromPath(url.pathname),
      event_metadata: {
        status,
        referrer: request.headers.get('referer') ?? '',
        verifiedBotCategory: verifiedCategory,
        country: cf.country ?? null,
        asn: cf.asn ?? null,
        // Operator-attribution evidence for generic-client observations:
        // the network organization cannot be spoofed, and service-specific
        // headers (Naver's fetcher sends "x-caller: toolbox") survive here
        // even if the service later changes its UA.
        asOrganization: cf.asOrganization ?? null,
        xCaller: request.headers.get('x-caller') ?? null,
      },
    }),
  });
}

// Mobile entry — phones landing on the Field (/) are sent to the plain
// newest-first list at /mobile/. Only the bare root redirects: record links
// and feeds open as-is on any device. Bots (incl. Googlebot's smartphone UA)
// always see the Field. `/?view=field` pins the Field on that device via a
// cookie; `/?view=mobile` clears the pin.
const VIEW_COOKIE = 'archive_view';
const PHONE_UA = /iPhone|iPod|Android.*Mobile|Mobile.*Firefox|Windows Phone|IEMobile|Opera Mini/i;

export function isPhoneClient(headers) {
  const hint = headers.get('sec-ch-ua-mobile');
  if (hint === '?1') return true;
  return PHONE_UA.test(headers.get('user-agent') ?? '');
}

function viewCookieOf(headers) {
  const match = (headers.get('cookie') ?? '').match(new RegExp(`(?:^|;\\s*)${VIEW_COOKIE}=([^;]*)`));
  return match ? match[1] : null;
}

// Returns a Response to short-circuit with, a Set-Cookie value to attach to
// the served Field, or null to serve normally.
export function mobileEntryDecision(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const url = new URL(request.url);
  if (url.pathname !== '/') return null;

  const view = url.searchParams.get('view');
  if (view === 'field') {
    return { setCookie: `${VIEW_COOKIE}=field; Path=/; Max-Age=31536000; SameSite=Lax; Secure` };
  }
  if (view === 'mobile') {
    return {
      redirect: new Response(null, {
        status: 302,
        headers: {
          location: '/mobile/',
          'cache-control': 'no-store',
          'set-cookie': `${VIEW_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; Secure`,
        },
      }),
    };
  }

  if (viewCookieOf(request.headers) === 'field') return null;
  // Lighthouse (PageSpeed Insights) audits as a phone would, so it follows
  // the phone path instead of the bot skip.
  const hit = classify(request.headers.get('user-agent'));
  const audit = hit?.agent === 'Chrome-Lighthouse';
  if (!audit && (hit || request.cf?.verifiedBotCategory)) return null;
  if (!isPhoneClient(request.headers)) return null;

  return {
    redirect: new Response(null, {
      status: 302,
      headers: { location: '/mobile/', 'cache-control': 'no-store', vary: 'User-Agent, Sec-CH-UA-Mobile, Cookie' },
    }),
  };
}

export async function onRequest(context) {
  const { request, env, next, waitUntil } = context;

  let entry = null;
  try {
    entry = mobileEntryDecision(request);
  } catch {
    // Entry routing must never break serving.
  }
  if (entry?.redirect) return entry.redirect;

  let response = await next();
  if (entry?.setCookie) {
    response = new Response(response.body, response);
    response.headers.append('set-cookie', entry.setCookie);
  }

  try {
    const pathname = new URL(request.url).pathname;
    if (!ASSET_EXTENSIONS.test(pathname)) {
      let hit = classify(request.headers.get('user-agent'));
      // Safety net for fetchers we have never heard of: Cloudflare verifies
      // well-known bots against published IP ranges independently of the UA
      // string. A verified bot whose UA matches no pattern is still a bot —
      // observe it rather than dropping it, so brand-new AI fetchers appear
      // in machine_events without waiting for a classifier update.
      if (!hit && request.cf?.verifiedBotCategory) {
        hit = { agent: 'Unknown Bot', category: 'unknown', confidence: 0.3 };
      }
      // Record paths only: bare HTTP-library clients (monitors, scripts,
      // unidentified AI fetchers) carry a per-record reading signal but would
      // be noise on /, feeds, and sitemaps.
      if (!hit && recordSlugFromPath(pathname)) {
        hit = classifyGenericClient(request.headers.get('user-agent'));
      }
      if (hit) {
        waitUntil(logMachineEvent(env, request, hit, response.status).catch(() => {}));
      }
    }
  } catch {
    // Observation must never break serving.
  }

  return response;
}
