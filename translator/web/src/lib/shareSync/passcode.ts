// Passcode helpers of the sync share (PBKDF2 via WebCrypto here, verified with node:crypto in lambda/sharesync: same parameters).
export const MAX_TITLE = 80;
export const MIN_PASSCODE = 6;
export const MAX_PASSCODE = 64;
export const PBKDF2_ITER = 600_000;

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b instanceof Uint8Array ? b.buffer : b)].map((x) => x.toString(16).padStart(2, '0')).join('');

export async function hashPasscode(code: string): Promise<{ salt: string; hash: string; iter: number }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256);
  return { salt: hex(salt), hash: hex(bits), iter: PBKDF2_ITER };
}

export const passcodeError = (code: string): string | null =>
  code.length < MIN_PASSCODE ? `パスコードは ${MIN_PASSCODE} 文字以上にしてください` : code.length > MAX_PASSCODE ? `パスコードは ${MAX_PASSCODE} 文字以内にしてください` : null;
