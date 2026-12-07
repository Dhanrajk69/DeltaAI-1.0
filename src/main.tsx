import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { PortfolioProvider } from './context/PortfolioContext.tsx';
import { TradingIntelligenceProvider } from './context/TradingIntelligenceContext.tsx';
import { AuthProvider } from './context/AuthContext.tsx';
import { CapitalAllocationProvider } from './context/CapitalAllocationContext.tsx';
import { ThemeProvider } from './context/ThemeContext.tsx';
import { GlobalTradingProvider } from './context/GlobalTradingContext.tsx';
import './index.css';

// Proactively unregister any legacy PWA service workers and clear stale Workbox precaches
// so production deployments always execute the latest bundle without stale cached JS.
if (typeof window !== 'undefined') {
  try {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then((registrations) => {
        for (const registration of registrations) {
          registration.unregister().catch(() => {});
        }
      }).catch(() => {});
    }
    if ('caches' in window) {
      window.caches.keys().then((cacheNames) => {
        for (const name of cacheNames) {
          if (name.includes('workbox') || name.includes('precache')) {
            window.caches.delete(name).catch(() => {});
          }
        }
      }).catch(() => {});
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <ThemeProvider>
      <AuthProvider>
        <GlobalTradingProvider>
          <PortfolioProvider>
            <TradingIntelligenceProvider>
              <CapitalAllocationProvider>
                <App />
              </CapitalAllocationProvider>
            </TradingIntelligenceProvider>
          </PortfolioProvider>
        </GlobalTradingProvider>
      </AuthProvider>
    </ThemeProvider>
  </ErrorBoundary>
);

