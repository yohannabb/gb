import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// values pasted into hosting dashboards often have spaces, quotes or a trailing slash
const clean = (v) => (v || '').trim().replace(/^['"]+|['"]+$/g, '').trim();

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  root,
  uploadDir: path.join(root, 'uploads'),
  frontendDist: path.resolve(root, '..', 'frontend', 'dist'),
  port: Number(process.env.PORT || 3000),
  mongoUri: process.env.MONGODB_URI,
  botToken: clean(process.env.BOT_TOKEN),
  botUsername: clean(process.env.BOT_USERNAME).replace(/^@/, ''),
  webAppUrl: clean(process.env.WEBAPP_URL).replace(/\/+$/, ''),
  onlyEthiopia: process.env.ONLY_ETHIOPIA === 'true',
  devMode: process.env.DEV_MODE === 'true',
  adminIds: (process.env.ADMIN_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number),
  // address(es) of the website when it is hosted separately (e.g. Vercel). Comma separated.
  frontendOrigins: (process.env.FRONTEND_ORIGIN || '')
    .split(',')
    .map((s) => clean(s).replace(/\/+$/, ''))
    .filter(Boolean),
  maxTickets: 4000,
  maxReceiptBytes: 10 * 1024 * 1024,
};

if (!config.mongoUri) {
  throw new Error('MONGODB_URI is missing. Copy .env.example to .env and fill it in.');
}
