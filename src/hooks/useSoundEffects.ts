import { useState, useCallback, useEffect } from 'react';

export const GLOBAL_AUDIO_MUTE_STORAGE_KEY = 'delta_global_audio_muted';
export const GLOBAL_AUDIO_MUTE_EVENT = 'delta-global-audio-mute-changed';

let globalAudioMutedState = false;
let sharedAudioContext: AudioContext | null = null;
let audioUnlockBound = false;

export function isGlobalAudioMuted(): boolean {
  return globalAudioMutedState;
}

export function setGlobalAudioMuted(isMuted: boolean): void {
  globalAudioMutedState = Boolean(isMuted);
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent(GLOBAL_AUDIO_MUTE_EVENT, { detail: { muted: globalAudioMutedState } })
    );
  } catch {}
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (window.AudioContext || (window as any).webkitAudioContext || null) as
    | typeof AudioContext
    | null;
}

export function getSharedAudioContext(): AudioContext | null {
  const AudioCtx = getAudioContextConstructor();
  if (!AudioCtx) return null;
  if (sharedAudioContext && sharedAudioContext.state !== 'closed') {
    return sharedAudioContext;
  }
  try {
    sharedAudioContext = new AudioCtx();
    return sharedAudioContext;
  } catch {
    return null;
  }
}

export function unlockSharedAudioContext(): AudioContext | null {
  const ctx = getSharedAudioContext();
  if (!ctx) return null;
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    if (ctx.state === 'running') {
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(0);
    }
  } catch {
    // Ignore autoplay restriction errors outside user gestures
  }
  return ctx;
}

export function ensureAudioContextUnlocked(): void {
  if (typeof window === 'undefined' || audioUnlockBound) return;
  audioUnlockBound = true;

  const cleanup = () => {
    window.removeEventListener('pointerdown', handleGesture, true);
    window.removeEventListener('keydown', handleGesture, true);
    window.removeEventListener('touchstart', handleGesture, true);
  };

  function handleGesture() {
    const ctx = unlockSharedAudioContext();
    if (ctx && ctx.state === 'running') {
      cleanup();
    }
  }

  window.addEventListener('pointerdown', handleGesture, { capture: true, passive: true });
  window.addEventListener('keydown', handleGesture, { capture: true, passive: true });
  window.addEventListener('touchstart', handleGesture, { capture: true, passive: true });
}

if (typeof window !== 'undefined') {
  ensureAudioContextUnlocked();
}

export function useSoundEffects(externalMuted = false) {
  const [muted, setMuted] = useState(false);
  const [globalMuted, setGlobalMutedState] = useState<boolean>(() => isGlobalAudioMuted());

  useEffect(() => {
    ensureAudioContextUnlocked();
    const syncMute = () => setGlobalMutedState(isGlobalAudioMuted());
    window.addEventListener(GLOBAL_AUDIO_MUTE_EVENT, syncMute);
    return () => {
      window.removeEventListener(GLOBAL_AUDIO_MUTE_EVENT, syncMute);
    };
  }, []);

  const effectiveMuted = muted || externalMuted || globalMuted;

  const playRawTone = useCallback(
    (freq: number, type: OscillatorType, duration: number, gainValue = 0.08) => {
      if (typeof window === 'undefined') return;
      try {
        const ctx = getSharedAudioContext();
        if (!ctx) return;

        const scheduleOsc = () => {
          try {
            if (ctx.state === 'closed') return;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            const startTime = ctx.currentTime;

            osc.type = type;
            osc.frequency.setValueAtTime(freq, startTime);

            gain.gain.setValueAtTime(gainValue, startTime);
            gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

            osc.connect(gain);
            gain.connect(ctx.destination);

            osc.start(startTime);
            osc.stop(startTime + duration);
            osc.onended = () => {
              try {
                osc.disconnect();
                gain.disconnect();
              } catch {}
            };
          } catch {
            // Audio autoplay policy gracefully handled
          }
        };

        if (ctx.state === 'suspended') {
          void ctx
            .resume()
            .then(() => {
              if (ctx.state === 'running') {
                scheduleOsc();
              }
            })
            .catch(() => {});
          return;
        }

        scheduleOsc();
      } catch {
        // Audio autoplay policy gracefully handled
      }
    },
    []
  );

  const playTone = useCallback(
    (freq: number, type: OscillatorType, duration: number, gainValue = 0.08) => {
      if (effectiveMuted) return;
      playRawTone(freq, type, duration, gainValue);
    },
    [effectiveMuted, playRawTone]
  );

  const playTradeFill = useCallback(() => {
    // 2-tone pleasant chord
    playTone(587.33, 'sine', 0.12, 0.08); // D5
    setTimeout(() => playTone(880, 'sine', 0.18, 0.06), 70); // A5
  }, [playTone]);

  const playAlert = useCallback(() => {
    playTone(440, 'triangle', 0.15, 0.09);
    setTimeout(() => playTone(440, 'triangle', 0.15, 0.09), 160);
  }, [playTone]);

  const playKillSwitch = useCallback(() => {
    playTone(220, 'sawtooth', 0.35, 0.12);
  }, [playTone]);

  const playFlashBeep = useCallback(() => {
    // Subtle, clean institutional acoustic tick
    playTone(784, 'sine', 0.08, 0.04);
  }, [playTone]);

  const playVolatilitySpike = useCallback(() => {
    // High-priority 3-pulse rising frequency volatility spike alarm
    playTone(523.25, 'sawtooth', 0.11, 0.09); // C5
    setTimeout(() => playTone(659.25, 'sawtooth', 0.11, 0.09), 120); // E5
    setTimeout(() => playTone(987.77, 'triangle', 0.22, 0.11), 240); // B5
  }, [playTone]);

  const playVolatilityBreachChime = useCallback(() => {
    // Dedicated crystal bell chime for Volatility Breach alerts (independent of global mute)
    playRawTone(880, 'sine', 0.22, 0.09); // A5
    setTimeout(() => playRawTone(1174.66, 'sine', 0.24, 0.08), 110); // D6
    setTimeout(() => playRawTone(1567.98, 'triangle', 0.36, 0.07), 220); // G6
  }, [playRawTone]);

  const playGradeASignalAlert = useCallback(() => {
    // Distinct institutional 3-note ascending crystal arpeggio (F#5 -> B5 -> E6 + delicate harmonic shimmer)
    // Intentionally distinct from standard 2-tone D5->A5 trade fill chord
    playTone(739.99, 'triangle', 0.16, 0.075); // F#5
    setTimeout(() => playTone(987.77, 'sine', 0.2, 0.07), 95); // B5
    setTimeout(() => {
      playTone(1318.51, 'sine', 0.32, 0.07); // E6
      playTone(1975.53, 'sine', 0.26, 0.024); // B6 subtle upper shimmer
    }, 190);
  }, [playTone]);

  const previewGradeASignalAlert = useCallback(() => {
    // User-initiated preview chime from the Grade A alert settings popover
    unlockSharedAudioContext();
    playRawTone(739.99, 'triangle', 0.16, 0.075); // F#5
    setTimeout(() => playRawTone(987.77, 'sine', 0.2, 0.07), 95); // B5
    setTimeout(() => {
      playRawTone(1318.51, 'sine', 0.32, 0.07); // E6
      playRawTone(1975.53, 'sine', 0.26, 0.024); // B6 subtle upper shimmer
    }, 190);
  }, [playRawTone]);

  return {
    muted,
    effectiveMuted,
    setMuted,
    playTradeFill,
    playAlert,
    playKillSwitch,
    playFlashBeep,
    playVolatilitySpike,
    playVolatilityBreachChime,
    playGradeASignalAlert,
    previewGradeASignalAlert,
  };
}
