import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { frontendHealthTracker } from '../utils/frontendHealthTracker';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    errorMessage: '',
  };

  public static getDerivedStateFromError(error: Error): State {
    const msg = error?.message || String(error || '');
    if (
      msg.includes('cross-origin frame') ||
      msg.includes('Blocked a frame with origin') ||
      msg.includes('Should not already be working')
    ) {
      return { hasError: false, errorMessage: '' };
    }
    return { hasError: true, errorMessage: msg };
  }

  private purgeCachesAndReload = async () => {
    try {
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
      }
      if (typeof window !== 'undefined' && 'caches' in window) {
        const names = await window.caches.keys();
        await Promise.all(names.map((n) => window.caches.delete(n).catch(() => false)));
      }
    } catch {
      // Ignore cleanup errors
    }
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('_cb', String(Date.now()));
        window.location.replace(url.toString());
      } catch {
        window.location.reload();
      }
    }
  };

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    const msg = error?.message || String(error || '');
    if (
      msg.includes('cross-origin frame') ||
      msg.includes('Blocked a frame with origin') ||
      msg.includes('Should not already be working')
    ) {
      return;
    }
    console.error('[DeltaAI] UI Error caught by AppErrorBoundary:', error, errorInfo);
    frontendHealthTracker.reportReactRenderError('AppErrorBoundary', msg);

    if (
      typeof window !== 'undefined' &&
      /Cannot access .* before initialization|Failed to fetch dynamically imported module|Loading chunk/i.test(msg)
    ) {
      try {
        const key = 'deltaai_bundle_recovery_reloaded';
        if (!window.sessionStorage.getItem(key)) {
          window.sessionStorage.setItem(key, String(Date.now()));
          void this.purgeCachesAndReload();
        }
      } catch {}
    }
  }

  private handleReset = () => {
    try {
      window.sessionStorage.removeItem('deltaai_bundle_recovery_reloaded');
    } catch {}
    this.setState({ hasError: false, errorMessage: '' });
    void this.purgeCachesAndReload();
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#0A101D] text-[#E2E8F0] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#141E30] border border-[#23324B] rounded-xl p-6 space-y-4 shadow-2xl font-mono-numbers">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-[#0E1626] border border-[#23324B] flex items-center justify-center text-[#F87171]">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-display font-bold text-[#E2E8F0] text-base">Terminal Rendering Exception</h3>
                <p className="text-xs text-[#94A3B8]">Application encountered an unexpected view state</p>
              </div>
            </div>

            <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-lg text-xs font-mono text-[#F87171] break-words">
              {this.state.errorMessage || 'Unknown rendering anomaly'}
            </div>

            <button
              onClick={this.handleReset}
              className="w-full py-3 px-4 bg-[#38BDF8] hover:bg-[#7DD3FC] text-[#082F49] text-xs font-bold uppercase tracking-wider rounded-lg flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              Reload Terminal
            </button>
            <div className="text-[10px] font-mono text-[#64748B] text-center">
              DeltaAI Safe Recovery Engine
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
