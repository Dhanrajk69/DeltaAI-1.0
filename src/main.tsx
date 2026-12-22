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

// Register the lightweight network-passthrough PWA Service Worker (/sw.js)
// for standalone Android WebAPK / Chrome installability while pruning legacy Workbox caches.
if (typeof window !== 'undefined') {
  try {
    if ('caches' in window) {
      window.caches.keys().then((cacheNames) => {
        for (const name of cacheNames) {
          if (name.includes('workbox') || name.includes('precache')) {
            window.caches.delete(name).catch(() => {});
          }
        }
      }).catch(() => {});
    }
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker
          .register('/sw.js', { scope: '/' })
          .then((registration) => {
            registration.update().catch(() => {});
          })
          .catch(() => {
            // Ignore registration errors in restricted cross-origin iframes
          });
      });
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

