import { isGlobalAudioMuted } from '../hooks/useSoundEffects';
import { shouldDispatchVoiceAlert } from './notificationGuard';

export const AI_VOICE_URI_STORAGE_KEY = 'delta_ai_voice_uri';
export const VOICE_ENABLED_STORAGE_KEY = 'delta_voice_assistant_enabled';
export const VOICE_SETTINGS_EVENT = 'delta-voice-settings-changed';
export const VOICE_ACTIVATED_PHRASE = 'DeltaAI voice alerts activated';
export const ANNOUNCED_VOICE_EVENTS_STORAGE_KEY = 'deltaai_announced_voice_events_v1';

export const VOICE_DEDUPE_COOLDOWN_MS = 60_000;
export const MAX_ANNOUNCED_VOICE_KEYS = 100;

export const DEFAULT_VOICE_CADENCE = {
  pitch: 1.0,
  rate: 1.02,
  volume: 1,
} as const;

export interface VoiceAlertOptions {
  rate?: number;
  pitch?: number;
  volume?: number;
  force?: boolean;
  urgent?: boolean;
  eventKey?: string;
  mode?: 'PAPER' | 'LIVE' | string;
  bypassCooldown?: boolean;
  onEnd?: () => void;
}

export interface VoiceAlertDedupeKeyParams {
  mode?: 'PAPER' | 'LIVE' | string;
  symbol?: string;
  alertType: string;
  direction?: string | null;
  barCloseTime?: string | number | null;
  signalId?: string | number | null;
  orderId?: string | number | null;
  eventId?: string | number | null;
}

interface QueuedVoiceItem {
  text: string;
  options: VoiceAlertOptions;
}

export function readActiveVoiceTradingMode(explicitMode?: string): 'PAPER' | 'LIVE' {
  const clean = String(explicitMode || '').trim().toUpperCase();
  if (clean === 'LIVE') return 'LIVE';
  if (clean === 'PAPER') return 'PAPER';
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem('deltaai_trading_mode') === 'LIVE' ? 'LIVE' : 'PAPER';
    }
  } catch {
    // Ignore storage read errors
  }
  return 'PAPER';
}

function normalizeBarCloseTimeToken(raw?: string | number | null): string {
  if (raw === null || raw === undefined || raw === '') return '';
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return '';
    const ms = raw < 1e12 ? Math.floor(raw * 1000) : Math.floor(raw);
    try {
      return new Date(ms).toISOString();
    } catch {
      return String(ms);
    }
  }
  const str = String(raw).trim();
  if (!str) return '';
  const asNum = Number(str);
  if (Number.isFinite(asNum) && asNum > 0) {
    const ms = asNum < 1e12 ? Math.floor(asNum * 1000) : Math.floor(asNum);
    try {
      return new Date(ms).toISOString();
    } catch {
      return str;
    }
  }
  const parsed = Date.parse(str);
  if (Number.isFinite(parsed) && parsed > 0) {
    try {
      return new Date(parsed).toISOString();
    } catch {
      return str;
    }
  }
  return str.replace(/\s+/g, '_');
}

/**
 * Generates a deterministic deduplication key formatted with strict Paper/Live isolation:
 *   `${MODE}:${SYMBOL}:${ALERT_TYPE}_${DIRECTION}:${BAR_CLOSE_TIME_OR_ID}`
 * e.g. `PAPER:BTCUSD:SIGNAL_SHORT:2026-12-28T12:25:00.000Z` or `LIVE:BTCUSD:EXECUTION_FILL_LONG:ord_123`.
 */
export function buildVoiceAlertDedupeKey(params: VoiceAlertDedupeKeyParams): string {
  const mode = readActiveVoiceTradingMode(params.mode);
  const rawSym = String(params.symbol || 'GLOBAL').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  const cleanSym =
    !rawSym || rawSym === 'GLOBAL'
      ? 'GLOBAL'
      : rawSym.startsWith('C-') || rawSym.startsWith('P-')
      ? rawSym
      : rawSym.endsWith('USDT')
      ? rawSym.slice(0, -1)
      : rawSym;

  const cleanType = String(params.alertType || 'ALERT')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  const rawDir = String(params.direction || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '');
  const normalizedDir =
    rawDir === 'BUY' || rawDir === 'BULL' || rawDir === 'BULLISH'
      ? 'LONG'
      : rawDir === 'SELL' || rawDir === 'BEAR' || rawDir === 'BEARISH'
      ? 'SHORT'
      : rawDir;

  const typeToken =
    normalizedDir && normalizedDir !== 'NEUTRAL' && !cleanType.endsWith(`_${normalizedDir}`)
      ? `${cleanType}_${normalizedDir}`
      : cleanType;

  const orderToken = params.orderId !== null && params.orderId !== undefined ? String(params.orderId).trim() : '';
  const barToken = normalizeBarCloseTimeToken(params.barCloseTime);
  const sigToken = params.signalId !== null && params.signalId !== undefined ? String(params.signalId).trim() : '';
  const evToken = params.eventId !== null && params.eventId !== undefined ? String(params.eventId).trim() : '';

  const identity = orderToken || barToken || sigToken || evToken || 'STATIC';
  return `${mode}:${cleanSym}:${typeToken}:${identity}`;
}

/**
 * Deduplication cache keyed by mode-isolated normalized message text (`text:MODE:...`)
 * and optional unique `eventKey` (`event:...`) mapped to last spoken timestamp (ms).
 */
export const recentlySpokenMap = new Map<string, number>();

/**
 * Persistent Set + sessionStorage/localStorage deduplication registry capped at the
 * latest 100 spoken keys so polling refreshes, React re-renders, or state syncs never replay alerts.
 */
export const announcedEventIds = new Set<string>();
let lastHydratedStorageRef: Storage | null = null;

function enforceAnnouncedKeyCap(): void {
  while (announcedEventIds.size > MAX_ANNOUNCED_VOICE_KEYS) {
    const oldest = announcedEventIds.values().next().value;
    if (oldest === undefined) break;
    announcedEventIds.delete(oldest);
    recentlySpokenMap.delete(`event:${oldest}`);
  }
}

function hydrateAnnouncedEventIds(): void {
  if (typeof window === 'undefined') return;
  const activeStorage = window.localStorage || window.sessionStorage || null;
  if (activeStorage && lastHydratedStorageRef === activeStorage) return;
  if (lastHydratedStorageRef && activeStorage && lastHydratedStorageRef !== activeStorage) {
    // Storage backend changed (e.g. test harness swap) -> re-sync cleanly
    announcedEventIds.clear();
    recentlySpokenMap.clear();
  }
  lastHydratedStorageRef = activeStorage;

  const merged: string[] = [];
  for (const storage of [window.localStorage, window.sessionStorage]) {
    if (!storage) continue;
    try {
      const raw = storage.getItem(ANNOUNCED_VOICE_EVENTS_STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const id of parsed) {
          if (typeof id === 'string' && id.trim() && !merged.includes(id.trim())) {
            merged.push(id.trim());
          }
        }
      }
    } catch {
      // Ignore storage access errors in private browsing
    }
  }
  for (const id of merged.slice(-MAX_ANNOUNCED_VOICE_KEYS)) {
    announcedEventIds.add(id);
  }
  enforceAnnouncedKeyCap();
}

function persistAnnouncedEventIds(): void {
  if (typeof window === 'undefined') return;
  enforceAnnouncedKeyCap();
  const latest = Array.from(announcedEventIds).slice(-MAX_ANNOUNCED_VOICE_KEYS);
  const serialized = JSON.stringify(latest);
  try {
    window.sessionStorage?.setItem(ANNOUNCED_VOICE_EVENTS_STORAGE_KEY, serialized);
  } catch {
    // Ignore storage quota errors
  }
  try {
    window.localStorage?.setItem(ANNOUNCED_VOICE_EVENTS_STORAGE_KEY, serialized);
  } catch {
    // Ignore storage quota errors
  }
}

export function getAnnouncedVoiceKeysSnapshot(): string[] {
  hydrateAnnouncedEventIds();
  return Array.from(announcedEventIds);
}

export function resetVoiceAlertDedupeState(): void {
  announcedEventIds.clear();
  recentlySpokenMap.clear();
  lastHydratedStorageRef = null;
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage?.removeItem(ANNOUNCED_VOICE_EVENTS_STORAGE_KEY);
    } catch {}
    try {
      window.localStorage?.removeItem(ANNOUNCED_VOICE_EVENTS_STORAGE_KEY);
    } catch {}
  }
}

export function hasAnnouncedVoiceEvent(eventId: string, mode?: 'PAPER' | 'LIVE' | string): boolean {
  hydrateAnnouncedEventIds();
  const rawKey = String(eventId || '').trim();
  if (!rawKey) return false;
  if (announcedEventIds.has(rawKey) || recentlySpokenMap.has(`event:${rawKey}`)) {
    return true;
  }
  if (!/^(?:PAPER|LIVE):/i.test(rawKey) && mode) {
    const modeScoped = `${readActiveVoiceTradingMode(mode)}:${rawKey}`;
    return announcedEventIds.has(modeScoped) || recentlySpokenMap.has(`event:${modeScoped}`);
  }
  return false;
}

export function markVoiceEventAnnounced(eventId: string, mode?: 'PAPER' | 'LIVE' | string): void {
  hydrateAnnouncedEventIds();
  const rawKey = String(eventId || '').trim();
  if (!rawKey) return;
  const scopedKey =
    mode && !/^(?:PAPER|LIVE):/i.test(rawKey) ? `${readActiveVoiceTradingMode(mode)}:${rawKey}` : rawKey;
  if (announcedEventIds.has(scopedKey)) {
    announcedEventIds.delete(scopedKey);
  }
  announcedEventIds.add(scopedKey);
  recentlySpokenMap.set(`event:${scopedKey}`, Date.now());
  persistAnnouncedEventIds();
}

/**
 * Seeds existing historical audit-log and fill IDs on first mount so page reloads
 * never replay past trades.
 */
export function seedAnnouncedVoiceEvents(eventIds: string[], mode?: 'PAPER' | 'LIVE' | string): void {
  hydrateAnnouncedEventIds();
  let mutated = false;
  const activeMode = mode ? readActiveVoiceTradingMode(mode) : null;
  for (const rawId of eventIds) {
    const key = String(rawId || '').trim();
    if (!key) continue;
    const scopedKey =
      activeMode && !/^(?:PAPER|LIVE):/i.test(key) ? `${activeMode}:${key}` : key;
    if (!announcedEventIds.has(scopedKey)) {
      announcedEventIds.add(scopedKey);
      recentlySpokenMap.set(`event:${scopedKey}`, Date.now());
      mutated = true;
    }
  }
  if (mutated) {
    persistAnnouncedEventIds();
  }
}

const NATURAL_ENGLISH_TOKENS = [
  'natural',
  'female',
  'woman',
  'aria',
  'jenny',
  'samantha',
  'zira',
  'heera',
  'neerja',
  'raveena',
  'google',
];

/**
 * Strong references to active SpeechSynthesisUtterance instances until onend/onerror
 * so Chromium garbage collection never cancels speech mid-sentence.
 */
export const activeUtterances = new Set<SpeechSynthesisUtterance>();

const speechQueue: QueuedVoiceItem[] = [];
let isProcessingQueue = false;
let currentSpeakingMeta: { textLower: string; eventKey: string; token: number } | null = null;
let cachedResolvedVoice: SpeechSynthesisVoice | null = null;
let voicesChangedBound = false;
let autoplayUnlockBound = false;
let autoplayUnlocked = false;
let activeUtteranceToken = 0;

function normalizeLang(lang?: string): string {
  return (lang || '').replace('_', '-').toLowerCase();
}

function isPreferredEnglishLocale(lang?: string): boolean {
  const norm = normalizeLang(lang);
  return norm.startsWith('en-in') || norm.startsWith('en-us');
}

function isTargetEnglishLocale(lang?: string): boolean {
  const norm = normalizeLang(lang);
  return norm.startsWith('en-in') || norm.startsWith('en-us') || norm.startsWith('en-gb');
}

function isAnyEnglish(lang?: string): boolean {
  return normalizeLang(lang).startsWith('en');
}

function readInitialVoiceEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(VOICE_ENABLED_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== 'false' && raw !== '0';
  } catch {
    return true;
  }
}

let voiceAlertsEnabledMemory = readInitialVoiceEnabled();
let selectedVoiceUriMemory: string | null = null;

export function setVoiceAlertsEnabledMemory(enabled: boolean): void {
  voiceAlertsEnabledMemory = Boolean(enabled);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOICE_ENABLED_STORAGE_KEY, voiceAlertsEnabledMemory ? 'true' : 'false');
  } catch {
    // Ignore storage quota errors
  }
}

export function isVoiceAlertsEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  if (isGlobalAudioMuted()) return false;
  return voiceAlertsEnabledMemory;
}

export function persistSelectedVoiceUri(voice: SpeechSynthesisVoice | null): void {
  if (!voice?.voiceURI) return;
  selectedVoiceUriMemory = voice.voiceURI;
}

/**
 * Resolves an explicit English-only voice (`en-IN` or `en-US` prioritized, natural voices first).
 */
export function resolvePreferredEnglishVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (!Array.isArray(voices) || voices.length === 0) return null;

  const byName = (v: SpeechSynthesisVoice) => (v.name || '').toLowerCase();

  // Tier 1: High-clarity en-IN / en-US voices
  const tier1 =
    voices.find((v) => normalizeLang(v.lang).startsWith('en-in') && NATURAL_ENGLISH_TOKENS.some((t) => byName(v).includes(t))) ||
    voices.find((v) => byName(v).includes('google us english')) ||
    voices.find((v) => byName(v).includes('microsoft aria online')) ||
    voices.find((v) => byName(v).includes('microsoft jenny online')) ||
    voices.find((v) => byName(v).includes('microsoft neerja')) ||
    voices.find((v) => byName(v).includes('microsoft heera')) ||
    voices.find((v) => byName(v).includes('microsoft zira'));
  if (tier1) return tier1;

  // Tier 2: Any en-IN or en-US voice
  const tier2 =
    voices.find((v) => normalizeLang(v.lang).startsWith('en-in')) ||
    voices.find((v) => normalizeLang(v.lang).startsWith('en-us'));
  if (tier2) return tier2;

  // Tier 3: Natural en-GB / en voice
  const tier3 =
    voices.find((v) => byName(v).includes('google uk english female')) ||
    voices.find((v) => isAnyEnglish(v.lang) && NATURAL_ENGLISH_TOKENS.some((t) => byName(v).includes(t)));
  if (tier3) return tier3;

  // Tier 4: Previously selected voice URI in memory if valid English
  if (selectedVoiceUriMemory) {
    const savedMatch = voices.find((v) => v.voiceURI === selectedVoiceUriMemory && isAnyEnglish(v.lang));
    if (savedMatch) return savedMatch;
  }

  return (
    voices.find((v) => isPreferredEnglishLocale(v.lang)) ||
    voices.find((v) => isTargetEnglishLocale(v.lang)) ||
    voices.find((v) => isAnyEnglish(v.lang)) ||
    null
  );
}

function bindVoicesChangedListener(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !window.speechSynthesis) {
    return null;
  }

  const synth = window.speechSynthesis;
  const refreshVoice = () => {
    try {
      const voices = synth.getVoices();
      const resolved = resolvePreferredEnglishVoice(voices);
      if (resolved) {
        cachedResolvedVoice = resolved;
        persistSelectedVoiceUri(resolved);
      }
      return resolved;
    } catch {
      return cachedResolvedVoice;
    }
  };

  if (!voicesChangedBound) {
    voicesChangedBound = true;
    try {
      synth.addEventListener?.('voiceschanged', refreshVoice);
      const prevOnVoicesChanged = synth.onvoiceschanged;
      synth.onvoiceschanged = (ev) => {
        refreshVoice();
        if (typeof prevOnVoicesChanged === 'function') {
          prevOnVoicesChanged.call(synth, ev);
        }
      };
    } catch {}
  }

  return refreshVoice();
}

/**
 * Registers a one-time global `pointerdown` / `keydown` listener on `window`
 * that silently warms up `window.speechSynthesis` on the user's first interaction
 * anywhere in the app so Chrome autoplay blocks never silence automated trade alerts.
 */
export function ensureVoiceAutoplayUnlock(): void {
  if (typeof window === 'undefined' || autoplayUnlockBound || autoplayUnlocked) return;
  if (!('speechSynthesis' in window) || !window.speechSynthesis) return;

  autoplayUnlockBound = true;
  bindVoicesChangedListener();

  const cleanup = () => {
    window.removeEventListener('pointerdown', handleFirstUserGesture, true);
    window.removeEventListener('keydown', handleFirstUserGesture, true);
    window.removeEventListener('touchstart', handleFirstUserGesture, true);
  };

  function handleFirstUserGesture() {
    if (autoplayUnlocked) {
      cleanup();
      return;
    }
    autoplayUnlocked = true;
    cleanup();

    try {
      const synth = window.speechSynthesis;
      bindVoicesChangedListener();
      if (synth.paused) {
        synth.resume();
      }

      if (!synth.speaking && !synth.pending) {
        const warmup = new SpeechSynthesisUtterance('');
        const voice = cachedResolvedVoice || resolvePreferredEnglishVoice(synth.getVoices());
        if (voice) {
          warmup.voice = voice;
          warmup.lang = voice.lang || 'en-US';
        } else {
          warmup.lang = 'en-US';
        }
        warmup.volume = 0;
        warmup.rate = DEFAULT_VOICE_CADENCE.rate;
        warmup.pitch = DEFAULT_VOICE_CADENCE.pitch;

        activeUtterances.add(warmup);
        const release = () => {
          activeUtterances.delete(warmup);
        };
        warmup.onend = release;
        warmup.onerror = release;

        synth.speak(warmup);
      }
    } catch {
      // Non-fatal in headless or restricted environments
    }
  }

  window.addEventListener('pointerdown', handleFirstUserGesture, { once: true, capture: true });
  window.addEventListener('keydown', handleFirstUserGesture, { once: true, capture: true });
  window.addEventListener('touchstart', handleFirstUserGesture, { once: true, capture: true });
}

if (typeof window !== 'undefined') {
  hydrateAnnouncedEventIds();
  ensureVoiceAutoplayUnlock();
}

export function clearVoiceAlertQueue(): void {
  activeUtteranceToken += 1;
  speechQueue.length = 0;
  isProcessingQueue = false;
  currentSpeakingMeta = null;
  activeUtterances.clear();
  if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
    } catch {}
  }
}

function pumpVoiceQueue(forceCancelActive = false): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !window.speechSynthesis) {
    speechQueue.length = 0;
    isProcessingQueue = false;
    currentSpeakingMeta = null;
    return;
  }

  if (isProcessingQueue && !forceCancelActive) return;
  const nextItem = speechQueue.shift();
  if (!nextItem) return;

  isProcessingQueue = true;
  const { text, options } = nextItem;

  try {
    ensureVoiceAutoplayUnlock();
    const synth = window.speechSynthesis;
    const myToken = ++activeUtteranceToken;

    const wasActiveSpeech = Boolean(
      (options.urgent || forceCancelActive) && (synth.speaking || synth.pending)
    );
    if (wasActiveSpeech) {
      synth.cancel();
    }
    synth.resume?.();

    currentSpeakingMeta = {
      textLower: text.toLowerCase(),
      eventKey: options.eventKey ? String(options.eventKey).trim() : '',
      token: myToken,
    };

    const utterance = new SpeechSynthesisUtterance(text);
    const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
    const voice = resolvePreferredEnglishVoice(voices) || cachedResolvedVoice || bindVoicesChangedListener();

    if (voice) {
      cachedResolvedVoice = voice;
      utterance.voice = voice;
      utterance.lang = voice.lang || 'en-US';
      persistSelectedVoiceUri(voice);
    } else {
      utterance.lang = 'en-US';
    }

    utterance.volume = options.volume ?? DEFAULT_VOICE_CADENCE.volume;
    utterance.rate = options.rate ?? DEFAULT_VOICE_CADENCE.rate;
    utterance.pitch = options.pitch ?? DEFAULT_VOICE_CADENCE.pitch;

    activeUtterances.add(utterance);

    let finished = false;
    let safetyTimer: ReturnType<typeof setTimeout> | null = null;

    const handleDone = (invokeCallback: boolean) => {
      if (safetyTimer) {
        clearTimeout(safetyTimer);
        safetyTimer = null;
      }
      activeUtterances.delete(utterance);
      if (finished) return;
      finished = true;
      if (currentSpeakingMeta?.token === myToken) {
        currentSpeakingMeta = null;
      }
      isProcessingQueue = false;
      if (invokeCallback && myToken === activeUtteranceToken) {
        options.onEnd?.();
      }
      if (speechQueue.length > 0) {
        setTimeout(() => pumpVoiceQueue(false), 120);
      }
    };

    // Guard against Chromium hanging onend on rapid queued utterances
    safetyTimer = setTimeout(() => handleDone(true), 12_000);

    utterance.onend = () => handleDone(true);
    utterance.onerror = (ev) => {
      const canceled = ev?.error === 'canceled' || ev?.error === 'interrupted';
      handleDone(!canceled);
    };

    if (wasActiveSpeech) {
      // Chromium cancels newly queued utterances if speak() runs in the same tick as cancel()
      setTimeout(() => {
        if (myToken !== activeUtteranceToken || finished) return;
        try {
          synth.resume?.();
          synth.speak(utterance);
        } catch {
          handleDone(false);
        }
      }, 45);
    } else {
      synth.speak(utterance);
    }
  } catch (err) {
    console.warn('[VoiceAlert] SpeechSynthesis error:', err);
    isProcessingQueue = false;
    currentSpeakingMeta = null;
    if (speechQueue.length > 0) {
      setTimeout(() => pumpVoiceQueue(false), 150);
    }
  }
}

/**
 * Chrome-safe, English-only Web Speech API broadcaster with:
 * - Persistent sessionStorage + localStorage deduplication by mode-isolated `eventKey` (capped to 100 keys)
 * - 60s mode-isolated identical-text cooldown (unless `bypassCooldown`)
 * - Queue hygiene canceling stale/duplicate queued utterances before high-priority speech
 * - Strict `Test Voice` manual bypass (`force: true, bypassCooldown: true, urgent: true`)
 */
export function speakVoiceAlert(
  text: string,
  eventKeyOrOptions?: string | VoiceAlertOptions,
  maybeOptions?: VoiceAlertOptions
): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !window.speechSynthesis) {
    return false;
  }

  hydrateAnnouncedEventIds();

  const options: VoiceAlertOptions =
    typeof eventKeyOrOptions === 'string'
      ? { ...(maybeOptions || {}), eventKey: eventKeyOrOptions }
      : (eventKeyOrOptions || maybeOptions || {});

  const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleanText) return false;
  if (!options.force && !isVoiceAlertsEnabled()) return false;

  const now = Date.now();
  const activeMode = readActiveVoiceTradingMode(options.mode);
  const textLower = cleanText.toLowerCase();
  const normalizedTextKey = `text:${activeMode}:${textLower}`;
  const rawEventKey = options.eventKey ? String(options.eventKey).trim() : '';
  const scopedEventKey =
    rawEventKey && !/^(?:PAPER|LIVE):/i.test(rawEventKey)
      ? `${activeMode}:${rawEventKey}`
      : rawEventKey;

  if (!options.bypassCooldown) {
    if (scopedEventKey && hasAnnouncedVoiceEvent(scopedEventKey, activeMode)) {
      return false;
    }
    const lastSpokenAt = recentlySpokenMap.get(normalizedTextKey);
    if (lastSpokenAt !== undefined && now - lastSpokenAt < VOICE_DEDUPE_COOLDOWN_MS) {
      return false;
    }
    if (
      currentSpeakingMeta &&
      (currentSpeakingMeta.textLower === textLower ||
        (scopedEventKey && currentSpeakingMeta.eventKey === scopedEventKey))
    ) {
      return false;
    }
    if (
      !shouldDispatchVoiceAlert({
        text: cleanText,
        eventKey: scopedEventKey || undefined,
        mode: activeMode,
        force: options.force,
        bypassCooldown: options.bypassCooldown,
        nowMs: now,
      })
    ) {
      return false;
    }
  }

  for (const [k, ts] of recentlySpokenMap.entries()) {
    if (k.startsWith('text:') && now - ts >= VOICE_DEDUPE_COOLDOWN_MS) {
      recentlySpokenMap.delete(k);
    }
  }

  recentlySpokenMap.set(normalizedTextKey, now);
  if (scopedEventKey) {
    markVoiceEventAnnounced(scopedEventKey, activeMode);
  }

  // Queue hygiene: strip any older duplicate queued items before enqueuing
  let removedDuplicateFromQueue = false;
  for (let i = speechQueue.length - 1; i >= 0; i -= 1) {
    const queued = speechQueue[i];
    const qKey = queued.options.eventKey ? String(queued.options.eventKey).trim() : '';
    if (queued.text.toLowerCase() === textLower || (scopedEventKey && qKey === scopedEventKey)) {
      speechQueue.splice(i, 1);
      removedDuplicateFromQueue = true;
    }
  }

  const synth = window.speechSynthesis;
  const shouldCancelBeforeHighPriority = Boolean(
    options.urgent && (removedDuplicateFromQueue || options.bypassCooldown || synth.speaking || synth.pending)
  );
  if (shouldCancelBeforeHighPriority) {
    try {
      synth.cancel();
    } catch {}
  }

  if (options.urgent) {
    if (options.bypassCooldown) {
      speechQueue.length = 0;
    }
    isProcessingQueue = false;
    speechQueue.unshift({
      text: cleanText,
      options: { ...options, mode: activeMode, eventKey: scopedEventKey || options.eventKey },
    });
    pumpVoiceQueue(shouldCancelBeforeHighPriority);
  } else {
    if (speechQueue.length >= 6) {
      speechQueue.shift();
    }
    speechQueue.push({
      text: cleanText,
      options: { ...options, mode: activeMode, eventKey: scopedEventKey || options.eventKey },
    });
    pumpVoiceQueue(removedDuplicateFromQueue);
  }

  return true;
}

export function announceVoiceActivated(): boolean {
  autoplayUnlocked = true;
  return speakVoiceAlert(VOICE_ACTIVATED_PHRASE, { force: true, bypassCooldown: true, urgent: true });
}

export function announceTestVoice(): boolean {
  autoplayUnlocked = true;
  return speakVoiceAlert(
    'DeltaAI English voice alerts active. Order execution, stop loss, profit booking, and Profit Ladder notifications are online.',
    { force: true, bypassCooldown: true, urgent: true }
  );
}

export function formatVoiceSymbol(symbol: string): string {
  const raw = String(symbol || 'BTCUSD')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (raw.endsWith('USDT')) return raw.slice(0, -1);
  if (raw.endsWith('USD')) return raw;
  return raw || 'BTCUSD';
}

export function formatVoicePrice(price?: number): string {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return '0';
  if (price >= 100) return Math.round(price).toLocaleString('en-US');
  if (price >= 1) {
    return Number(price.toFixed(2)).toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    });
  }
  return Number(price.toFixed(4)).toString();
}

function formatVoiceUsd(usd: number): string {
  const abs = Math.abs(Number(usd || 0));
  if (!Number.isFinite(abs)) return '0';
  return abs >= 10 ? abs.toFixed(2).replace(/\.00$/, '') : abs.toFixed(2);
}

/**
 * 1. Order Execution (Entry Filled)
 * "Order executed. [PAIR] [LONG/SHORT], [QTY] contracts at [PRICE]."
 */
export function announceOrderExecuted(params: {
  eventId: string;
  pair: string;
  side: 'LONG' | 'SHORT' | string;
  qty: number;
  price: number;
  mode?: 'PAPER' | 'LIVE' | string;
}): boolean {
  const pair = formatVoiceSymbol(params.pair);
  const sideLabel = String(params.side || 'LONG').toUpperCase() === 'SHORT' ? 'Short' : 'Long';
  const qty = Math.max(1, Math.round(Math.abs(Number(params.qty || 1))));
  const priceStr = formatVoicePrice(params.price);
  const dedupeKey = /^(?:PAPER|LIVE):/i.test(params.eventId)
    ? params.eventId
    : buildVoiceAlertDedupeKey({
        mode: params.mode,
        symbol: pair,
        alertType: 'EXECUTION_FILL',
        direction: sideLabel.toUpperCase(),
        orderId: params.eventId,
      });
  return speakVoiceAlert(
    `Order executed. ${pair} ${sideLabel}, ${qty} contracts at ${priceStr}.`,
    { eventKey: dedupeKey, mode: params.mode, urgent: true }
  );
}

/**
 * 2. Stop-Loss Hit
 * "Stop loss hit on [PAIR]. Net loss [USD] dollars."
 */
export function announceStopLossHit(params: {
  eventId: string;
  pair: string;
  lossUsd: number;
  mode?: 'PAPER' | 'LIVE' | string;
}): boolean {
  const pair = formatVoiceSymbol(params.pair);
  const lossStr = formatVoiceUsd(params.lossUsd);
  const dedupeKey = /^(?:PAPER|LIVE):/i.test(params.eventId)
    ? params.eventId
    : buildVoiceAlertDedupeKey({
        mode: params.mode,
        symbol: pair,
        alertType: 'SL_HIT',
        orderId: params.eventId,
      });
  return speakVoiceAlert(
    `Stop loss hit on ${pair}. Net loss ${lossStr} dollars.`,
    { eventKey: dedupeKey, mode: params.mode, urgent: true }
  );
}

/**
 * 3. Full Profit Booked
 * "Profit booked on [PAIR]. Net profit [USD] dollars."
 */
export function announceProfitBooked(params: {
  eventId: string;
  pair: string;
  profitUsd: number;
  mode?: 'PAPER' | 'LIVE' | string;
}): boolean {
  const pair = formatVoiceSymbol(params.pair);
  const profitStr = formatVoiceUsd(params.profitUsd);
  const dedupeKey = /^(?:PAPER|LIVE):/i.test(params.eventId)
    ? params.eventId
    : buildVoiceAlertDedupeKey({
        mode: params.mode,
        symbol: pair,
        alertType: 'PROFIT_BOOKED',
        orderId: params.eventId,
      });
  return speakVoiceAlert(
    `Profit booked on ${pair}. Net profit ${profitStr} dollars.`,
    { eventKey: dedupeKey, mode: params.mode }
  );
}

/**
 * 4. Partial Profit Booked
 * "Partial profit booked on [PAIR] at [STAGE]. Realized [USD] dollars."
 */
export function announcePartialProfitBooked(params: {
  eventId: string;
  pair: string;
  stage: string;
  profitUsd: number;
  mode?: 'PAPER' | 'LIVE' | string;
}): boolean {
  const pair = formatVoiceSymbol(params.pair);
  const stage = String(params.stage || 'TP1').trim();
  const profitStr = formatVoiceUsd(params.profitUsd);
  const dedupeKey = /^(?:PAPER|LIVE):/i.test(params.eventId)
    ? params.eventId
    : buildVoiceAlertDedupeKey({
        mode: params.mode,
        symbol: pair,
        alertType: `PARTIAL_PROFIT_${stage.toUpperCase()}`,
        orderId: params.eventId,
      });
  return speakVoiceAlert(
    `Partial profit booked on ${pair} at ${stage}. Realized ${profitStr} dollars.`,
    { eventKey: dedupeKey, mode: params.mode }
  );
}

/**
 * 5. 4-Stage Profit Ladder / Auto-Hedge Update
 * "Ladder stage update on [PAIR]. Step [01/02/03/04] active, stop loss moved to [NEW_SL]."
 */
export function announceLadderStageUpdate(params: {
  eventId: string;
  pair: string;
  stepLabel: string;
  newStopLoss: number;
  mode?: 'PAPER' | 'LIVE' | string;
}): boolean {
  const pair = formatVoiceSymbol(params.pair);
  const slStr = formatVoicePrice(params.newStopLoss);
  const dedupeKey = /^(?:PAPER|LIVE):/i.test(params.eventId)
    ? params.eventId
    : buildVoiceAlertDedupeKey({
        mode: params.mode,
        symbol: pair,
        alertType: 'LADDER_UPDATE',
        orderId: params.eventId,
      });
  return speakVoiceAlert(
    `Ladder stage update on ${pair}. ${params.stepLabel} active, stop loss moved to ${slStr}.`,
    { eventKey: dedupeKey, mode: params.mode }
  );
}

/**
 * 6. Options 0.50 Delta Auto-Roll Executed
 * "Options delta roll executed on [PAIR]."
 */
export function announceOptionsDeltaRoll(params: {
  eventId: string;
  pair: string;
  mode?: 'PAPER' | 'LIVE' | string;
}): boolean {
  const pair = formatVoiceSymbol(params.pair);
  const dedupeKey = /^(?:PAPER|LIVE):/i.test(params.eventId)
    ? params.eventId
    : buildVoiceAlertDedupeKey({
        mode: params.mode,
        symbol: pair,
        alertType: 'OPTIONS_DELTA_ROLL',
        orderId: params.eventId,
      });
  return speakVoiceAlert(`Options delta roll executed on ${pair}.`, {
    eventKey: dedupeKey,
    mode: params.mode,
    urgent: true,
  });
}

