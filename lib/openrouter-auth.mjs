import { createHash, randomBytes } from 'node:crypto';

export function createOpenRouterAuth(saveKey) {
  const pending = new Map();
  const now = () => Date.now();

  function start(callback) {
    for (const [state, item] of pending) if (item.expires < now()) pending.delete(state);
    if (pending.size >= 16) throw new Error('Too many pending sign-in requests. Try again after ten minutes.');
    const state = randomBytes(24).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    pending.set(state, { verifier, expires: now() + 10 * 60_000 });
    const url = new URL('https://openrouter.ai/auth');
    url.searchParams.set('callback_url', callback);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('state', state);
    url.searchParams.set('key_label', 'Muixon free models');
    return url.href;
  }

  async function finish(state, code) {
    const entry = pending.get(state);
    if (!entry || entry.expires < now() || typeof code !== 'string' || !code) throw new Error('Sign-in expired or its state did not match. Start again from Muixon.');
    pending.delete(state);
    const response = await fetch('https://openrouter.ai/api/v1/auth/keys', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: entry.verifier, code_challenge_method: 'S256' }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`OpenRouter authorization returned HTTP ${response.status}. Start a new authorization from Muixon.`);
    const { key } = await response.json();
    if (typeof key !== 'string' || !key.startsWith('sk-or-v1-')) throw new Error('OpenRouter returned no valid API key.');
    await saveKey(key);
  }

  return { start, finish };
}
