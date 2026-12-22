import fs from 'fs';
import path from 'path';
import type { Express, Request, Response } from 'express';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const webpush = require('web-push');
import os from 'os';

const DATA_DIR = process.env.DELTAAI_DATA_DIR || path.join(os.homedir(), '.deltaai-data');
const VAPID_FILE_PATH = path.join(DATA_DIR, 'vapid.json');
const SUBSCRIPTIONS_FILE_PATH = path.join(DATA_DIR, 'push_subscriptions.json');

export interface VapidKeypair {
  publicKey: string;
  privateKey: string;
}

export interface StoredPushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
  createdAt: number;
}

let cachedVapidKeys: VapidKeypair | null = null;
let webPushInitialized = false;

function getOrCreateVapidKeys(): VapidKeypair {
  if (cachedVapidKeys) return cachedVapidKeys;

  const envPub = String(process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  if (envPub && envPriv) {
    cachedVapidKeys = { publicKey: envPub, privateKey: envPriv };
    initWebPushConfig(cachedVapidKeys);
    return cachedVapidKeys;
  }

  try {
    if (fs.existsSync(VAPID_FILE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(VAPID_FILE_PATH, 'utf8'));
      if (raw && typeof raw.publicKey === 'string' && typeof raw.privateKey === 'string') {
        cachedVapidKeys = { publicKey: raw.publicKey, privateKey: raw.privateKey };
        initWebPushConfig(cachedVapidKeys);
        return cachedVapidKeys;
      }
    }
  } catch {}

  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const generated = webpush.generateVAPIDKeys();
    cachedVapidKeys = { publicKey: generated.publicKey, privateKey: generated.privateKey };
    fs.writeFileSync(VAPID_FILE_PATH, JSON.stringify(cachedVapidKeys, null, 2), 'utf8');
    initWebPushConfig(cachedVapidKeys);
    console.log('[PushNotificationService] Generated new VAPID keypair successfully.');
    return cachedVapidKeys;
  } catch (err: any) {
    console.warn('[PushNotificationService] Failed to generate VAPID keys, using fallback dummy keys:', err?.message || err);
    cachedVapidKeys = {
      publicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYw5NbxDZY',
      privateKey: 'fallback_private_key_secure_not_for_prod',
    };
    initWebPushConfig(cachedVapidKeys);
    return cachedVapidKeys;
  }
}

function initWebPushConfig(keys: VapidKeypair) {
  if (webPushInitialized) return;
  try {
    const subject = process.env.VAPID_SUBJECT || 'mailto:support@deltaai.exchange';
    webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
    webPushInitialized = true;
  } catch (err: any) {
    console.warn('[PushNotificationService] Failed to set VAPID details:', err?.message || err);
  }
}

function loadSubscriptions(): StoredPushSubscription[] {
  try {
    if (!fs.existsSync(SUBSCRIPTIONS_FILE_PATH)) return [];
    const raw = JSON.parse(fs.readFileSync(SUBSCRIPTIONS_FILE_PATH, 'utf8'));
    if (Array.isArray(raw)) {
      return raw.filter((s) => s && typeof s.endpoint === 'string' && s.keys?.p256dh && s.keys?.auth);
    }
  } catch {}
  return [];
}

function saveSubscriptions(subs: StoredPushSubscription[]): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmp = `${SUBSCRIPTIONS_FILE_PATH}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(subs, null, 2), 'utf8');
    fs.renameSync(tmp, SUBSCRIPTIONS_FILE_PATH);
  } catch (err: any) {
    console.warn('[PushNotificationService] Failed to persist push subscriptions:', err?.message || err);
  }
}

export interface PushAlertPayload {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  icon?: string;
  badge?: string;
}

export async function sendPushAlert(payload: PushAlertPayload): Promise<{ sentCount: number; failedCount: number }> {
  const keys = getOrCreateVapidKeys();
  const subs = loadSubscriptions();
  if (subs.length === 0) return { sentCount: 0, failedCount: 0 };

  const notificationPayload = JSON.stringify({
    title: payload.title || 'DeltaAI Alert',
    body: payload.body || '',
    tag: payload.tag || 'deltaai-trade-alert',
    url: payload.url || '/?tab=dashboard',
    icon: payload.icon || '/icon-192.png',
    badge: payload.badge || '/icon-192.png',
  });

  let sentCount = 0;
  let failedCount = 0;
  const activeSubs: StoredPushSubscription[] = [];

  for (const sub of subs) {
    try {
      const pushSubscription = {
        endpoint: sub.endpoint,
        keys: {
          p256dh: sub.keys.p256dh,
          auth: sub.keys.auth,
        },
      };
      await webpush.sendNotification(pushSubscription, notificationPayload);
      sentCount++;
      activeSubs.push(sub);
    } catch (err: any) {
      failedCount++;
      const statusCode = Number(err?.statusCode || 0);
      // Prune expired or unregistered endpoints (404 Gone, 410 Gone)
      if (statusCode !== 404 && statusCode !== 410) {
        activeSubs.push(sub); // keep transient errors
      }
    }
  }

  if (activeSubs.length !== subs.length) {
    saveSubscriptions(activeSubs);
  }

  return { sentCount, failedCount };
}

export function initPushNotificationRoutes(app: Express): void {
  // Ensure VAPID keys initialized on boot
  getOrCreateVapidKeys();

  app.get('/api/push/vapid-public-key', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const keys = getOrCreateVapidKeys();
    return res.json({ success: true, publicKey: keys.publicKey });
  });

  app.post('/api/push/subscribe', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const sub = req.body?.subscription || req.body;
    if (!sub || typeof sub.endpoint !== 'string' || !sub.keys?.p256dh || !sub.keys?.auth) {
      return res.status(400).json({ success: false, error: 'Invalid PushSubscription format' });
    }

    const endpoint = sub.endpoint.trim();
    if (!endpoint.startsWith('https://')) {
      return res.status(400).json({ success: false, error: 'Push subscription endpoint must be a valid secure URL' });
    }

    const subs = loadSubscriptions();
    const existingIdx = subs.findIndex((s) => s.endpoint === endpoint);
    const newRecord: StoredPushSubscription = {
      endpoint,
      expirationTime: sub.expirationTime || null,
      keys: {
        p256dh: String(sub.keys.p256dh),
        auth: String(sub.keys.auth),
      },
      createdAt: Date.now(),
    };

    if (existingIdx >= 0) {
      subs[existingIdx] = newRecord;
    } else {
      subs.push(newRecord);
    }

    saveSubscriptions(subs);
    console.log(`[PushNotificationService] Registered client device subscription (${subs.length} total active).`);
    return res.json({ success: true, totalSubscribed: subs.length });
  });

  app.post('/api/push/unsubscribe', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const endpoint = String(req.body?.endpoint || '').trim();
    if (!endpoint) {
      return res.status(400).json({ success: false, error: 'Missing endpoint' });
    }

    const subs = loadSubscriptions();
    const filtered = subs.filter((s) => s.endpoint !== endpoint);
    saveSubscriptions(filtered);
    return res.json({ success: true, totalSubscribed: filtered.length });
  });

  app.post('/api/push/test', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const result = await sendPushAlert({
        title: 'DeltaAI Push Test',
        body: 'Android System Push Notification verified successfully! Background sync active.',
        tag: 'deltaai-test-push',
        url: '/?tab=dashboard',
      });
      return res.json({
        success: true,
        sentCount: result.sentCount,
        failedCount: result.failedCount,
        message: `Test push sent to ${result.sentCount} subscribed device(s).`,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Failed to send test push' });
    }
  });

  console.log('[PushNotificationService] Initialized Web Push VAPID endpoints (/api/push/*)');
}
