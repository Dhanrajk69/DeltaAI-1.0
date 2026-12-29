import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyNotificationEvent,
  shouldDispatchNotification,
  shouldDispatchVoiceAlert,
  recordTradeLifecycleEvent,
} from '../src/utils/notificationGuard';
import {
  VOICE_ENABLED_STORAGE_KEY,
  ANNOUNCED_VOICE_EVENTS_STORAGE_KEY,
  VOICE_DEDUPE_COOLDOWN_MS,
  MAX_ANNOUNCED_VOICE_KEYS,
  setVoiceAlertsEnabledMemory,
  isVoiceAlertsEnabled,
  buildVoiceAlertDedupeKey,
  speakVoiceAlert,
  announceTestVoice,
  markVoiceEventAnnounced,
  getAnnouncedVoiceKeysSnapshot,
  resetVoiceAlertDedupeState,
  clearVoiceAlertQueue,
} from '../src/utils/voiceAlert';
import {
  MAX_SIGNAL_ANNOUNCEMENTS,
  announceDetailedSignalGlobal,
  clearSignalVoiceRepeats,
} from '../src/hooks/useVoiceAlerts';
import { setGlobalAudioMuted } from '../src/hooks/useSoundEffects';

interface MockSynthControls {
  store: Map<string, string>;
  spokenTexts: string[];
  getSpeakCalls: () => number;
  getCancelCalls: () => number;
  setSpeaking: (val: boolean) => void;
}

function installMockWindow(initialStorage: Record<string, string> = {}): MockSynthControls {
  const store = new Map<string, string>(Object.entries(initialStorage));
  const localStorageMock = {
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, val: string) {
      store.set(key, String(val));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
  const sessionStorageMock = { ...localStorageMock };

  const spokenTexts: string[] = [];
  let cancelCalls = 0;
  let speakingState = false;

  class MockSpeechSynthesisUtterance {
    text: string;
    lang = '';
    voice: any = null;
    volume = 1;
    rate = 1;
    pitch = 1;
    onend: ((ev?: any) => void) | null = null;
    onerror: ((ev?: any) => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }

  (globalThis as any).SpeechSynthesisUtterance = MockSpeechSynthesisUtterance;
  (globalThis as any).window = {
    localStorage: localStorageMock,
    sessionStorage: sessionStorageMock,
    speechSynthesis: {
      get speaking() {
        return speakingState;
      },
      pending: false,
      paused: false,
      getVoices() {
        return [{ name: 'Google US English', lang: 'en-US', voiceURI: 'Google US English' }];
      },
      speak(utterance: any) {
        if (utterance?.text) {
          spokenTexts.push(utterance.text);
        }
        // Complete synchronously in tests unless simulating active playback
        utterance?.onend?.();
      },
      cancel() {
        cancelCalls += 1;
        speakingState = false;
      },
      resume() {},
      addEventListener() {},
      removeEventListener() {},
    },
    dispatchEvent() {
      return true;
    },
    addEventListener() {},
    removeEventListener() {},
  };

  return {
    store,
    spokenTexts,
    getSpeakCalls: () => spokenTexts.length,
    getCancelCalls: () => cancelCalls,
    setSpeaking: (val: boolean) => {
      speakingState = val;
    },
  };
}

test('classifyNotificationEvent allows Auto-Pilot, Maker, Trailing SL, Opposite EMA cross, Options, and Signal alerts while blocking noise', () => {
  const allowedSamples: Array<[string, string, 'INFO' | 'TRADE' | 'RISK' | 'AI']> = [
    [
      'Sniper Maker Limit Filled',
      'LONG 5 BTCUSD @ $85,000 (0.02% maker). Early BE ratchets at +0.65R.',
      'TRADE',
    ],
    [
      'ORDER ENTRY PLACED ($15 Micro) · BTCUSD LONG',
      'LONG 4 cts BTCUSD @ $85,000.00 (Maker Limit) · SL $84,500.00 · TP1 $85,750.00.',
      'TRADE',
    ],
    [
      'Options Auto-Pilot Executed [PAPER]',
      'Iron Condor (4 legs · 2-DTE) opened on BTCUSDT.',
      'AI',
    ],
    [
      'Options Contract Expired & Settled',
      'Iron Condor settled at 12:00 UTC (+₹1,200.00). 1/1 Options Slot unlocked.',
      'INFO',
    ],
    [
      'Trailing Stop Triggered',
      'ETHUSD position closed @ $3,100. Net PnL: $18.40. Daily loss counter unchanged.',
      'TRADE',
    ],
    [
      'EXIT: Opposite EMA 9/21 Cross Below',
      'Closed 5m bar printed opposite EMA 9/21 cross on BTCUSDT.',
      'RISK',
    ],
    [
      'Grade A Setup Ready (3/3 Gates) · BTCUSDT LONG',
      'Closed-candle A LONG setup passed 3/3 Risk Gates (84% conviction).',
      'AI',
    ],
  ];

  for (const [title, message, type] of allowedSamples) {
    const cat = classifyNotificationEvent(title, message, type);
    assert.notEqual(cat, null, `Expected "${title}" to be classified as actionable, got null`);
  }

  const noiseSamples: Array<[string, string, 'INFO' | 'TRADE' | 'RISK' | 'AI']> = [
    ['Cloud Server Synced', 'Heartbeat OK', 'INFO'],
    ['Grade B Setup', 'ETHUSDT LONG 72% conviction', 'AI'],
    ['L3–H3 Chop Zone Guard', 'Chop zone detected — No Trade', 'RISK'],
    ['Auto Pilot Armed', 'Pair BTCUSD armed', 'INFO'],
  ];

  for (const [title, message, type] of noiseSamples) {
    const cat = classifyNotificationEvent(title, message, type);
    assert.equal(cat, null, `Expected noise "${title}" to be blocked`);
  }
});

test('shouldDispatchVoiceAlert allows spoken Auto-Pilot, Options, Signal, and Profit/SL announcements and deduplicates repeats', () => {
  const mock = installMockWindow();
  assert.ok(mock.store);

  const spokenPhrases = [
    'Maker Long executed on BTCUSD at 85,000. Stop loss 84,500. Target 85,750.',
    'Sniper Short executed on ETHUSD at 3,100. Stop loss 3,140. Target 3,020.',
    'Iron Condor executed on Bitcoin. No stop loss. Simultaneous profit target exit armed.',
    'Iron Condor coordinated exit triggered. All legs closed simultaneously.',
    'Options contract expired and settled at 12:00 UTC. Slot unlocked.',
    'Options delta roll executed on BTCUSD.',
    'Opposite EMA 9 21 cross below. Closing long position at market.',
    'Trailing stop triggered. Profit locked.',
    'Signal invalidated. Stop loss level breached. Scanning for next structure.',
    'New Bitcoin long signal identified at 85,000 dollars. Reason: Price reclaimed 120 dollars above 5-minute VWAP.',
    'Grade A Long signal ready on BTCUSD at 85,000.',
  ];

  const baseNow = Date.now() + 1_000_000;
  spokenPhrases.forEach((phrase, idx) => {
    const allowed = shouldDispatchVoiceAlert({
      text: phrase,
      eventKey: `test-voice-${idx}`,
      nowMs: baseNow + idx,
    });
    assert.equal(allowed, true, `Expected voice phrase to dispatch: "${phrase}"`);

    const duplicateBlocked = shouldDispatchVoiceAlert({
      text: phrase,
      eventKey: `test-voice-${idx}`,
      nowMs: baseNow + idx + 1000,
    });
    assert.equal(duplicateBlocked, false, `Expected duplicate voice phrase to be deduped: "${phrase}"`);
  });

  const blockedNoise = shouldDispatchVoiceAlert({
    text: 'Cloud server synced heartbeat ok',
    nowMs: baseNow + 20_000,
  });
  assert.equal(blockedNoise, false);
});

test('shouldDispatchNotification enforces Grade A gate readiness, candle-lock, and trade lifecycle cooldown reset', () => {
  installMockWindow();
  const baseNow = Date.now() + 5_000_000;
  const candleTs = Math.floor(baseNow / 300_000) * 300_000;

  const blockedPartialGates = shouldDispatchNotification({
    title: 'Grade A Setup Ready · SOLUSDT LONG',
    message: '6/7 Risk Gates passed',
    type: 'AI',
    categoryOverride: 'GRADE_A_SETUP',
    symbol: 'SOLUSDT',
    timeframe: '5m',
    direction: 'LONG',
    entryPrice: 180,
    candleOpenTimestamp: candleTs,
    gatesPassedCount: 6,
    totalGates: 7,
    nowMs: baseNow,
  });
  assert.equal(blockedPartialGates.allowed, false);
  assert.equal(blockedPartialGates.reason, 'GATES_NOT_7_OF_7');

  const allowedReady = shouldDispatchNotification({
    title: 'Grade A Setup Ready (3/3 Gates) · SOLUSDT LONG',
    message: 'Closed-candle A LONG setup passed 3/3 Risk Gates (85% conviction).',
    type: 'AI',
    categoryOverride: 'GRADE_A_SETUP',
    symbol: 'SOLUSDT',
    timeframe: '5m',
    direction: 'LONG',
    entryPrice: 180,
    candleOpenTimestamp: candleTs,
    gatesPassedCount: 3,
    totalGates: 3,
    nowMs: baseNow + 10,
  });
  assert.equal(allowedReady.allowed, true);

  // Same candle duplicate is suppressed
  const duplicateCandle = shouldDispatchNotification({
    title: 'Grade A Setup Ready (3/3 Gates) · SOLUSDT LONG',
    message: 'Closed-candle A LONG setup passed 3/3 Risk Gates (85% conviction).',
    type: 'AI',
    categoryOverride: 'GRADE_A_SETUP',
    symbol: 'SOLUSDT',
    timeframe: '5m',
    direction: 'LONG',
    entryPrice: 180,
    candleOpenTimestamp: candleTs,
    gatesPassedCount: 3,
    totalGates: 3,
    nowMs: baseNow + 5000,
  });
  assert.equal(duplicateCandle.allowed, false);

  // Real fill clears 5-minute direction cooldown for symbol
  recordTradeLifecycleEvent('SOLUSDT');
  const nextCandleAllowed = shouldDispatchNotification({
    title: 'Fresh Re-Entry Signal Confirmed · SOLUSDT LONG',
    message: 'Closed-candle A+ LONG setup passed 3/3 Risk Gates (90% conviction).',
    type: 'AI',
    categoryOverride: 'GRADE_A_SETUP',
    symbol: 'SOLUSDT',
    timeframe: '5m',
    direction: 'LONG',
    entryPrice: 184,
    candleOpenTimestamp: candleTs + 300_000,
    gatesPassedCount: 3,
    totalGates: 3,
    nowMs: baseNow + 60_000,
  });
  assert.equal(nextCandleAllowed.allowed, true);
});

test('setVoiceAlertsEnabledMemory persists VOICE_ENABLED_STORAGE_KEY and respects global mute', () => {
  const mock = installMockWindow();
  setGlobalAudioMuted(false);

  setVoiceAlertsEnabledMemory(false);
  assert.equal(mock.store.get(VOICE_ENABLED_STORAGE_KEY), 'false');
  assert.equal(isVoiceAlertsEnabled(), false);

  setVoiceAlertsEnabledMemory(true);
  assert.equal(mock.store.get(VOICE_ENABLED_STORAGE_KEY), 'true');
  assert.equal(isVoiceAlertsEnabled(), true);

  setGlobalAudioMuted(true);
  assert.equal(isVoiceAlertsEnabled(), false);
  setGlobalAudioMuted(false);
});

test('Voice alert system speaks each signal ONLY ONE time across price ticks, polling refreshes, and storage re-hydration', () => {
  const mock = installMockWindow();
  resetVoiceAlertDedupeState();
  clearSignalVoiceRepeats();
  setGlobalAudioMuted(false);
  setVoiceAlertsEnabledMemory(true);

  assert.equal(MAX_SIGNAL_ANNOUNCEMENTS, 1);

  const barIso = '2026-12-28T12:25:00.000Z';
  const expectedKey = buildVoiceAlertDedupeKey({
    mode: 'PAPER',
    symbol: 'BTCUSDT',
    alertType: 'SIGNAL',
    direction: 'SHORT',
    barCloseTime: barIso,
  });
  assert.equal(expectedKey, 'PAPER:BTCUSD:SIGNAL_SHORT:2026-12-28T12:25:00.000Z');

  // Call #1: speaks once
  announceDetailedSignalGlobal({
    mode: 'PAPER',
    symbol: 'BTCUSDT',
    side: 'SHORT',
    entryPrice: 85000,
    stopLoss: 85400,
    tp1: 84200,
    barCloseTime: barIso,
    vwapPrice: 85150,
  });
  assert.equal(mock.getSpeakCalls(), 1);

  // Call #2 & #3: live entry price ticks on the same candle MUST NOT re-speak
  announceDetailedSignalGlobal({
    mode: 'PAPER',
    symbol: 'BTCUSDT',
    side: 'SHORT',
    entryPrice: 85025,
    stopLoss: 85400,
    tp1: 84200,
    barCloseTime: barIso,
    vwapPrice: 85150,
  });
  announceDetailedSignalGlobal({
    mode: 'PAPER',
    symbol: 'BTCUSDT',
    side: 'SHORT',
    entryPrice: 84990,
    stopLoss: 85400,
    tp1: 84200,
    barCloseTime: barIso,
    vwapPrice: 85150,
  });
  assert.equal(mock.getSpeakCalls(), 1);

  // Simulate state sync / React remount re-hydrating from persisted storage
  const persisted = mock.store.get(ANNOUNCED_VOICE_EVENTS_STORAGE_KEY);
  assert.ok(persisted && persisted.includes(expectedKey));
  const mockReload = installMockWindow({
    [ANNOUNCED_VOICE_EVENTS_STORAGE_KEY]: persisted,
    [VOICE_ENABLED_STORAGE_KEY]: 'true',
  });
  announceDetailedSignalGlobal({
    mode: 'PAPER',
    symbol: 'BTCUSDT',
    side: 'SHORT',
    entryPrice: 84995,
    stopLoss: 85400,
    tp1: 84200,
    barCloseTime: barIso,
  });
  assert.equal(mockReload.getSpeakCalls(), 0, 'Reloaded storage should suppress duplicate signal speech');
  clearVoiceAlertQueue();
});

test('Voice deduplication enforces 100-key storage cap, 60s identical-text cooldown, Paper/Live isolation, urgent cancel, and manual Test Voice', () => {
  const mock = installMockWindow();
  resetVoiceAlertDedupeState();
  clearVoiceAlertQueue();
  setGlobalAudioMuted(false);
  setVoiceAlertsEnabledMemory(true);

  assert.equal(MAX_ANNOUNCED_VOICE_KEYS, 100);
  assert.equal(VOICE_DEDUPE_COOLDOWN_MS, 60_000);

  // 1. Insert 130 unique keys -> capped strictly at last 100 keys
  for (let i = 0; i < 130; i += 1) {
    markVoiceEventAnnounced(`PAPER:BTCUSD:SIGNAL_LONG:bar-${i}`);
  }
  const snapshot = getAnnouncedVoiceKeysSnapshot();
  assert.equal(snapshot.length, 100);
  assert.equal(snapshot[0], 'PAPER:BTCUSD:SIGNAL_LONG:bar-30');
  assert.equal(snapshot[99], 'PAPER:BTCUSD:SIGNAL_LONG:bar-129');
  const storedArr = JSON.parse(mock.store.get(ANNOUNCED_VOICE_EVENTS_STORAGE_KEY) || '[]');
  assert.equal(storedArr.length, 100);

  // 2. Identical text back-to-back within 60s is blocked in same mode (PAPER), allowed cleanly in LIVE
  mock.store.set('deltaai_trading_mode', 'PAPER');
  const firstOrder = speakVoiceAlert(
    'Order executed. ETHUSD Long, 3 contracts at 3,100.',
    { mode: 'PAPER', eventKey: buildVoiceAlertDedupeKey({ mode: 'PAPER', symbol: 'ETHUSD', alertType: 'EXECUTION_FILL', direction: 'LONG', orderId: 'ord-1' }) }
  );
  const dupTextWithin60s = speakVoiceAlert(
    'Order executed. ETHUSD Long, 3 contracts at 3,100.',
    { mode: 'PAPER', eventKey: buildVoiceAlertDedupeKey({ mode: 'PAPER', symbol: 'ETHUSD', alertType: 'EXECUTION_FILL', direction: 'LONG', orderId: 'ord-2' }) }
  );
  assert.equal(firstOrder, true);
  assert.equal(dupTextWithin60s, false);

  // Strict Paper/Live isolation: identical alert in LIVE mode is NOT blocked by PAPER mode
  const liveModeSamePhrase = speakVoiceAlert(
    'Order executed. ETHUSD Long, 3 contracts at 3,100.',
    { mode: 'LIVE', eventKey: buildVoiceAlertDedupeKey({ mode: 'LIVE', symbol: 'ETHUSD', alertType: 'EXECUTION_FILL', direction: 'LONG', orderId: 'ord-live-1' }) }
  );
  assert.equal(liveModeSamePhrase, true);

  // 3. Urgent / high-priority alert cancels active speech & manual Test Voice works repeatedly
  mock.setSpeaking(true);
  const test1 = announceTestVoice();
  const test2 = announceTestVoice();
  assert.equal(test1, true);
  assert.equal(test2, true);
  assert.ok(mock.getCancelCalls() >= 2, 'Expected speechSynthesis.cancel() on urgent/manual alerts when active');
  clearVoiceAlertQueue();
});

