import assert from 'node:assert/strict';
import test from 'node:test';

import { classify } from '../functions/_middleware.js';

// User-Agent strings below are taken verbatim from observed machine_events rows.

test('preview unfurlers classify as preview, not unknown', () => {
  assert.deepEqual(classify('Twitterbot/1.0'), { agent: 'Twitterbot', category: 'preview', confidence: 0.6 });
  assert.equal(classify('Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)').category, 'preview');
  assert.equal(classify('Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)').category, 'preview');
  assert.equal(classify('TelegramBot (like TwitterBot)').agent, 'TelegramBot');
  assert.equal(classify('LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)').category, 'preview');
  assert.equal(classify('WhatsApp/2.23.20.0').category, 'preview');
});

test('KakaoTalk scrap wins over the facebookexternalhit token in its own UA', () => {
  const hit = classify('facebookexternalhit/1.1; kakaotalk-scrap/1.0; +https://devtalk.kakao.com/t/scrap/33984');
  assert.equal(hit.agent, 'KakaoTalk-Scrap');
  assert.equal(hit.category, 'preview');
  assert.equal(classify('facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)').agent, 'FacebookExternalHit');
});

test('existing categories are unaffected by the preview group', () => {
  assert.equal(classify('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)').category, 'crawler');
  assert.equal(classify('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +claude-user@anthropic.com)').category, 'ai');
  assert.equal(classify('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)').category, 'search');
});

test('generic bots and plain browsers keep their fallback behavior', () => {
  const sleepBot = classify('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; SleepBot/1.0; +http://sleepbot.com/) Chrome/131.0.0.0 Safari/537.36');
  assert.equal(sleepBot.category, 'unknown');
  assert.equal(sleepBot.confidence, 0.3);
  assert.equal(classify('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'), null);
  assert.equal(classify(''), null);
});

test('Naver Blueno wins over the facebookexternalhit token in its own UA', () => {
  // UA taken verbatim from an observed machine_events row (post19 share)
  const hit = classify('facebookexternalhit/1.1 (compatible; Blueno/1.0; +https://naver.me/scrap)');
  assert.equal(hit.agent, 'Naver-Blueno');
  assert.equal(hit.category, 'preview');
});

test('Korean search engines and BingPreview classify as search, not unknown', () => {
  assert.equal(classify('Yeti/1.1 (Naver Corp.; +http://help.naver.com/robots/)').agent, 'Yeti');
  assert.equal(classify('Yeti/1.1 (Naver Corp.; +http://help.naver.com/robots/)').category, 'search');
  assert.equal(classify('Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; Daumoa/4.0)').category, 'search');
  assert.equal(classify('Mozilla/5.0 (Windows NT 6.1; WOW64) AppleWebKit/534+ (KHTML, like Gecko) BingPreview/1.0b').agent, 'BingPreview');
});

test('Mistral and Exa user fetchers classify as ai, Cohere training crawler observes only', () => {
  assert.equal(classify('Mozilla/5.0 (compatible; MistralAI-User/1.0; +https://mistral.ai/bot)').category, 'ai');
  assert.deepEqual(classify('Mozilla/5.0 (compatible; ExaUser/1.0; +https://crawler.exa.ai/exauser)'), {
    agent: 'ExaUser', category: 'ai', confidence: 0.6,
  });
  assert.equal(classify('Mozilla/5.0 (compatible; cohere-training-data-crawler/1.0; +https://cohere.com)').category, 'crawler');
});

test('Gemini-side fetchers classify as ai, GoogleOther as crawler', () => {
  assert.equal(classify('Mozilla/5.0 (compatible; Gemini-Deep-Research; +https://gemini.google.com)').category, 'ai');
  assert.equal(classify('Mozilla/5.0 (compatible; Google-NotebookLM; +https://notebooklm.google.com)').category, 'ai');
  assert.equal(classify('Mozilla/5.0 (compatible; GoogleAgent-Mariner; +https://google.com)').category, 'ai');
  assert.equal(classify('GoogleOther').category, 'crawler');
  // Googlebot stays search — the new Google entries must not shadow it
  assert.equal(classify('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)').category, 'search');
  assert.equal(classify('Google-CloudVertexBot').category, 'crawler');
});

test('newly observed search and AI crawlers classify correctly without scoring', () => {
  assert.equal(classify('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; KeenableBot/1.0; +https://keenable.ai/bot)').category, 'search');
  assert.equal(classify('Mozilla/5.0 (compatible; ExaSearchBot/1.0; +https://crawler.exa.ai/)').category, 'search');
  assert.equal(classify('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ShapBot/0.1.0').category, 'search');
  assert.equal(classify('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Reflectionbot/1.0; +https://reflection.ai/bot) Chrome/151.0.0.0 Safari/537.36').category, 'crawler');
  assert.equal(classify('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Bluesky Cardyb/1.1; +mailto:support@bsky.app) Chrome/W.X.Y.Z Safari/537.36').category, 'preview');
  assert.equal(classify('AgentTrustBot/1.0 (id=84966d45bf44; +https://agenttru.st/crawler; purpose=AI agent directory; contact=admin@agenttru.st)').category, 'crawler');
});

test('Google-Agent and the Gemini Notebook rename classify as ai', () => {
  const mobile = 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Mobile Safari/537.36 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)';
  const desktop = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent) Chrome/151.0.0.0 Safari/537.36';
  assert.deepEqual(classify(mobile), { agent: 'Google-Agent', category: 'ai', confidence: 0.6 });
  assert.equal(classify(desktop).agent, 'Google-Agent');
  // Mariner's token must not be swallowed by the Google-Agent entry
  assert.equal(classify('Mozilla/5.0 (compatible; GoogleAgent-Mariner; +https://google.com)').agent, 'GoogleAgent-Mariner');
  assert.equal(classify('Mozilla/5.0 (compatible; Google-GeminiNotebook)').category, 'ai');
});

test('Google link previews classify as preview', () => {
  assert.equal(classify('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; Google Web Preview) Chrome/151.0.0.0 Safari/537.36').category, 'preview');
  assert.equal(classify('GoogleMessages').category, 'preview');
});

test('Google tool and product fetchers are named but stay unscored (unknown)', () => {
  const uas = {
    'Google-Analytics-Postbacks': 'Google-analytics-postbacks',
    'Google-Calendar-Importer': 'Google-Calendar-Importer',
    GoogleDocs: 'Mozilla/5.0 (compatible; GoogleDocs; apps-spreadsheets; +http://docs.google.com)',
    'Google-Edu': 'Google-Edu',
    'Google-Pageburst': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; compatible; pageburst) Chrome/151.0.0.0 Safari/537.36',
    'PlayStore-Google': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36 PlayStore-Google',
    'Google-Apps-Script': 'Mozilla/5.0 (compatible; Google-Apps-Script; beanserver; +https://script.google.com; id: x)',
    'Google-Cloud-Tasks': 'Google-Cloud-Tasks',
    GoogleImageProxy: 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)',
    'Chrome-Lighthouse': 'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse',
    'APIs-Google': 'APIs-Google; (+https://developers.google.com/webmasters/APIs-Google.html)',
    'AppEngine-Google': 'MyApp/1.0 AppEngine-Google; (+http://code.google.com/appengine; appid: s~x)',
  };
  for (const [agent, ua] of Object.entries(uas)) {
    assert.deepEqual(classify(ua), { agent, category: 'unknown', confidence: 0.6 }, agent);
  }
});

test('bots seen in machine_events as Unknown Bot get their real labels', () => {
  const cases = [
    ['Mozilla/5.0 (compatible; xAI-SearchBot/1.0; +https://x.ai)', 'xAI-SearchBot', 'search'],
    ['Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Aranet-SearchBot/1.0; +https://aranet.ai/bot) Chrome/131.0.0.0 Safari/537.36', 'Aranet-SearchBot', 'search'],
    ['Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Bravebot/1.0; +https://search.brave.com/help/brave-search-crawler) Chrome/W.X.Y.Z Safari/537.36', 'Bravebot', 'search'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36 (compatible; meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler))', 'Meta-WebIndexer', 'search'],
    ['Mozilla/5.0 (compatible; DeepSeekBot/1.0; +https://www.deepseek.com/bot)', 'DeepSeekBot', 'crawler'],
    ['Mozilla/5.0 (compatible; ElevenlabsCrawler/1.0; +https://elevenlabs.io/docs/bots)', 'ElevenlabsCrawler', 'crawler'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; trendictionbot0.5.0; trendiction search; http://www.trendiction.de/bot; please let us know of any problems; web at trendiction.com) Gecko/20100101 Firefox/125.0', 'TrendictionBot', 'crawler'],
    ['Mozilla/5.0 (compatible; DotBot/1.2; +https://opensiteexplorer.org/dotbot; help@moz.com)', 'DotBot', 'crawler'],
    ['Mozilla/5.0 (compatible; YaK/1.0; http://linkfluence.com/; bot@linkfluence.com)', 'Linkfluence-YaK', 'crawler'],
    ['Mozilla/5.0 (compatible; archive.org_bot +http://archive.org/details/archive.org_bot) Zeno/a97483f warc/v0.8.105', 'Archive.org-Bot', 'crawler'],
    ['AdsBot-Google ( http://www.google.com/adsbot.html)', 'AdsBot-Google', 'unknown'],
    ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36 (compatible; Google-Read-Aloud; +https://support.google.com/webmasters/answer/1061943)', 'Google-Read-Aloud', 'unknown'],
    ['Chrome Privacy Preserving Prefetch Proxy', 'Chrome-Prefetch-Proxy', 'unknown'],
  ];
  for (const [ua, agent, category] of cases) {
    assert.deepEqual(classify(ua), { agent, category, confidence: 0.6 }, agent);
  }
  // meta-webindexer must not be mistaken for the share unfurler
  assert.equal(classify('facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)').agent, 'FacebookExternalHit');
});
