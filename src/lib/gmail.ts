import {
  GoogleAuthProvider,
  signInWithPopup,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import { auth } from './firebase';

export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.send'];

const provider = new GoogleAuthProvider();
GMAIL_SCOPES.forEach((scope) => provider.addScope(scope));
provider.setCustomParameters({
  prompt: 'select_account',
});

// In-memory access token cache (NEVER persisted to localStorage or sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;
let tokenAcquiredAt = 0;

// Google OAuth access tokens typically expire in 3600s; use 55 min safe lifetime
const TOKEN_SAFE_LIFETIME_MS = 55 * 60 * 1000;

export function getGmailAuthStatus(): {
  user: User | null;
  hasValidToken: boolean;
  expiresInMinutes: number;
} {
  const user = auth.currentUser;
  const elapsed = Date.now() - tokenAcquiredAt;
  const hasValidToken = Boolean(cachedAccessToken && elapsed < TOKEN_SAFE_LIFETIME_MS);
  const expiresInMinutes = hasValidToken
    ? Math.max(0, Math.round((TOKEN_SAFE_LIFETIME_MS - elapsed) / 60000))
    : 0;
  return { user, hasValidToken, expiresInMinutes };
}

export function initGmailAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: (user: User | null) => void
) {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      const elapsed = Date.now() - tokenAcquiredAt;
      if (cachedAccessToken && elapsed < TOKEN_SAFE_LIFETIME_MS) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        tokenAcquiredAt = 0;
        onAuthFailure?.(user);
      }
    } else {
      cachedAccessToken = null;
      tokenAcquiredAt = 0;
      onAuthFailure?.(null);
    }
  });
}

export async function googleGmailSignIn(): Promise<{
  user: User;
  accessToken: string;
} | null> {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        'Gagal mendapatkan token akses Gmail. Pastikan izin mengirim email dicentang saat login.'
      );
    }

    cachedAccessToken = credential.accessToken;
    tokenAcquiredAt = Date.now();
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export async function getGmailAccessToken(): Promise<string | null> {
  if (!cachedAccessToken) return null;
  if (Date.now() - tokenAcquiredAt >= TOKEN_SAFE_LIFETIME_MS) {
    cachedAccessToken = null;
    tokenAcquiredAt = 0;
    return null;
  }
  return cachedAccessToken;
}

export function clearGmailAccessToken(): void {
  cachedAccessToken = null;
  tokenAcquiredAt = 0;
}

export async function gmailLogout(): Promise<void> {
  await auth.signOut();
  clearGmailAccessToken();
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  return uint8ArrayToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function encodeMimeHeaderUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return `=?UTF-8?B?${uint8ArrayToBase64(bytes)}?=`;
}

export interface SendGmailParams {
  accessToken: string;
  to: string[];
  subject: string;
  htmlBody: string;
  fromEmail?: string | null;
}

export async function sendGmailMessage({
  accessToken,
  to,
  subject,
  htmlBody,
  fromEmail,
}: SendGmailParams): Promise<{ id: string; threadId?: string }> {
  const cleanRecipients = to
    .map((e) => e.trim())
    .filter((e) => e.includes('@'));

  if (cleanRecipients.length === 0) {
    throw new Error('Tidak ada alamat email penerima yang valid.');
  }

  const headers: string[] = [
    ...(fromEmail ? [`From: Dashboard WH <${fromEmail}>`] : []),
    `To: ${cleanRecipients.join(', ')}`,
    `Subject: ${encodeMimeHeaderUtf8(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ];

  const htmlBase64 = uint8ArrayToBase64(new TextEncoder().encode(htmlBody));
  // Wrap base64 lines at 76 characters for strict RFC 2822 compliance
  const wrappedBody = htmlBase64.match(/.{1,76}/g)?.join('\r\n') || htmlBase64;
  const rawMime = `${headers.join('\r\n')}\r\n\r\n${wrappedBody}`;
  const raw = toBase64Url(rawMime);

  const response = await fetch(
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ raw }),
    }
  );

  if (response.status === 401 || response.status === 403) {
    clearGmailAccessToken();
    const errBody = await response.json().catch(() => null);
    throw new Error(
      errBody?.error?.message ||
        'Sesi otorisasi Gmail kedaluwarsa atau ditolak. Silakan hubungkan ulang akun Google Anda.'
    );
  }

  if (!response.ok) {
    const errBody = await response.json().catch(() => null);
    throw new Error(
      errBody?.error?.message || `Gmail API gagal merespons (HTTP ${response.status})`
    );
  }

  return await response.json();
}
