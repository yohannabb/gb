import crypto from 'node:crypto';
import { config } from '../config.js';
import { User } from '../models/index.js';

// Verifies the signed initData that Telegram gives the Mini App.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
// Returns { user } when valid, or { reason } saying why not.
function hmacMatches(params, hash, secret, dropSignature) {
  const dataCheck = [...params.entries()]
    .filter(([k]) => k !== 'hash' && !(dropSignature && k === 'signature'))
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('\n');
  const calc = crypto.createHmac('sha256', secret).update(dataCheck).digest();
  const given = Buffer.from(hash, 'hex');
  return given.length === calc.length && crypto.timingSafeEqual(calc, given);
}

export function checkInitData(initData, botToken, maxAgeSec = 86400) {
  if (!initData) return { reason: 'missing' };
  if (!botToken) return { reason: 'no_token' };
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { reason: 'no_hash' };

  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  // Telegram added a "signature" field in 2024. Accept the check with or without it:
  // both need the secret bot token, so this is just as safe.
  if (!hmacMatches(params, hash, secret, false) && !hmacMatches(params, hash, secret, true)) {
    return { reason: 'bad_hash' };
  }

  const authDate = Number(params.get('auth_date'));
  const age = Date.now() / 1000 - authDate;
  if (!authDate || age > maxAgeSec) return { reason: 'too_old', hours: Math.round(age / 3600) };

  try {
    return { user: JSON.parse(params.get('user')) };
  } catch {
    return { reason: 'bad_user' };
  }
}

export const verifyInitData = (initData, botToken, maxAgeSec) =>
  checkInitData(initData, botToken, maxAgeSec).user ?? null;

const WHY = {
  missing: 'no Telegram login data was sent. The app was not opened from the bot button, or an old cached copy of the app is open.',
  no_token: 'BOT_TOKEN is empty on this server.',
  no_hash: 'the Telegram login data has no signature.',
  bad_hash: 'the signature does not match. BOT_TOKEN on this server is not the token of the bot that opened the app.',
  too_old: 'the Telegram login data is too old. Close the Mini App completely and open it again.',
  bad_user: 'the Telegram login data has no readable user.',
};

export const isAdminId = (id, user) => config.adminIds.includes(id) || user?.role === 'ADMIN';

// Fastify preHandler: puts request.user (mongoose doc) and request.isAdmin
export async function requireUser(request, reply) {
  const raw = request.headers['x-init-data'];
  const check = checkInitData(raw, config.botToken);
  let tgUser = check.user;
  const from = request.headers.origin || 'no-origin';

  // Local testing without Telegram (DEV_MODE=true only)
  if (!tgUser && config.devMode && request.headers['x-dev-user']) {
    const id = Number(request.headers['x-dev-user']);
    if (id) tgUser = { id, first_name: 'Dev User' };
  }
  if (!tgUser) {
    console.warn(`AUTH FAIL (${check.reason}${check.hours ? ' ' + check.hours + 'h' : ''}):`, WHY[check.reason], '| website:', from);
    return reply.code(401).send({ error: 'unauthorized' });
  }

  let user = await User.findOne({ telegramId: tgUser.id });
  if (!user && config.devMode) {
    user = await User.create({
      telegramId: tgUser.id,
      firstName: tgUser.first_name,
      language: 'en',
      phone: '+251900000000',
    });
  }
  if (!user) {
    console.warn(`AUTH FAIL (start_bot_first): Telegram id ${tgUser.id} logged in correctly but is not in this database. The sign-up was saved in a different database, or not finished.`);
    return reply.code(401).send({ error: 'start_bot_first' });
  }

  request.user = user;
  request.isAdmin = isAdminId(user.telegramId, user);
}

export async function requireAdmin(request, reply) {
  await requireUser(request, reply);
  if (reply.sent) return;
  if (!request.isAdmin) return reply.code(403).send({ error: 'forbidden' });
}
