import { authFetch } from '../services/firebaseClient';
function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export interface PushClientStatus {
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
  endpoint?: string;
}

export async function checkPushClientStatus(): Promise<PushClientStatus> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { supported: false, permission: 'unsupported', subscribed: false };
  }

  const permission = Notification.permission;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    return {
      supported: true,
      permission,
      subscribed: Boolean(sub),
      endpoint: sub?.endpoint,
    };
  } catch {
    return {
      supported: true,
      permission,
      subscribed: false,
    };
  }
}

export async function subscribeToPushNotifications(): Promise<{ success: boolean; error?: string }> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { success: false, error: 'Web Push notifications are not supported in this browser/iframe.' };
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return { success: false, error: 'Notification permission was denied.' };
    }

    const keyRes = await authFetch('/api/push/vapid-public-key');
    const keyData = await keyRes.json().catch(() => null);
    if (!keyData?.success || !keyData.publicKey) {
      return { success: false, error: 'Failed to retrieve VAPID public key from server.' };
    }

    const reg = await navigator.serviceWorker.ready;
    const applicationServerKey = urlBase64ToUint8Array(keyData.publicKey);
    const subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKey as any,
    });

    const subRes = await authFetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(subscription.toJSON()),
    });
    const subData = await subRes.json().catch(() => null);

    if (!subRes.ok || !subData?.success) {
      return { success: false, error: subData?.error || 'Failed to save push subscription on server.' };
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to subscribe to push notifications.' };
  }
}

export async function unsubscribeFromPushNotifications(): Promise<{ success: boolean; error?: string }> {
  try {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      return { success: true };
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await authFetch('/api/push/unsubscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      });
      await sub.unsubscribe();
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to unsubscribe.' };
  }
}

export async function sendTestPushAlert(): Promise<{ success: boolean; message?: string; error?: string }> {
  try {
    const res = await authFetch('/api/push/test', { method: 'POST' });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.success) {
      return { success: true, message: data.message };
    }
    return { success: false, error: data?.error || 'Test push request failed' };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error sending test push' };
  }
}
