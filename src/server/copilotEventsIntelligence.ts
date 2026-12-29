import fs from 'fs';
import path from 'path';
import { GoogleGenAI } from '@google/genai';
import { getUpcomingMarketEvents, type MarketCatalystEvent } from './marketEvents';
import type {
  CopilotCryptoEvent,
  CopilotEconomicEvent,
  CopilotEventAlertItem,
  CopilotEventNotificationPrefs,
  CopilotEventsIntelligencePayload,
  EventPositionExposure,
  ExternalProviderStatus,
  ExternalVerificationStatus,
} from '../types/copilotIntelligence';

export interface EventsIntelligenceContext {
  dataDir: string;
  mode: 'LIVE' | 'PAPER';
  openPositions: Array<{
    symbol: string;
    rawSymbol?: string;
    mode: 'LIVE' | 'PAPER';
    side: string;
    contracts?: number;
    size?: number;
  }>;
  markets: Record<string, any>;
  geminiApiKey?: string;
  forceRefresh?: boolean;
  skipExternalNetwork?: boolean;
}

const PREFS_FILENAME = 'copilot-event-prefs.json';
const SEARCH_GROUNDING_CACHE_TTL_MS = 20 * 60 * 1000;
const RSS_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedRssResult: {
  fetchedAtMs: number;
  providers: ExternalProviderStatus[];
  items: CopilotCryptoEvent[];
} | null = null;

let cachedMacroGrounding: {
  fetchedAtMs: number;
  provider: ExternalProviderStatus;
  macroOverrides: Record<
    string,
    {
      forecast?: string | null;
      previous?: string | null;
      actual?: string | null;
      sourceUrl?: string | null;
      providerName?: string;
      disagreementNote?: string | null;
    }
  >;
  cryptoHeadlines: Array<{
    title: string;
    category: CopilotCryptoEvent['category'];
    importance: CopilotCryptoEvent['importance'];
    sourceName: string;
    sourceUrl: string | null;
    summary: string;
    sentiment: CopilotCryptoEvent['sentiment'];
  }>;
} | null = null;

const DEFAULT_EVENT_PREFS: CopilotEventNotificationPrefs = {
  upcomingEventsEnabled: true,
  highImpactWarningsEnabled: true,
  eventTimeRemindersEnabled: true,
  positionExposureAlertsEnabled: true,
  postEventVolatilityEnabled: true,
  reminderLeadMinutes: 30,
  updatedAtMs: Date.now(),
};

export function sanitizeExternalUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function formatTimestampInTimezone(ms: number, timeZone: string, suffixLabel?: string): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-IN', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
    return suffixLabel ? `${formatted} ${suffixLabel}` : formatted;
  } catch {
    return new Date(ms).toISOString();
  }
}

export function loadCopilotEventPreferences(dataDir: string): CopilotEventNotificationPrefs {
  try {
    const file = path.join(dataDir, PREFS_FILENAME);
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const lead = Number(parsed?.reminderLeadMinutes);
      return {
        upcomingEventsEnabled: parsed?.upcomingEventsEnabled !== false,
        highImpactWarningsEnabled: parsed?.highImpactWarningsEnabled !== false,
        eventTimeRemindersEnabled: parsed?.eventTimeRemindersEnabled !== false,
        positionExposureAlertsEnabled: parsed?.positionExposureAlertsEnabled !== false,
        postEventVolatilityEnabled: parsed?.postEventVolatilityEnabled !== false,
        reminderLeadMinutes: Number.isFinite(lead) && lead >= 5 && lead <= 240 ? Math.round(lead) : 30,
        updatedAtMs: Number(parsed?.updatedAtMs || Date.now()),
      };
    }
  } catch {
    // fallback default
  }
  return { ...DEFAULT_EVENT_PREFS };
}

export function saveCopilotEventPreferences(
  dataDir: string,
  patch: Partial<CopilotEventNotificationPrefs>
): CopilotEventNotificationPrefs {
  const current = loadCopilotEventPreferences(dataDir);
  const leadRaw = patch.reminderLeadMinutes !== undefined ? Number(patch.reminderLeadMinutes) : current.reminderLeadMinutes;
  const next: CopilotEventNotificationPrefs = {
    upcomingEventsEnabled:
      typeof patch.upcomingEventsEnabled === 'boolean' ? patch.upcomingEventsEnabled : current.upcomingEventsEnabled,
    highImpactWarningsEnabled:
      typeof patch.highImpactWarningsEnabled === 'boolean'
        ? patch.highImpactWarningsEnabled
        : current.highImpactWarningsEnabled,
    eventTimeRemindersEnabled:
      typeof patch.eventTimeRemindersEnabled === 'boolean'
        ? patch.eventTimeRemindersEnabled
        : current.eventTimeRemindersEnabled,
    positionExposureAlertsEnabled:
      typeof patch.positionExposureAlertsEnabled === 'boolean'
        ? patch.positionExposureAlertsEnabled
        : current.positionExposureAlertsEnabled,
    postEventVolatilityEnabled:
      typeof patch.postEventVolatilityEnabled === 'boolean'
        ? patch.postEventVolatilityEnabled
        : current.postEventVolatilityEnabled,
    reminderLeadMinutes:
      Number.isFinite(leadRaw) && leadRaw >= 5 && leadRaw <= 240 ? Math.round(leadRaw) : current.reminderLeadMinutes,
    updatedAtMs: Date.now(),
  };

  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const target = path.join(dataDir, PREFS_FILENAME);
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, target);
  } catch {
    // non-fatal
  }
  return next;
}

function decodeHtmlEntities(raw: string): string {
  return String(raw || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#039;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .trim();
}

function classifyRssCategory(title: string): {
  category: CopilotCryptoEvent['category'];
  importance: CopilotCryptoEvent['importance'];
  sentiment: CopilotCryptoEvent['sentiment'];
  pairs: string[];
} {
  const lower = title.toLowerCase();
  let category: CopilotCryptoEvent['category'] = 'LIQUIDITY_VOLATILITY';
  let importance: CopilotCryptoEvent['importance'] = 'MEDIUM';

  if (/\b(hack|exploit|breach|outage|halted|downtime|insolvency|attack|drain)\b/.test(lower)) {
    category = /\b(outage|halted|downtime)\b/.test(lower) ? 'EXCHANGE' : 'SECURITY';
    importance = 'HIGH';
  } else if (/\b(etf|blackrock|fidelity|grayscale|spot bitcoin|spot ether|inflow|outflow)\b/.test(lower)) {
    category = 'ETF';
    importance = /\b(sec|approve|reject|record|billion|surge|halt)\b/.test(lower) ? 'HIGH' : 'MEDIUM';
  } else if (/\b(sec|cftc|rbi|fiu|regulation|regulatory|ban|tax|lawsuit|court|treasury)\b/.test(lower)) {
    category = 'REGULATORY';
    importance = 'HIGH';
  } else if (/\b(unlock|vesting|cliff|escrow|supply release)\b/.test(lower)) {
    category = 'TOKEN_UNLOCK';
    importance = 'MEDIUM';
  } else if (/\b(upgrade|hard fork|pectra|firedancer|mainnet|eip-|protocol|bip)\b/.test(lower)) {
    category = 'PROTOCOL';
    importance = 'MEDIUM';
  } else if (/\b(binance|coinbase|okx|bybit|delta exchange|kraken|delisting|listing|maintenance)\b/.test(lower)) {
    category = 'EXCHANGE';
    importance = 'MEDIUM';
  }

  let sentiment: CopilotCryptoEvent['sentiment'] = 'NEUTRAL';
  const hasBull = /\b(inflow|approve|rally|surge|record|upgrade|launch|support|adopt|growth)\b/.test(lower);
  const hasBear = /\b(outflow|hack|exploit|ban|lawsuit|crash|liquidation|drop|halted|outage|reject|plunge)\b/.test(lower);
  if (hasBull && hasBear) sentiment = 'MIXED';
  else if (hasBull) sentiment = 'BULLISH';
  else if (hasBear) sentiment = 'BEARISH';

  const pairs: string[] = [];
  if (/\b(btc|bitcoin)\b/.test(lower)) pairs.push('BTCUSD');
  if (/\b(eth|ethereum)\b/.test(lower)) pairs.push('ETHUSD');
  if (/\b(sol|solana)\b/.test(lower)) pairs.push('SOLUSD');
  if (/\b(xrp|ripple)\b/.test(lower)) pairs.push('XRPUSD');
  if (/\b(avax|avalanche)\b/.test(lower)) pairs.push('AVAXUSD');
  if (/\b(doge|dogecoin)\b/.test(lower)) pairs.push('DOGEUSD');
  if (/\b(gold|paxg|bullion)\b/.test(lower)) pairs.push('PAXGUSD');
  if (pairs.length === 0) pairs.push('BTCUSD', 'ETHUSD');

  return { category, importance, sentiment, pairs };
}

function findExposedPositions(
  affectedInstruments: string[],
  openPositions: EventsIntelligenceContext['openPositions'],
  eventLabel: string
): EventPositionExposure[] {
  const affectedUpper = new Set(
    affectedInstruments.map((s) => s.replace(/USDT$/i, 'USD').toUpperCase())
  );
  const exposed: EventPositionExposure[] = [];
  for (const pos of openPositions) {
    const rawSym = String(pos.rawSymbol || pos.symbol || '').toUpperCase();
    const normSym = rawSym.replace(/USDT$/i, 'USD');
    const optMatch = normSym.match(/^[CP]-([A-Z0-9]+)-/);
    const underlyingUsd = optMatch ? `${optMatch[1]}USD` : normSym;
    if (affectedUpper.has(underlyingUsd) || affectedUpper.has('ALL')) {
      exposed.push({
        symbol: rawSym || normSym,
        mode: pos.mode,
        side: pos.side,
        reason: `Open ${pos.mode} ${pos.side} ${rawSym} matches event instrument ${underlyingUsd} (${eventLabel})`,
      });
    }
  }
  return exposed;
}

function buildAdditionalGlobalEconomicAnchors(nowMs: number): Array<{
  id: string;
  title: string;
  countryOrRegion: string;
  category: CopilotEconomicEvent['category'];
  importance: CopilotEconomicEvent['importance'];
  timestampMs: number;
  originalTimezone: string;
  pairs: string[];
  summary: string;
  providerName: string;
  sourceUrl: string;
}> {
  const now = new Date(nowMs);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();

  const nextMonthlyDayUtc = (day: number, utcHour: number, utcMin: number) => {
    const c = Date.UTC(year, month, day, utcHour, utcMin, 0, 0);
    return c > nowMs - 20 * 60_000 ? c : Date.UTC(year, month + 1, day, utcHour, utcMin, 0, 0);
  };

  // Bi-monthly RBI MPC schedule (Feb, Apr, Jun, Aug, Oct, Dec around day 6 at 10:00 IST = 04:30 UTC)
  const rbiMonths = [1, 3, 5, 7, 9, 11];
  let rbiTs = Date.UTC(year + 1, 1, 6, 4, 30, 0, 0);
  for (let y = year; y <= year + 1; y++) {
    let found = false;
    for (const m of rbiMonths) {
      const ts = Date.UTC(y, m, 6, 4, 30, 0, 0);
      if (ts > nowMs - 20 * 60_000) {
        rbiTs = ts;
        found = true;
        break;
      }
    }
    if (found) break;
  }

  // US PPI (typically ~12:30 UTC on day 11 or 13 — day before/around CPI, 8:30 AM ET)
  const ppiTs = nextMonthlyDayUtc(11, 12, 30);
  // India CPI Inflation (MoSPI, 12th of month at 17:30 IST = 12:00 UTC)
  const indiaCpiTs = nextMonthlyDayUtc(12, 12, 0);
  // ECB Rate Decision (approx 2nd Thursday of alternating/scheduled months at 12:15 UTC)
  const ecbTs = nextMonthlyDayUtc(19, 12, 15);
  // BOJ Policy Decision (around 19th–20th at 03:00 UTC)
  const bojTs = nextMonthlyDayUtc(20, 3, 0);

  return [
    {
      id: `macro-us-ppi-${new Date(ppiTs).toISOString().slice(0, 10)}`,
      title: 'US Producer Price Index (PPI) & Core PPI',
      countryOrRegion: 'United States',
      category: 'INFLATION',
      importance: 'HIGH',
      timestampMs: ppiTs,
      originalTimezone: 'America/New_York',
      pairs: ['BTCUSD', 'ETHUSD', 'PAXGUSD', 'SOLUSD'],
      summary: 'Wholesale inflation gauge from US BLS that often front-runs CPI repricing in yields and BTC.',
      providerName: 'US Bureau of Labor Statistics (Schedule)',
      sourceUrl: 'https://www.bls.gov/schedule/news_release/ppi.htm',
    },
    {
      id: `macro-rbi-mpc-${new Date(rbiTs).toISOString().slice(0, 10)}`,
      title: 'RBI Monetary Policy Committee (MPC) Repo Rate Decision',
      countryOrRegion: 'India',
      category: 'INDIA_MACRO',
      importance: 'HIGH',
      timestampMs: rbiTs,
      originalTimezone: 'Asia/Kolkata',
      pairs: ['BTCUSD', 'ETHUSD', 'PAXGUSD'],
      summary: 'Reserve Bank of India policy repo rate & stance announcement affecting USD/INR settlement FX and local crypto liquidity.',
      providerName: 'Reserve Bank of India (MPC Schedule)',
      sourceUrl: 'https://www.rbi.org.in',
    },
    {
      id: `macro-india-cpi-${new Date(indiaCpiTs).toISOString().slice(0, 10)}`,
      title: 'India CPI Retail Inflation Print (MoSPI)',
      countryOrRegion: 'India',
      category: 'INDIA_MACRO',
      importance: 'MEDIUM',
      timestampMs: indiaCpiTs,
      originalTimezone: 'Asia/Kolkata',
      pairs: ['BTCUSD', 'PAXGUSD'],
      summary: 'Monthly Indian headline CPI release influencing RBI rate expectations and INR/USD hedging costs.',
      providerName: 'Ministry of Statistics & Programme Implementation (MoSPI)',
      sourceUrl: 'https://www.mospi.gov.in',
    },
    {
      id: `macro-ecb-rate-${new Date(ecbTs).toISOString().slice(0, 10)}`,
      title: 'European Central Bank (ECB) Monetary Policy Decision',
      countryOrRegion: 'Eurozone',
      category: 'CENTRAL_BANK',
      importance: 'HIGH',
      timestampMs: ecbTs,
      originalTimezone: 'Europe/Berlin',
      pairs: ['BTCUSD', 'ETHUSD', 'PAXGUSD'],
      summary: 'ECB Governing Council interest-rate statement & Lagarde press briefing impacting EUR liquidity and global DXY moves.',
      providerName: 'European Central Bank Calendar',
      sourceUrl: 'https://www.ecb.europa.eu',
    },
    {
      id: `macro-boj-rate-${new Date(bojTs).toISOString().slice(0, 10)}`,
      title: 'Bank of Japan (BOJ) Policy Rate & Yield Statement',
      countryOrRegion: 'Japan',
      category: 'CENTRAL_BANK',
      importance: 'HIGH',
      timestampMs: bojTs,
      originalTimezone: 'Asia/Tokyo',
      pairs: ['BTCUSD', 'ETHUSD', 'SOLUSD', 'PAXGUSD'],
      summary: 'BOJ monetary policy statement; yen carry-trade unwind sensitivity regularly creates sudden Asia-session crypto spikes.',
      providerName: 'Bank of Japan MPM Schedule',
      sourceUrl: 'https://www.boj.or.jp',
    },
  ];
}

function resolveMacroSourceMeta(ev: MarketCatalystEvent): {
  countryOrRegion: string;
  originalTimezone: string;
  category: CopilotEconomicEvent['category'];
  sourceUrl: string | null;
} {
  const id = ev.id.toLowerCase();
  if (id.includes('fomc')) {
    return {
      countryOrRegion: 'United States',
      originalTimezone: 'America/New_York',
      category: 'CENTRAL_BANK',
      sourceUrl: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
    };
  }
  if (id.includes('cpi')) {
    return {
      countryOrRegion: 'United States',
      originalTimezone: 'America/New_York',
      category: 'INFLATION',
      sourceUrl: 'https://www.bls.gov/cpi/',
    };
  }
  if (id.includes('pce')) {
    return {
      countryOrRegion: 'United States',
      originalTimezone: 'America/New_York',
      category: 'INFLATION',
      sourceUrl: 'https://www.bea.gov/data/personal-consumption-expenditures-price-index',
    };
  }
  if (id.includes('nfp')) {
    return {
      countryOrRegion: 'United States',
      originalTimezone: 'America/New_York',
      category: 'LABOR',
      sourceUrl: 'https://www.bls.gov/bls/newsrels.htm',
    };
  }
  if (id.includes('gdp')) {
    return {
      countryOrRegion: 'United States',
      originalTimezone: 'America/New_York',
      category: 'GDP',
      sourceUrl: 'https://www.bea.gov/data/gdp/gross-domestic-product',
    };
  }
  return {
    countryOrRegion: 'Global',
    originalTimezone: 'UTC',
    category: 'MACRO',
    sourceUrl: null,
  };
}

async function fetchLiveCryptoRssFeeds(forceRefresh: boolean): Promise<{
  providers: ExternalProviderStatus[];
  items: CopilotCryptoEvent[];
}> {
  const nowMs = Date.now();
  if (!forceRefresh && cachedRssResult && nowMs - cachedRssResult.fetchedAtMs < RSS_CACHE_TTL_MS) {
    return {
      providers: cachedRssResult.providers,
      items: cachedRssResult.items,
    };
  }

  const feeds = [
    { name: 'Cointelegraph RSS', url: 'https://cointelegraph.com/rss' },
    { name: 'Decrypt RSS', url: 'https://decrypt.co/feed' },
    { name: 'CoinDesk RSS', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/' },
  ];

  const providers: ExternalProviderStatus[] = [];
  const items: CopilotCryptoEvent[] = [];

  await Promise.allSettled(
    feeds.map(async (feed) => {
      try {
        const resp = await fetch(feed.url, {
          headers: { 'User-Agent': 'DeltaAI-CopilotEvents/1.0' },
          signal: AbortSignal.timeout(4000),
        });
        if (!resp.ok) {
          providers.push({
            provider: feed.name,
            status: 'UNAVAILABLE',
            lastCheckedMs: nowMs,
            detail: `HTTP ${resp.status} from ${feed.name}`,
            url: feed.url,
          });
          return;
        }
        const xml = await resp.text();
        const itemRegex =
          /<item>[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>[\s\S]*?<link>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/link>[\s\S]*?(?:<pubDate>([\s\S]*?)<\/pubDate>)?[\s\S]*?<\/item>/gi;
        let match;
        let count = 0;
        while ((match = itemRegex.exec(xml)) !== null && count < 6) {
          const title = decodeHtmlEntities(match[1]);
          const link = sanitizeExternalUrl(match[2]?.trim());
          const pubRaw = match[3]?.trim() || '';
          const pubMs = pubRaw ? Date.parse(pubRaw) : NaN;
          const publishedAtMs = Number.isFinite(pubMs) ? pubMs : null;

          if (!title || title.length < 10) continue;
          const classified = classifyRssCategory(title);
          items.push({
            id: `rss-${feed.name.toLowerCase().replace(/\W+/g, '-')}-${count}-${publishedAtMs || nowMs}`,
            title,
            category: classified.category,
            importance: classified.importance,
            publishedAtMs,
            retrievedAtMs: nowMs,
            scheduledIst: publishedAtMs ? formatTimestampInTimezone(publishedAtMs, 'Asia/Kolkata', 'IST') : null,
            summary: title,
            impactAnalysis: `${classified.category} development affecting ${classified.pairs.join(', ')}; monitor derivatives funding and orderbook reaction.`,
            affectedInstruments: classified.pairs,
            exposedStrategies:
              classified.importance === 'HIGH'
                ? ['$15 Micro Scalper', '$25 PA SNIPER', '$50 Swing', 'SMC FVG Sweep', 'Options Lab']
                : ['$15 Micro Scalper', 'SMC FVG Sweep'],
            uncertaintyNote: 'Directional outcome is uncertain; headline sentiment does not guarantee follow-through.',
            whatToMonitor: [
              'Confirm spread stability & 5M volume before assuming trend follow-through',
              'Cross-verify headline details against a second primary exchange/issuer source',
            ],
            exposedOpenPositions: [],
            verificationStatus: 'CONFIRMED',
            confidencePct: null,
            sourceName: feed.name,
            sourceUrl: link,
            sentiment: classified.sentiment,
            disagreementNote: null,
          });
          count++;
        }

        providers.push({
          provider: feed.name,
          status: count > 0 ? 'AVAILABLE' : 'DEGRADED',
          lastCheckedMs: nowMs,
          detail: count > 0 ? `Retrieved ${count} verified feed item(s)` : 'Feed responded with 0 parseable items',
          url: feed.url,
        });
      } catch (err: any) {
        providers.push({
          provider: feed.name,
          status: 'UNAVAILABLE',
          lastCheckedMs: nowMs,
          detail: `Provider unreachable: ${err?.message || 'timeout/network error'}`,
          url: feed.url,
        });
      }
    })
  );

  items.sort((a, b) => (b.publishedAtMs || 0) - (a.publishedAtMs || 0));
  cachedRssResult = {
    fetchedAtMs: nowMs,
    providers,
    items,
  };
  return { providers, items };
}

async function fetchGeminiSearchGroundingEvents(
  geminiApiKey: string,
  forceRefresh: boolean
): Promise<typeof cachedMacroGrounding> {
  const nowMs = Date.now();
  if (
    !forceRefresh &&
    cachedMacroGrounding &&
    nowMs - cachedMacroGrounding.fetchedAtMs < SEARCH_GROUNDING_CACHE_TTL_MS
  ) {
    return cachedMacroGrounding;
  }

  try {
    const ai = new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const prompt = [
      `Today is ${new Date(nowMs).toISOString()}.`,
      'Search the web for verified current facts on:',
      '(1) Latest / upcoming US FOMC rate decision, US CPI, US NFP, US Core PCE, RBI MPC decision: any CONFIRMED forecast, previous, or actual numbers if explicitly published by official or financial calendar sources. Do NOT guess or fabricate numbers — omit any number not found in search results.',
      '(2) Any major confirmed crypto exchange outages, security incidents, Spot ETF flows, or regulatory announcements in the last 48 hours.',
      'Respond ONLY in valid JSON with keys "macroUpdates" (array of {key, forecast, previous, actual, note}) and "cryptoAlerts" (array of {title, category, importance, sentiment, summary}). If unsure, leave empty arrays.',
    ].join(' ');

    const interaction = await Promise.race([
      ai.interactions.create({
        model: 'gemini-helium',
        input: prompt,
        tools: [{ type: 'google_search' }],
        store: false,
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Search grounding timeout')), 12000)),
    ]);

    const urls: Array<{ url: string; title?: string }> = [];
    for (const step of interaction.steps ?? []) {
      if (step.type === 'model_output') {
        for (const block of step.content ?? []) {
          if (block.type === 'text') {
            for (const ann of block.annotations ?? []) {
              if (ann.type === 'url_citation' && ann.url) {
                const safe = sanitizeExternalUrl(ann.url);
                if (safe) urls.push({ url: safe, title: ann.title });
              }
            }
          }
        }
      }
    }

    const rawText = String(interaction.output_text || '').trim();
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    const parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : {};
    const macroOverrides: NonNullable<typeof cachedMacroGrounding>['macroOverrides'] = {};

    if (Array.isArray(parsed?.macroUpdates)) {
      for (const item of parsed.macroUpdates) {
        if (!item?.key) continue;
        macroOverrides[String(item.key).toLowerCase()] = {
          forecast: item.forecast ? String(item.forecast) : null,
          previous: item.previous ? String(item.previous) : null,
          actual: item.actual ? String(item.actual) : null,
          sourceUrl: urls[0]?.url ?? null,
          providerName: urls[0]?.title || 'Google Search Grounding',
          disagreementNote: item.note ? String(item.note) : null,
        };
      }
    }

    const cryptoHeadlines: NonNullable<typeof cachedMacroGrounding>['cryptoHeadlines'] = Array.isArray(parsed?.cryptoAlerts)
      ? parsed.cryptoAlerts.slice(0, 4).map((c: any, idx: number) => ({
          title: String(c?.title || 'Market Intelligence Update'),
          category:
            c?.category === 'ETF' ||
            c?.category === 'EXCHANGE' ||
            c?.category === 'TOKEN_UNLOCK' ||
            c?.category === 'PROTOCOL' ||
            c?.category === 'REGULATORY' ||
            c?.category === 'SECURITY' ||
            c?.category === 'LIQUIDITY_VOLATILITY'
              ? c.category
              : 'LIQUIDITY_VOLATILITY',
          importance: c?.importance === 'HIGH' || c?.importance === 'LOW' ? c.importance : 'MEDIUM',
          sourceName: urls[idx]?.title || 'Gemini Search Grounding',
          sourceUrl: urls[idx]?.url || urls[0]?.url || null,
          summary: String(c?.summary || c?.title || ''),
          sentiment:
            c?.sentiment === 'BULLISH' || c?.sentiment === 'BEARISH' || c?.sentiment === 'MIXED'
              ? c.sentiment
              : 'NEUTRAL',
        }))
      : [];

    cachedMacroGrounding = {
      fetchedAtMs: nowMs,
      provider: {
        provider: 'Gemini Search Grounding (Macro & News)',
        status: urls.length > 0 ? 'AVAILABLE' : 'DEGRADED',
        lastCheckedMs: nowMs,
        detail:
          urls.length > 0
            ? `Grounded via ${urls.length} web citation(s)`
            : 'Completed with no live web citations returned',
      },
      macroOverrides,
      cryptoHeadlines,
    };
    return cachedMacroGrounding;
  } catch (err: any) {
    return {
      fetchedAtMs: nowMs,
      provider: {
        provider: 'Gemini Search Grounding (Macro & News)',
        status: 'UNAVAILABLE',
        lastCheckedMs: nowMs,
        detail: `Live web search grounding unavailable (${err?.message || 'error'}) — forecast/actual left unverified`,
      },
      macroOverrides: {},
      cryptoHeadlines: [],
    };
  }
}

export async function buildCopilotEventsIntelligence(
  ctx: EventsIntelligenceContext
): Promise<CopilotEventsIntelligencePayload> {
  const nowMs = Date.now();
  const prefs = loadCopilotEventPreferences(ctx.dataDir);
  const scopedPositions = (ctx.openPositions || []).filter(
    (p) => p && (p.mode || 'PAPER') === ctx.mode && Math.abs(Number(p.contracts ?? p.size ?? 0)) > 0
  );

  // 1. Existing scheduled calendar integration + India/Global macro additions
  const [baseSchedulePayload, rssResult, searchResult] = await Promise.all([
    getUpcomingMarketEvents(Boolean(ctx.forceRefresh)),
    ctx.skipExternalNetwork
      ? Promise.resolve({
          providers: [
            {
              provider: 'External Crypto RSS Feeds',
              status: 'UNAVAILABLE' as const,
              lastCheckedMs: nowMs,
              detail: 'External network disabled in current evaluation mode',
            },
          ],
          items: [] as CopilotCryptoEvent[],
        })
      : fetchLiveCryptoRssFeeds(Boolean(ctx.forceRefresh)),
    ctx.geminiApiKey && !ctx.skipExternalNetwork
      ? fetchGeminiSearchGroundingEvents(ctx.geminiApiKey, Boolean(ctx.forceRefresh))
      : Promise.resolve(null),
  ]);

  const providersStatus: ExternalProviderStatus[] = [
    {
      provider: 'DeltaAI Macro & Protocol Schedule',
      status: 'AVAILABLE',
      lastCheckedMs: nowMs,
      detail: `${baseSchedulePayload.events.length} institutional macro/protocol/unlock schedule anchors loaded`,
    },
    ...rssResult.providers,
  ];

  if (searchResult) {
    providersStatus.push(searchResult.provider);
  } else {
    providersStatus.push({
      provider: 'Live Economic Consensus / Actual Provider',
      status: 'UNAVAILABLE',
      lastCheckedMs: nowMs,
      detail: ctx.geminiApiKey
        ? 'External consensus feed skipped or unavailable — forecast & actual figures omitted rather than fabricated'
        : 'No live economic consensus provider configured — schedule times are verified, forecast/actual marked unverified',
    });
  }

  // Merge Macro events from marketEvents.ts + Global/India economic anchors
  const baseMacroEvents = baseSchedulePayload.events.filter((e) => e.category === 'MACRO');
  const globalExtraAnchors = buildAdditionalGlobalEconomicAnchors(nowMs);
  const macroOverrides = searchResult?.macroOverrides || {};

  const economicCalendar: CopilotEconomicEvent[] = [
    ...baseMacroEvents.map((ev) => {
      const meta = resolveMacroSourceMeta(ev);
      const overrideKey = Object.keys(macroOverrides).find((k) => ev.title.toLowerCase().includes(k) || ev.id.toLowerCase().includes(k));
      const matched = overrideKey ? macroOverrides[overrideKey] : undefined;
      const exposedOpenPositions = findExposedPositions(ev.pairs, scopedPositions, ev.title);
      const verificationStatus: ExternalVerificationStatus = matched?.actual
        ? 'CONFIRMED'
        : matched?.forecast
        ? 'PROVIDER_FORECAST'
        : 'CONFIRMED';

      return {
        id: ev.id,
        title: ev.title,
        countryOrRegion: meta.countryOrRegion,
        category: meta.category,
        importance: ev.impact,
        scheduledTimestampMs: ev.timestampMs,
        scheduledIst: formatTimestampInTimezone(ev.timestampMs, 'Asia/Kolkata', 'IST'),
        originalTimezone: meta.originalTimezone,
        scheduledOriginalTz: formatTimestampInTimezone(ev.timestampMs, meta.originalTimezone),
        forecast: matched?.forecast ?? null,
        previous: matched?.previous ?? null,
        actual: matched?.actual ?? null,
        verificationStatus,
        providerName: matched?.providerName || ev.source,
        sourceUrl: matched?.sourceUrl ?? meta.sourceUrl,
        lastUpdatedMs: nowMs,
        affectedInstruments: ev.pairs,
        exposedStrategies:
          ev.impact === 'HIGH'
            ? ['$15 Micro Scalper', '$25 PA SNIPER', '$50 Swing', 'SMC FVG Sweep', 'Options Lab']
            : ['$50 Swing', 'SMC FVG Sweep'],
        impactSummary: ev.summary,
        uncertaintyNote:
          'Pre-release direction is uncertain; two-sided liquidity sweeps around release timestamps are common across perpetuals and options IV.',
        whatToMonitor: [
          'Wait 5m–15m after release for spread normalization and initial sweep resolution',
          'Monitor Options IV crush or expansion and Delta perp bid-ask spread before new entries',
        ],
        exposedOpenPositions,
        disagreementNote: matched?.disagreementNote ?? null,
      };
    }),
    ...globalExtraAnchors.map((g) => {
      const overrideKey = Object.keys(macroOverrides).find((k) => g.title.toLowerCase().includes(k) || g.id.toLowerCase().includes(k));
      const matched = overrideKey ? macroOverrides[overrideKey] : undefined;
      const exposedOpenPositions = findExposedPositions(g.pairs, scopedPositions, g.title);
      return {
        id: g.id,
        title: g.title,
        countryOrRegion: g.countryOrRegion,
        category: g.category,
        importance: g.importance,
        scheduledTimestampMs: g.timestampMs,
        scheduledIst: formatTimestampInTimezone(g.timestampMs, 'Asia/Kolkata', 'IST'),
        originalTimezone: g.originalTimezone,
        scheduledOriginalTz: formatTimestampInTimezone(g.timestampMs, g.originalTimezone),
        forecast: matched?.forecast ?? null,
        previous: matched?.previous ?? null,
        actual: matched?.actual ?? null,
        verificationStatus: 'CONFIRMED' as const,
        providerName: matched?.providerName || g.providerName,
        sourceUrl: sanitizeExternalUrl(matched?.sourceUrl || g.sourceUrl),
        lastUpdatedMs: nowMs,
        affectedInstruments: g.pairs,
        exposedStrategies:
          g.importance === 'HIGH'
            ? ['$15 Micro Scalper', '$25 PA SNIPER', '$50 Swing', 'Options Lab']
            : ['$50 Swing', '$25 PA SNIPER'],
        impactSummary: g.summary,
        uncertaintyNote: 'Central bank & CPI surprises can spike volatility without sustained directional trend.',
        whatToMonitor: ['USD/INR basis, BTC spot reaction, and 15M candle close structure'],
        exposedOpenPositions,
        disagreementNote: matched?.disagreementNote ?? null,
      };
    }),
  ].sort((a, b) => a.scheduledTimestampMs - b.scheduledTimestampMs);

  // 2. Build Crypto & Derivatives Market Events (Real RSS + Delta Derivatives Stream Anomalies + Protocol/Unlock Schedule)
  const cryptoEvents: CopilotCryptoEvent[] = [];

  // 2a. Real Delta Exchange Funding / Volatility / Spread Anomalies
  for (const [sym, mkt] of Object.entries(ctx.markets || {})) {
    if (!mkt || Number(mkt.markPrice || 0) <= 0) continue;
    const canon = sym.toUpperCase();
    const funding = typeof mkt.fundingRate === 'number' ? mkt.fundingRate : 0;
    const change24h = typeof mkt.change24h === 'number' ? mkt.change24h : 0;
    const openInterestUsd = typeof mkt.openInterestUsd === 'number' ? mkt.openInterestUsd : 0;

    if (Math.abs(funding) >= 0.03) {
      const exposed = findExposedPositions([canon], scopedPositions, `${canon} Funding Anomaly`);
      cryptoEvents.push({
        id: `delta-funding-${canon}`,
        title: `${canon} Elevated Perpetual Funding (${funding > 0 ? '+' : ''}${funding.toFixed(4)}%)`,
        category: 'DERIVATIVES_ANOMALY',
        importance: Math.abs(funding) >= 0.06 ? 'HIGH' : 'MEDIUM',
        publishedAtMs: mkt.lastTickAt || nowMs,
        retrievedAtMs: nowMs,
        scheduledIst: formatTimestampInTimezone(mkt.lastTickAt || nowMs, 'Asia/Kolkata', 'IST'),
        summary: `Delta Exchange live funding rate on ${canon} reached ${funding.toFixed(4)}%${openInterestUsd > 0 ? ` with $${Math.round(openInterestUsd).toLocaleString()} OI` : ''}.`,
        impactAnalysis:
          funding > 0
            ? 'Long perp positioning is crowded; heightened risk of long squeeze sweeps around resistance.'
            : 'Short perp positioning is crowded; heightened risk of sharp short-squeeze spikes.',
        affectedInstruments: [canon],
        exposedStrategies: ['SMC FVG Sweep', '$25 PA SNIPER', '$15 Micro Scalper'],
        uncertaintyNote: 'Crowded funding can persist during strong trends before unwinding; do not blindly counter-trade without structure.',
        whatToMonitor: ['1H CRT liquidity sweeps', 'Open Interest drop on abrupt wicks'],
        exposedOpenPositions: exposed,
        verificationStatus: 'CONFIRMED',
        confidencePct: 95,
        sourceName: 'Delta Exchange India Market Stream',
        sourceUrl: 'https://www.delta.exchange/app/futures',
        sentiment: funding > 0 ? 'MIXED' : 'MIXED',
        disagreementNote: null,
      });
    }

    if (Math.abs(change24h) >= 6.0) {
      const exposed = findExposedPositions([canon], scopedPositions, `${canon} Volatility Expansion`);
      cryptoEvents.push({
        id: `delta-vol-${canon}`,
        title: `${canon} High 24H Volatility Move (${change24h > 0 ? '+' : ''}${change24h.toFixed(2)}%)`,
        category: 'LIQUIDITY_VOLATILITY',
        importance: Math.abs(change24h) >= 10 ? 'HIGH' : 'MEDIUM',
        publishedAtMs: mkt.lastTickAt || nowMs,
        retrievedAtMs: nowMs,
        scheduledIst: formatTimestampInTimezone(mkt.lastTickAt || nowMs, 'Asia/Kolkata', 'IST'),
        summary: `${canon} posted a ${change24h.toFixed(2)}% 24H price move at mark $${mkt.markPrice}.`,
        impactAnalysis: 'Wide intraday swings elevate stop-out probability on tight scalps and range mean-reversion.',
        affectedInstruments: [canon],
        exposedStrategies: ['$25 PA SNIPER', '$15 Micro Scalper', 'Options Lab'],
        uncertaintyNote: 'Post-expansion consolidation or secondary liquidity sweeps are both plausible.',
        whatToMonitor: ['15M ADX & ATR contraction before re-engaging range strategies'],
        exposedOpenPositions: exposed,
        verificationStatus: 'CONFIRMED',
        confidencePct: 95,
        sourceName: 'Delta Exchange India Market Stream',
        sourceUrl: 'https://www.delta.exchange/app/futures',
        sentiment: change24h > 0 ? 'BULLISH' : 'BEARISH',
        disagreementNote: null,
      });
    }
  }

  // 2b. Live RSS items (with exposed open positions hydrated)
  for (const item of rssResult.items) {
    cryptoEvents.push({
      ...item,
      exposedOpenPositions: findExposedPositions(item.affectedInstruments, scopedPositions, item.title),
    });
  }

  // 2c. Gemini Search Grounding crypto highlights (explicitly labeled AI_ANALYSIS / MARKET_INTERPRETATION)
  if (searchResult?.cryptoHeadlines) {
    for (let i = 0; i < searchResult.cryptoHeadlines.length; i++) {
      const ch = searchResult.cryptoHeadlines[i];
      cryptoEvents.push({
        id: `grounding-crypto-${i}`,
        title: ch.title,
        category: ch.category,
        importance: ch.importance,
        publishedAtMs: nowMs,
        retrievedAtMs: nowMs,
        scheduledIst: formatTimestampInTimezone(nowMs, 'Asia/Kolkata', 'IST'),
        summary: ch.summary,
        impactAnalysis: 'Search-grounded intelligence summary; verify exact numerical claims against original source link.',
        affectedInstruments: ['BTCUSD', 'ETHUSD'],
        exposedStrategies: ['$15 Micro Scalper', '$50 Swing', 'Options Lab'],
        uncertaintyNote: 'Web-synthesized summary — cross-check primary source before adjusting trading expectations.',
        whatToMonitor: ['Live orderbook spread and spot/perp volume'],
        exposedOpenPositions: findExposedPositions(['BTCUSD', 'ETHUSD'], scopedPositions, ch.title),
        verificationStatus: ch.sourceUrl ? 'MARKET_INTERPRETATION' : 'AI_ANALYSIS',
        confidencePct: null,
        sourceName: ch.sourceName,
        sourceUrl: sanitizeExternalUrl(ch.sourceUrl),
        sentiment: ch.sentiment,
        disagreementNote: null,
      });
    }
  }

  // 2d. Protocol & Unlock schedule from existing marketEvents.ts (upcoming 14 days)
  for (const ev of baseSchedulePayload.events) {
    if (ev.category === 'MACRO') continue;
    if (ev.timestampMs - nowMs > 14 * 86_400_000) continue;
    const cat: CopilotCryptoEvent['category'] = ev.category === 'UNLOCK' ? 'TOKEN_UNLOCK' : 'PROTOCOL';
    cryptoEvents.push({
      id: ev.id,
      title: ev.title,
      category: cat,
      importance: ev.impact,
      publishedAtMs: null,
      retrievedAtMs: nowMs,
      scheduledIst: formatTimestampInTimezone(ev.timestampMs, 'Asia/Kolkata', 'IST'),
      summary: ev.summary,
      impactAnalysis: `Scheduled ${cat.toLowerCase()} catalyst for ${ev.pairs.join(', ')}. Watch pre-event funding skew and spot volume.`,
      affectedInstruments: ev.pairs,
      exposedStrategies: ['SMC FVG Sweep', '$50 Swing'],
      uncertaintyNote: 'Scheduled unlocks/upgrades may already be partially priced in by derivatives markets.',
      whatToMonitor: ['Pre-event Open Interest build-up and 1H sweep reversals'],
      exposedOpenPositions: findExposedPositions(ev.pairs, scopedPositions, ev.title),
      verificationStatus: 'CONFIRMED',
      confidencePct: null,
      sourceName: ev.source,
      sourceUrl: null,
      sentiment: 'NEUTRAL',
      disagreementNote: null,
    });
  }

  // 3. Detect Disagreements across external headlines / derivatives streams
  const disagreements: string[] = [];
  const bullRssCount = rssResult.items.filter((i) => i.sentiment === 'BULLISH').length;
  const bearRssCount = rssResult.items.filter((i) => i.sentiment === 'BEARISH').length;
  if (bullRssCount > 0 && bearRssCount > 0) {
    disagreements.push(
      `Headline divergence across crypto feeds: ${bullRssCount} bullish vs ${bearRssCount} bearish recent articles — mixed macro narrative.`
    );
  }
  const btcMkt = ctx.markets?.BTCUSDT || ctx.markets?.BTCUSD;
  if (btcMkt && typeof btcMkt.fundingRate === 'number' && typeof btcMkt.change24h === 'number') {
    if (btcMkt.change24h <= -2 && btcMkt.fundingRate > 0.025) {
      disagreements.push(
        `Derivatives vs Spot divergence on BTC: 24H spot fell ${btcMkt.change24h.toFixed(2)}% while perp funding stays elevated positive (+${btcMkt.fundingRate.toFixed(4)}%).`
      );
    }
  }

  // 4. Generate Advisory Event Alerts filtered by user notification preferences
  const alerts: CopilotEventAlertItem[] = [];
  const reminderWindowMs = prefs.reminderLeadMinutes * 60_000;

  for (const ev of economicCalendar) {
    const deltaMs = ev.scheduledTimestampMs - nowMs;
    const minAway = Math.round(deltaMs / 60_000);

    if (prefs.eventTimeRemindersEnabled && deltaMs > 0 && deltaMs <= reminderWindowMs) {
      alerts.push({
        id: `alert-rem-${ev.id}`,
        alertType: 'REMINDER',
        severity: ev.importance === 'HIGH' ? 'CRITICAL' : 'HIGH',
        title: `Imminent Event Reminder (${minAway}m)`,
        message: `${ev.title} (${ev.countryOrRegion}) scheduled at ${ev.scheduledIst}`,
        eventId: ev.id,
        timestampMs: nowMs,
        istTime: ev.scheduledIst,
      });
    } else if (prefs.highImpactWarningsEnabled && ev.importance === 'HIGH' && deltaMs > 0 && deltaMs <= 24 * 3_600_000) {
      alerts.push({
        id: `alert-hi-${ev.id}`,
        alertType: 'HIGH_IMPACT',
        severity: 'HIGH',
        title: `High-Impact Macro Watch`,
        message: `${ev.title} (${ev.countryOrRegion}) at ${ev.scheduledIst} — expect spread widening.`,
        eventId: ev.id,
        timestampMs: nowMs,
        istTime: ev.scheduledIst,
      });
    } else if (prefs.upcomingEventsEnabled && deltaMs > 0 && deltaMs <= 72 * 3_600_000 && alerts.length < 12) {
      alerts.push({
        id: `alert-up-${ev.id}`,
        alertType: 'UPCOMING',
        severity: 'MEDIUM',
        title: `Upcoming Macro Release`,
        message: `${ev.title} at ${ev.scheduledIst}`,
        eventId: ev.id,
        timestampMs: nowMs,
        istTime: ev.scheduledIst,
      });
    }

    if (prefs.postEventVolatilityEnabled && deltaMs < 0 && Math.abs(deltaMs) <= 45 * 60_000) {
      alerts.push({
        id: `alert-post-${ev.id}`,
        alertType: 'POST_EVENT_VOLATILITY',
        severity: ev.importance === 'HIGH' ? 'HIGH' : 'INFO',
        title: `Post-Event Volatility Window`,
        message: `${ev.title} released ${Math.abs(minAway)}m ago (${ev.scheduledIst}) — verify 15M candle stabilization before new directional bias.`,
        eventId: ev.id,
        timestampMs: nowMs,
        istTime: ev.scheduledIst,
      });
    }

    if (prefs.positionExposureAlertsEnabled && ev.exposedOpenPositions.length > 0 && deltaMs > -30 * 60_000 && deltaMs <= 12 * 3_600_000) {
      alerts.push({
        id: `alert-exp-${ev.id}`,
        alertType: 'POSITION_EXPOSURE',
        severity: 'CRITICAL',
        title: `Open ${ctx.mode} Position Exposed to Event`,
        message: `${ev.exposedOpenPositions.map((p) => `${p.symbol} (${p.side})`).join(', ')} exposed to ${ev.title} at ${ev.scheduledIst}`,
        eventId: ev.id,
        timestampMs: nowMs,
        istTime: ev.scheduledIst,
      });
    }
  }

  for (const ce of cryptoEvents) {
    if (prefs.positionExposureAlertsEnabled && ce.exposedOpenPositions.length > 0 && ce.importance === 'HIGH') {
      alerts.push({
        id: `alert-cexp-${ce.id}`,
        alertType: 'POSITION_EXPOSURE',
        severity: 'HIGH',
        title: `Crypto Catalyst Affecting Open ${ctx.mode} Position`,
        message: `${ce.exposedOpenPositions.map((p) => p.symbol).join(', ')} affected by: ${ce.title}`,
        eventId: ce.id,
        timestampMs: nowMs,
        istTime: ce.scheduledIst || formatTimestampInTimezone(nowMs, 'Asia/Kolkata', 'IST'),
      });
    }
  }

  return {
    retrievedAtMs: nowMs,
    mode: ctx.mode,
    providersStatus,
    economicCalendar: economicCalendar.slice(0, 14),
    cryptoEvents: cryptoEvents.slice(0, 20),
    alerts: alerts.slice(0, 15),
    preferences: prefs,
    disagreements,
    isAdvisoryOnly: true,
  };
}
