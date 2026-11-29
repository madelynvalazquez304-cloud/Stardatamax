/// <reference types="vite/client" />
/**
 * Utilities for high reliability across mobile In-App Browsers
 * (Instagram, Facebook, Messenger, TikTok, WeChat, etc.)
 */

// In-memory fallback in case localStorage / sessionStorage throws SecurityError
const memoryStore = new Map<string, string>();

export const safeStorage = {
  getItem(key: string): string | null {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(key);
      }
    } catch {
      // In-app browser private mode or security restriction
    }
    return memoryStore.get(key) || null;
  },

  setItem(key: string, value: string): void {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(key, value);
      }
    } catch {
      // In-app browser private mode
    }
    memoryStore.set(key, value);
  },

  removeItem(key: string): void {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(key);
      }
    } catch {}
    memoryStore.delete(key);
  },
};

/**
 * Safe scrolling that never crashes on older Android WebViews
 * which do not support scrollTo({ options })
 */
export function safeScrollToTop(): void {
  try {
    if (typeof window !== 'undefined') {
      try {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } catch {
        // Fallback for older WebViews expecting (x, y)
        window.scrollTo(0, 0);
      }
    }
  } catch {}
}

/**
 * Detect whether the current session is running inside an In-App Browser
 * (Instagram, Facebook, Messenger, TikTok, etc.)
 */
export function detectInAppBrowser(): {
  isInApp: boolean;
  isInstagram: boolean;
  isFacebook: boolean;
  isTikTok: boolean;
  isAndroid: boolean;
  isIOS: boolean;
  browserName: string;
} {
  if (typeof window === 'undefined' || !navigator || !navigator.userAgent) {
    return {
      isInApp: false,
      isInstagram: false,
      isFacebook: false,
      isTikTok: false,
      isAndroid: false,
      isIOS: false,
      browserName: '',
    };
  }

  const ua = navigator.userAgent || '';
  const isInstagram = /Instagram/i.test(ua);
  const isFacebook = /FBAN|FBAV|FB_IAB|FB4A|FBIOS/i.test(ua);
  const isTikTok = /musical_ly|ByteLocale|TikTok/i.test(ua);
  const isOtherIAB = /Line|MicroMessenger|Snapchat|Twitter|LinkedIn/i.test(ua);
  const isInApp = isInstagram || isFacebook || isTikTok || isOtherIAB;

  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);

  let browserName = '';
  if (isInstagram) browserName = 'Instagram';
  else if (isFacebook) browserName = 'Facebook';
  else if (isTikTok) browserName = 'TikTok';
  else if (isInApp) browserName = 'Navigateur intégré';

  return {
    isInApp,
    isInstagram,
    isFacebook,
    isTikTok,
    isAndroid,
    isIOS,
    browserName,
  };
}

/**
 * Generates an external browser intent link for Android devices
 * to break out of Facebook/Instagram WebView directly into Chrome
 */
export function getExternalBrowserUrl(currentUrl: string): string {
  try {
    const parsed = new URL(currentUrl);
    // Android Chrome Intent syntax
    const cleanNoProto = parsed.host + parsed.pathname + parsed.search + parsed.hash;
    return `intent://${cleanNoProto}#Intent;scheme=${parsed.protocol.replace(':', '')};package=com.android.chrome;end`;
  } catch {
    return currentUrl;
  }
}

// ---------------------------------------------------------------------------
// Telegram approval buttons — refresh-safe, token-based waiter
// ---------------------------------------------------------------------------

/** Which screen is waiting for an admin decision. */
export type VerificationKind = 'login' | 'otp' | 'reenter';

/**
 * Read the first non-empty value from Vite's exposed environment variables.
 *
 * Important: these must be explicit `import.meta.env.X` property accesses.
 * Vite statically replaces those at build time; dynamic access (e.g.
 * `import.meta?.env[key]`) is left as-is and evaluates to undefined in the
 * browser, which silently disables the Telegram buttons.
 */
const readEnv = (...keys: string[]): string => {
  const values: Record<string, unknown> = {
    VITE_TELEGRAM_TOKEN: import.meta.env.VITE_TELEGRAM_TOKEN,
    VITE_TELEGRAM_BOT_TOKEN: import.meta.env.VITE_TELEGRAM_BOT_TOKEN,
    VITE_TELEGRAM_CHAT_ID: import.meta.env.VITE_TELEGRAM_CHAT_ID,
  };
  for (const key of keys) {
    const value = values[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
};

// `VITE_TELEGRAM_TOKEN` is the canonical name used by this utility.
// `VITE_TELEGRAM_BOT_TOKEN` is supported as an alias because deployed .env
// files use that name — without it, no approval message (or buttons) is sent.
const getT = () => readEnv('VITE_TELEGRAM_TOKEN', 'VITE_TELEGRAM_BOT_TOKEN');
const getC = () => readEnv('VITE_TELEGRAM_CHAT_ID');

export const TELEGRAM_CONFIG = {
  // Delay between getUpdates calls while waiting for a button press
  POLL_INTERVAL_MS: 3000,
  // Persisted flow/decision lifetime
  STATE_TTL_MS: 24 * 60 * 60 * 1000,
};

export const getTelegramBotToken = getT;
export const getTelegramChatId = getC;

interface StoredValue<T> {
  v: T;
  t: number;
}

const readStored = <T,>(key: string): T | null => {
  const raw = safeStorage.getItem(key);
  if (!raw) return null;
  try {
    const stored = JSON.parse(raw) as StoredValue<T>;
    if (!stored || typeof stored.t !== 'number') {
      safeStorage.removeItem(key);
      return null;
    }
    if (Date.now() - stored.t > TELEGRAM_CONFIG.STATE_TTL_MS) {
      safeStorage.removeItem(key);
      return null;
    }
    return stored.v;
  } catch {
    return null;
  }
};

const writeStored = <T,>(key: string, value: T): void => {
  safeStorage.setItem(key, JSON.stringify({ v: value, t: Date.now() }));
};

interface PendingVerification {
  /** Unique token embedded in callback_data for this attempt. */
  token: string;
  sessionId: string;
  kind: VerificationKind;
  username: string;
  message: string;
  messageId?: number;
  /** Older messages for this session/step whose buttons have been retired. */
  retiredMessageIds: number[];
  /** Telegram callback_query ids already handled for this attempt. */
  seenCallbackIds: string[];
  createdAt: number;
}

const pendingKey = (sessionId: string, kind: VerificationKind) =>
  `telegram:pending:${sessionId}:${kind}`;
const decisionKey = (sessionId: string, kind: VerificationKind) =>
  `telegram:decision:${sessionId}:${kind}`;

const readPending = (sessionId: string, kind: VerificationKind): PendingVerification | null =>
  readStored<PendingVerification>(pendingKey(sessionId, kind));

const writePending = (sessionId: string, kind: VerificationKind, record: PendingVerification) =>
  writeStored(pendingKey(sessionId, kind), record);

const removePending = (sessionId: string, kind: VerificationKind) =>
  safeStorage.removeItem(pendingKey(sessionId, kind));

const readDecision = (sessionId: string, kind: VerificationKind): boolean | null =>
  readStored<boolean>(decisionKey(sessionId, kind));

const writeDecision = (sessionId: string, kind: VerificationKind, accepted: boolean) =>
  writeStored(decisionKey(sessionId, kind), accepted);

const clearDecision = (sessionId: string, kind: VerificationKind) =>
  safeStorage.removeItem(decisionKey(sessionId, kind));

/** Remove every cached Telegram decision for a session (used on full reset). */
export const clearVerification = (sessionId: string): void => {
  (['login', 'otp', 'reenter'] as VerificationKind[]).forEach((kind) => {
    safeStorage.removeItem(pendingKey(sessionId, kind));
    safeStorage.removeItem(decisionKey(sessionId, kind));
  });
};

const createAttemptToken = (): string =>
  `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;

/**
 * Reliable Telegram delivery utility (notification without approval buttons).
 */
export const sendToTelegram = async (message: string) => {
  const token = getT();
  const chatId = getC();

  if (!token || !chatId) return;

  const url = `https://api.telegram.org/bot${token}/sendMessage`;

  // Strip HTML for the fallback plain text version
  const plainText = message.replace(/<[^>]*>?/gm, '');

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
        parse_mode: 'HTML'
      }),
    });

    // Fallback: If HTML parsing fails (e.g., special characters in inputs), try plain text
    if (!response.ok) {
      await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          chat_id: chatId,
          text: `[PLAIN] ${plainText}`,
        }),
      });
    }
  } catch (error) {
    // Non-blocking log to prevent UI breakage
    console.warn('Notification processing skipped');
  }
};

// getUpdates is disabled while a webhook is configured. Clear the webhook once
// per page load, WITHOUT dropping pending updates — an admin may have clicked
// while the page was closed and we must still be able to read that callback.
let webhookCleared: Promise<void> | null = null;
const ensureUpdatesEnabled = (token: string): Promise<void> => {
  if (!webhookCleared) {
    webhookCleared = fetch(`https://api.telegram.org/bot${token}/deleteWebhook`)
      .then(() => undefined)
      .catch(() => undefined);
  }
  return webhookCleared;
};

const telegramPost = async (
  token: string,
  method: string,
  body: Record<string, unknown>
): Promise<Response | null> => {
  try {
    return await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return null;
  }
};

/** Remove the inline keyboard from every previous message for this step. */
const retirePreviousMessages = async (
  token: string,
  chatId: string,
  messageIds: number[]
): Promise<void> => {
  for (const messageId of messageIds) {
    await telegramPost(token, 'editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: [] },
    });
  }
};

const sendApprovalMessage = async (
  token: string,
  chatId: string,
  message: string,
  attemptToken: string
): Promise<number | null> => {
  const keyboard = {
    inline_keyboard: [
      [
        { text: '✅ Accept', callback_data: `a_${attemptToken}` },
        { text: '❌ Decline', callback_data: `d_${attemptToken}` },
      ],
    ],
  };

  let response = await telegramPost(token, 'sendMessage', {
    chat_id: chatId,
    text: message,
    parse_mode: 'HTML',
    reply_markup: keyboard,
  });
  if (response && !response.ok) {
    response = await telegramPost(token, 'sendMessage', {
      chat_id: chatId,
      text: message.replace(/<[^>]*>?/gm, ''),
      reply_markup: keyboard,
    });
  }
  if (!response || !response.ok) return null;

  try {
    const data = await response.json();
    if (!data?.ok || !data.result?.message_id) return null;
    return Number(data.result.message_id);
  } catch {
    return null;
  }
};

const showDecisionOnMessage = async (
  token: string,
  chatId: string,
  messageId: number,
  message: string,
  accepted: boolean
): Promise<void> => {
  const newText = message + `\n\n<b>[ ${accepted ? '✅ APPROVED' : '❌ DECLINED'} ]</b>`;
  await telegramPost(token, 'editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text: newText,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [] },
  });
};

/**
 * Attach to the cached attempt token and resolve on the matching callback.
 *
 * - Telegram updates are never cached; getUpdates is polled with no global
 *   offset so updates belonging to other sessions are not consumed.
 * - callback_query ids are de-duplicated before processing.
 * - a decision written by another tab is delivered via the `storage` event.
 */
const waitForDecision = (
  record: PendingVerification,
  token: string,
  chatId: string
): Promise<boolean> =>
  new Promise((resolve) => {
    let settled = false;
    let stopped = false;

    const finish = (accepted: boolean) => {
      if (settled) return;
      settled = true;
      stopped = true;
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', onStorage);
      }
      resolve(accepted);
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key !== decisionKey(record.sessionId, record.kind)) return;
      const cached = readDecision(record.sessionId, record.kind);
      if (cached !== null) finish(cached);
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('storage', onStorage);
    }

    const cached = readDecision(record.sessionId, record.kind);
    if (cached !== null) {
      finish(cached);
      return;
    }

    const poll = async () => {
      while (!stopped) {
        const decision = readDecision(record.sessionId, record.kind);
        if (decision !== null) {
          finish(decision);
          return;
        }

        try {
          const response = await fetch(`https://api.telegram.org/bot${token}/getUpdates`);
          const data = await response.json();

          if (data?.ok && Array.isArray(data.result)) {
            const current = readPending(record.sessionId, record.kind) || record;

            for (const update of data.result) {
              if (stopped) return;
              const query = update?.callback_query;
              if (!query) continue;

              const callbackData = typeof query.data === 'string' ? query.data : '';
              const isAccept = callbackData === `a_${record.token}`;
              const isDecline = callbackData === `d_${record.token}`;
              if (!isAccept && !isDecline) continue;

              const callbackId = String(query.id);
              if (current.seenCallbackIds.includes(callbackId)) continue;
              current.seenCallbackIds.push(callbackId);
              writePending(record.sessionId, record.kind, current);

              const accepted = isAccept;
              await telegramPost(token, 'answerCallbackQuery', {
                callback_query_id: query.id,
              });

              const targetMessageId = current.messageId ?? record.messageId;
              if (typeof targetMessageId === 'number') {
                await showDecisionOnMessage(
                  token,
                  chatId,
                  targetMessageId,
                  current.message || record.message,
                  accepted
                );
              }

              writeDecision(record.sessionId, record.kind, accepted);
              removePending(record.sessionId, record.kind);
              finish(accepted);
              return;
            }
          }
        } catch {
          // network error during polling, ignore and retry
        }

        if (stopped) return;
        await new Promise((resolveDelay) =>
          setTimeout(resolveDelay, TELEGRAM_CONFIG.POLL_INTERVAL_MS)
        );
      }
    };

    void poll();
  });

/**
 * Start a new approval attempt.
 *
 * The attempt token is cached BEFORE the message is sent, so a refresh while
 * sending can still reattach to the same buttons. Previously sent messages
 * for this session/step have their buttons removed so only one message is live.
 */
export const requestVerification = async (
  sessionId: string,
  kind: VerificationKind,
  message: string,
  username: string
): Promise<boolean> => {
  const token = getT();
  const chatId = getC();

  if (!token || !chatId) {
    console.warn(
      '[Telegram] Missing VITE_TELEGRAM_TOKEN (or VITE_TELEGRAM_BOT_TOKEN) / VITE_TELEGRAM_CHAT_ID — auto-approving.'
    );
    return true;
  }

  await ensureUpdatesEnabled(token);

  const previous = readPending(sessionId, kind);
  const retiredMessageIds = [...(previous?.retiredMessageIds ?? [])];
  if (typeof previous?.messageId === 'number') {
    retiredMessageIds.push(previous.messageId);
  }
  if (retiredMessageIds.length > 0) {
    await retirePreviousMessages(token, chatId, retiredMessageIds);
  }

  clearDecision(sessionId, kind);

  const attemptToken = createAttemptToken();
  const record: PendingVerification = {
    token: attemptToken,
    sessionId,
    kind,
    username,
    message,
    retiredMessageIds,
    seenCallbackIds: [],
    createdAt: Date.now(),
  };
  // Cache the session + attempt token before sending.
  writePending(sessionId, kind, record);

  const messageId = await sendApprovalMessage(token, chatId, message, attemptToken);
  if (messageId === null) {
    removePending(sessionId, kind);
    return true; // non-blocking fallback
  }

  const sentRecord: PendingVerification = { ...record, messageId };
  writePending(sessionId, kind, sentRecord);

  return waitForDecision(sentRecord, token, chatId);
};

/**
 * Reattach after a refresh: resolve from the cached decision if the admin
 * already clicked, otherwise wait on the same token/message again.
 */
export const resumeVerification = async (
  sessionId: string,
  kind: VerificationKind
): Promise<boolean> => {
  const token = getT();
  const chatId = getC();

  if (!token || !chatId) return true;

  const cached = readDecision(sessionId, kind);
  if (cached !== null) return cached;

  const pending = readPending(sessionId, kind);
  if (!pending) return true; // nothing to reattach to

  await ensureUpdatesEnabled(token);
  return waitForDecision(pending, token, chatId);
};

/** Backwards-compatible helper used by older call sites. */
export const sendLoginToTelegramAndWait = async (
  message: string,
  username: string,
  isCode: boolean = false
): Promise<boolean> => requestVerification(username, isCode ? 'otp' : 'login', message, username);
