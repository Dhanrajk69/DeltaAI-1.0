import type {
  FrontendClientTelemetrySnapshot,
  FrontendIncidentInput,
  HealthScopeMode,
} from '../types/copilotHealth';

const MAX_FRONTEND_INCIDENTS = 60;
const SECRET_PATTERN = /(AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,})/gi;

function scrubText(raw: unknown, maxLen = 280): string {
  const s = String(raw ?? '').replace(SECRET_PATTERN, '[REDACTED]').trim();
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
}

class FrontendHealthTracker {
  private initialized = false;
  private incidents: FrontendIncidentInput[] = [];
  private activeMode: 'LIVE' | 'PAPER' = 'PAPER';
  private clientContext: Partial<FrontendClientTelemetrySnapshot> = {};
  private originalFetch: typeof window.fetch | null = null;
  private lastFlushAtMs = 0;

  public setContext(ctx: {
    activeMode?: 'LIVE' | 'PAPER';
    selectedSymbol?: string;
    displayedMarkPrice?: number | null;
    displayedOpenPositionsCount?: number;
    wsClientStatus?: string | null;
    wsLastTickMs?: number | null;
    wsLastCandleMs?: number | null;
    wsLatencyMs?: number | null;
  }) {
    if (ctx.activeMode === 'LIVE' || ctx.activeMode === 'PAPER') {
      this.activeMode = ctx.activeMode;
    }
    this.clientContext = {
      ...this.clientContext,
      ...ctx,
    };
  }

  public initialize() {
    if (this.initialized || typeof window === 'undefined') return;
    this.initialized = true;

    window.addEventListener('error', (ev: ErrorEvent) => {
      const msg = scrubText(ev?.message || ev?.error?.message || 'Uncaught browser runtime error');
      if (
        !msg ||
        msg.includes('ResizeObserver loop') ||
        msg.includes('cross-origin frame') ||
        msg.includes('Blocked a frame with origin')
      ) {
        return;
      }
      const source = scrubText(
        ev?.filename ? `${ev.filename.split('/').pop()}:${ev.lineno || 0}` : 'window.onerror',
        120
      );
      this.recordIncident({
        fingerprint: `fe-err:${source}:${msg.slice(0, 64)}`,
        category: 'JS_RUNTIME',
        severity: 'HIGH',
        mode: this.activeMode,
        affectedTarget: source || 'Browser Runtime',
        description: `Unhandled JavaScript runtime error: ${msg}`,
        errorDetails: msg,
        occurredAtMs: Date.now(),
        evidence: {
          lineno: ev?.lineno ?? null,
          colno: ev?.colno ?? null,
          activeMode: this.activeMode,
        },
      });
    });

    window.addEventListener('unhandledrejection', (ev: PromiseRejectionEvent) => {
      const reason = ev?.reason;
      const msg = scrubText(
        typeof reason === 'string'
          ? reason
          : reason?.message || JSON.stringify(reason || 'Unhandled promise rejection')
      );
      if (!msg || msg.includes('AbortError') || msg.includes('The user aborted a request')) {
        return;
      }
      this.recordIncident({
        fingerprint: `fe-rej:${msg.slice(0, 72)}`,
        category: 'JS_RUNTIME',
        severity: 'MEDIUM',
        mode: this.activeMode,
        affectedTarget: 'Async Promise Chain',
        description: `Unhandled async promise rejection: ${msg}`,
        errorDetails: msg,
        occurredAtMs: Date.now(),
        evidence: { activeMode: this.activeMode },
      });
    });

    // Passive fetch observer — never blocks or alters responses
    if (typeof window.fetch === 'function' && !this.originalFetch) {
      const rawFetch = window.fetch.bind(window);
      this.originalFetch = rawFetch;
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const urlStr =
          typeof input === 'string'
            ? input
            : input instanceof URL
            ? input.toString()
            : typeof (input as Request)?.url === 'string'
            ? (input as Request).url
            : '';
        const isTrackedApi =
          (urlStr.startsWith('/api/') || urlStr.startsWith('/v2/')) &&
          !urlStr.startsWith('/api/copilot/frontend-incidents');

        const startMs = Date.now();
        try {
          const response = await rawFetch(input, init);
          if (isTrackedApi && (response.status >= 500 || response.status === 429)) {
            const cleanPath = scrubText(urlStr.split('?')[0], 100);
            this.recordIncident({
              fingerprint: `fe-api:${response.status}:${cleanPath}`,
              category: 'API_FAILURE',
              severity: response.status >= 500 ? 'HIGH' : 'MEDIUM',
              mode: this.activeMode,
              affectedTarget: cleanPath || 'API Request',
              description: `Frontend API request failed with HTTP ${response.status} on ${cleanPath}`,
              errorDetails: `HTTP ${response.status} (${Date.now() - startMs}ms)`,
              occurredAtMs: Date.now(),
              evidence: {
                status: response.status,
                latencyMs: Date.now() - startMs,
                endpoint: cleanPath,
              },
            });
          }
          return response;
        } catch (err: any) {
          const msg = scrubText(err?.message || 'Network request failed');
          if (isTrackedApi && err?.name !== 'AbortError' && !msg.includes('aborted')) {
            const cleanPath = scrubText(urlStr.split('?')[0], 100);
            this.recordIncident({
              fingerprint: `fe-net:${cleanPath}:${msg.slice(0, 48)}`,
              category: 'API_FAILURE',
              severity: 'HIGH',
              mode: this.activeMode,
              affectedTarget: cleanPath || 'Network Fetch',
              description: `Network fetch failure calling ${cleanPath}: ${msg}`,
              errorDetails: msg,
              occurredAtMs: Date.now(),
              evidence: {
                latencyMs: Date.now() - startMs,
                endpoint: cleanPath,
              },
            });
          }
          throw err;
        }
      };
    }
  }

  public recordIncident(incident: FrontendIncidentInput) {
    const clean: FrontendIncidentInput = {
      ...incident,
      fingerprint: scrubText(incident.fingerprint, 120),
      affectedTarget: scrubText(incident.affectedTarget, 120),
      description: scrubText(incident.description, 260),
      errorDetails: scrubText(incident.errorDetails, 280),
      mode: incident.mode || this.activeMode,
    };

    const existingIdx = this.incidents.findIndex(
      (i) => i.fingerprint === clean.fingerprint && i.mode === clean.mode
    );
    if (existingIdx >= 0) {
      this.incidents.splice(existingIdx, 1);
    }
    this.incidents.unshift(clean);
    if (this.incidents.length > MAX_FRONTEND_INCIDENTS) {
      this.incidents.length = MAX_FRONTEND_INCIDENTS;
    }
  }

  public reportReactRenderError(componentName: string, message: string, mode?: HealthScopeMode) {
    const cleanMsg = scrubText(message, 260);
    this.recordIncident({
      fingerprint: `fe-render:${componentName}:${cleanMsg.slice(0, 64)}`,
      category: 'RENDER_ERROR',
      severity: 'CRITICAL',
      mode: mode || this.activeMode,
      affectedTarget: componentName,
      description: `UI component rendering exception in ${componentName}: ${cleanMsg}`,
      errorDetails: cleanMsg,
      occurredAtMs: Date.now(),
      evidence: { component: componentName },
    });
  }

  public checkViewportOverflow(): { overflow: boolean; viewportWidth: number; scrollWidth: number } {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return { overflow: false, viewportWidth: 0, scrollWidth: 0 };
    }
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
    const scrollWidth = document.documentElement.scrollWidth || viewportWidth;
    const overflow = viewportWidth > 0 && scrollWidth > viewportWidth + 10;
    if (overflow) {
      this.recordIncident({
        fingerprint: `fe-layout-overflow:${viewportWidth}`,
        category: 'LAYOUT_OVERFLOW',
        severity: 'LOW',
        mode: 'SHARED',
        affectedTarget: viewportWidth < 768 ? 'Mobile Viewport Layout' : 'Desktop Viewport Layout',
        description: `Horizontal layout overflow detected (${scrollWidth}px content in ${viewportWidth}px viewport).`,
        errorDetails: `scrollWidth=${scrollWidth}, innerWidth=${viewportWidth}`,
        occurredAtMs: Date.now(),
        evidence: { viewportWidth, scrollWidth },
      });
    }
    return { overflow, viewportWidth, scrollWidth };
  }

  public buildClientSnapshot(): FrontendClientTelemetrySnapshot {
    const layout = this.checkViewportOverflow();
    return {
      capturedAtMs: Date.now(),
      activeMode: this.activeMode,
      selectedSymbol: String(this.clientContext.selectedSymbol || 'BTCUSDT'),
      displayedMarkPrice:
        typeof this.clientContext.displayedMarkPrice === 'number' &&
        Number.isFinite(this.clientContext.displayedMarkPrice)
          ? this.clientContext.displayedMarkPrice
          : null,
      displayedOpenPositionsCount: Number(this.clientContext.displayedOpenPositionsCount || 0),
      wsClientStatus: this.clientContext.wsClientStatus ?? null,
      wsLastTickMs: this.clientContext.wsLastTickMs ?? null,
      wsLastCandleMs: this.clientContext.wsLastCandleMs ?? null,
      wsLatencyMs: this.clientContext.wsLatencyMs ?? null,
      layoutOverflowDetected: layout.overflow,
      viewportWidth: layout.viewportWidth,
      scrollWidth: layout.scrollWidth,
    };
  }

  public getIncidents(): FrontendIncidentInput[] {
    return [...this.incidents];
  }

  public async syncWithBackend(force = false): Promise<void> {
    if (typeof window === 'undefined') return;
    const now = Date.now();
    if (!force && now - this.lastFlushAtMs < 5000) return;
    this.lastFlushAtMs = now;
    const snapshot = this.buildClientSnapshot();
    const incidents = this.getIncidents().slice(0, 25);
    try {
      await (this.originalFetch || window.fetch)('/api/copilot/frontend-incidents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snapshot, incidents }),
      });
    } catch {
      // Passive telemetry failure must never disrupt user workflow
    }
  }
}

export const frontendHealthTracker = new FrontendHealthTracker();
