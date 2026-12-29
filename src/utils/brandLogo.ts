import { useState, useEffect, useCallback } from 'react';
import { authFetch } from '../services/firebaseClient';

export const BRAND_LOGO_STORAGE_KEY = 'deltaai_custom_brand_logo_v1';
export const BRAND_LOGO_UPDATED_EVENT = 'deltaai-brand-logo-updated';
export const DEFAULT_BRAND_LOGO_URL = '/deltaai-logo.jpg';

const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/svg+xml',
]);

const MAX_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB

export function getStoredBrandLogo(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem(BRAND_LOGO_STORAGE_KEY);
    if (val && val.startsWith('data:image/')) {
      return val;
    }
  } catch {}
  return null;
}

export function applyBrandFavicon(href: string, updatedAt?: number): void {
  if (typeof document === 'undefined' || !href) return;
  const v = updatedAt || Date.now();
  try {
    let iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!iconLink) {
      iconLink = document.createElement('link');
      iconLink.rel = 'icon';
      document.head.appendChild(iconLink);
    }
    iconLink.href = href;
    if (href.startsWith('data:image/svg+xml')) {
      iconLink.type = 'image/svg+xml';
    } else if (href.startsWith('data:image/png') || href.endsWith('.png')) {
      iconLink.type = 'image/png';
    } else if (href.startsWith('data:image/webp') || href.endsWith('.webp')) {
      iconLink.type = 'image/webp';
    } else {
      iconLink.type = 'image/jpeg';
    }

    let appleLink = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
    if (!appleLink) {
      appleLink = document.createElement('link');
      appleLink.rel = 'apple-touch-icon';
      document.head.appendChild(appleLink);
    }
    appleLink.href = `/api/pwa/icon-192.png?v=${v}`;

    let manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!manifestLink) {
      manifestLink = document.createElement('link');
      manifestLink.rel = 'manifest';
      document.head.appendChild(manifestLink);
    }
    manifestLink.href = `/api/pwa/manifest.json?v=${v}`;
  } catch {}
}

function broadcastBrandLogoChange(logoUrl: string | null, updatedAt?: number): void {
  if (typeof window === 'undefined') return;
  applyBrandFavicon(logoUrl || DEFAULT_BRAND_LOGO_URL, updatedAt);
  window.dispatchEvent(
    new CustomEvent(BRAND_LOGO_UPDATED_EVENT, {
      detail: { logoUrl, updatedAt },
    })
  );
}

let serverSyncStarted = false;

export async function syncBrandLogoFromServer(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  try {
    const res = await fetch('/api/settings/logo', { cache: 'no-store' });
    if (!res.ok) return getStoredBrandLogo();
    const data = await res.json();
    if (data?.success && data.hasCustomLogo && typeof data.dataUrl === 'string' && data.dataUrl.startsWith('data:image/')) {
      try {
        window.localStorage.setItem(BRAND_LOGO_STORAGE_KEY, data.dataUrl);
      } catch {}
      broadcastBrandLogoChange(data.dataUrl, data.updatedAt);
      return data.dataUrl;
    }
    // If server explicitly has no custom logo, keep localStorage if user uploaded offline or sync default
    const local = getStoredBrandLogo();
    applyBrandFavicon(local || DEFAULT_BRAND_LOGO_URL, data?.updatedAt);
    return local;
  } catch {
    const local = getStoredBrandLogo();
    applyBrandFavicon(local || DEFAULT_BRAND_LOGO_URL);
    return local;
  }
}

export async function saveCustomBrandLogoFile(file: File): Promise<{ ok: boolean; dataUrl?: string; error?: string }> {
  const mime = (file.type || '').toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(mime)) {
    return { ok: false, error: 'Unsupported format. Please upload PNG, JPEG, WebP, or SVG.' };
  }
  if (file.size > MAX_LOGO_BYTES) {
    return { ok: false, error: 'Logo file is too large (max 2 MB).' };
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  }).catch(() => '');

  if (!dataUrl || !dataUrl.startsWith('data:image/')) {
    return { ok: false, error: 'Could not decode image file.' };
  }

  try {
    window.localStorage.setItem(BRAND_LOGO_STORAGE_KEY, dataUrl);
  } catch {
    // Continue to server persistence even if localStorage quota is tight
  }
  broadcastBrandLogoChange(dataUrl, Date.now());

  try {
    const res = await authFetch('/api/settings/logo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl, mimeType: mime, fileName: file.name }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      // Try fallback to /api/brand-logo
      const res2 = await authFetch('/api/brand-logo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl, mimeType: mime, fileName: file.name }),
      });
      const json2 = await res2.json().catch(() => null);
      if (!res2.ok || !json2?.success) {
        return {
          ok: true,
          dataUrl,
          error: json?.error || json2?.error || 'Saved locally (server persistence warning).',
        };
      }
    }
  } catch {
    return { ok: true, dataUrl, error: 'Saved locally (server offline).' };
  }

  return { ok: true, dataUrl };
}

export async function resetCustomBrandLogo(): Promise<void> {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(BRAND_LOGO_STORAGE_KEY);
    } catch {}
  }
  broadcastBrandLogoChange(null, Date.now());
  try {
    await authFetch('/api/settings/logo', { method: 'DELETE' });
    await authFetch('/api/brand-logo', { method: 'DELETE' });
  } catch {}
}

export function useBrandLogo() {
  const [customLogo, setCustomLogo] = useState<string | null>(() => getStoredBrandLogo());

  useEffect(() => {
    applyBrandFavicon(customLogo || DEFAULT_BRAND_LOGO_URL);

    if (!serverSyncStarted) {
      serverSyncStarted = true;
      void syncBrandLogoFromServer();
    }

    const handleUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ logoUrl?: string | null }>).detail;
      if (detail && 'logoUrl' in detail) {
        setCustomLogo(detail.logoUrl || null);
      } else {
        setCustomLogo(getStoredBrandLogo());
      }
    };

    const handleStorage = (ev: StorageEvent) => {
      if (ev.key === BRAND_LOGO_STORAGE_KEY) {
        const next = getStoredBrandLogo();
        setCustomLogo(next);
        applyBrandFavicon(next || DEFAULT_BRAND_LOGO_URL);
      }
    };

    window.addEventListener(BRAND_LOGO_UPDATED_EVENT, handleUpdated);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(BRAND_LOGO_UPDATED_EVENT, handleUpdated);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const uploadLogoFile = useCallback(async (file: File) => {
    const res = await saveCustomBrandLogoFile(file);
    if (res.ok && res.dataUrl) {
      setCustomLogo(res.dataUrl);
    }
    return res;
  }, []);

  const resetLogo = useCallback(async () => {
    await resetCustomBrandLogo();
    setCustomLogo(null);
  }, []);

  return {
    logoSrc: customLogo || DEFAULT_BRAND_LOGO_URL,
    isCustomLogo: Boolean(customLogo),
    uploadLogoFile,
    resetLogo,
  };
}
