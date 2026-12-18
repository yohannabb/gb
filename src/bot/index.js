import path from 'node:path';
import { Bot, InlineKeyboard, InputFile, Keyboard } from 'grammy';
import { config } from '../config.js';
import { User, BankAccount, Order } from '../models/index.js';
import { isAdminId } from '../api/auth.js';
import { LANGS, languageScreen, tr } from '../i18n.js';

export let bot = null;

const normalizePhone = (p) => (p.startsWith('+') ? p : `+${p}`);

// Screen 2: language selection
async function sendLanguageScreen(ctx) {
  const kb = new InlineKeyboard();
  for (const [code, { label, flag }] of Object.entries(LANGS)) {
    kb.text(`1️⃣ ${flag} ${label}`, `lang:${code}`).row();
  }
  await ctx.reply(languageScreen, { parse_mode: 'HTML', reply_markup: kb });
}

// Screen 3: ask for phone
async function sendPhonePrompt(ctx, lang) {
  const kb = new Keyboard().requestContact(tr(lang).sharePhoneBtn).resized().oneTime();
  await ctx.reply(tr(lang).sharePhone, { reply_markup: kb });
}

// Screen 4: confirmation + app buttons
async function sendAppScreen(ctx, lang, { withConfirm }) {
  const tx = tr(lang);
  if (withConfirm) {
    await ctx.reply(tx.confirmed, { reply_markup: { remove_keyboard: true } });
  }
  const link = `https://t.me/${config.botUsername}?start=ref_${ctx.from.id}`;
  const shareUrl =
    `https://t.me/share/url?url=${encodeURIComponent(link)}` +
    `&text=${encodeURIComponent(tx.inviteText)}`;

  const kb = new InlineKeyboard();
  if (config.webAppUrl.startsWith('https://')) kb.webApp(tx.appBtn, config.webAppUrl).row();
  kb.url(tx.inviteBtn, shareUrl);
  await ctx.reply(tx.tapToOpen, { reply_markup: kb });
}

export function createBot() {
  if (!config.botToken) return null;
  bot = new Bot(config.botToken);

  bot.command('start', async (ctx) => {
    const id = ctx.from.id;
    let user = await User.findOne({ telegramId: id });

    if (!user) {
      let referredBy;
      const m = /^ref_(\d+)$/.exec(ctx.match ?? '');
      if (m && Number(m[1]) !== id) {
        const referrer = await User.findOne({ telegramId: Number(m[1]) });
        if (referrer) referredBy = referrer.telegramId;
      }
      user = await User.create({
        telegramId: id,
        firstName: ctx.from.first_name,
        username: ctx.from.username,
        referredBy,
        role: config.adminIds.includes(id) ? 'ADMIN' : 'USER',
      });
    }

    if (!user.language) return sendLanguageScreen(ctx);
    if (!user.phone) return sendPhonePrompt(ctx, user.language);
    return sendAppScreen(ctx, user.language, { withConfirm: false });
  });

  bot.callbackQuery(/^lang:(om|am|en)$/, async (ctx) => {
    const lang = ctx.match[1];
    await User.updateOne({ telegramId: ctx.from.id }, { language: lang });
    await ctx.answerCallbackQuery();
    await sendPhonePrompt(ctx, lang);
  });

  bot.on('message:contact', async (ctx) => {
    const user = await User.findOne({ telegramId: ctx.from.id });
    if (!user) return sendLanguageScreen(ctx);
    const lang = user.language || 'en'; // a number shared from inside the app can come before a language was chosen
    const contact = ctx.message.contact;

    // must be the sender's OWN number
    if (contact.user_id !== ctx.from.id) {
      await ctx.reply(tr(lang).notOwnPhone);
      return sendPhonePrompt(ctx, lang);
    }
    const phone = normalizePhone(contact.phone_number);
    if (config.onlyEthiopia && !phone.startsWith('+251')) {
      await ctx.reply(tr(lang).onlyEt);
      return sendPhonePrompt(ctx, lang);
    }
    user.phone = phone;
    user.phoneVerified = true; // shared by Telegram itself, so it is the person's own number
    await user.save();
    await sendAppScreen(ctx, lang, { withConfirm: true });
  });

  registerOrderButtons(bot);

  bot.catch((err) => console.error('Bot error:', err.message));
  return bot;
}

// Send a Telegram message to a user (silently ignores failures, e.g. user blocked the bot)
export async function sendTelegram(telegramId, text) {
  if (!bot) return;
  try {
    await bot.api.sendMessage(telegramId, text);
  } catch (e) {
    console.warn('Could not message', telegramId, e.message);
  }
}

// Tells every admin about a new order (receipt photo + details + button to open the admin panel)
export async function notifyAdminsNewOrder({ order, lottery, numbers, user }) {
  if (!bot || !config.adminIds.length) return;

  const bank = order.bankAccount ? await BankAccount.findById(order.bankAccount) : null;
  const who = user.username ? `@${user.username}` : `ID ${user.telegramId}`;
  const lines = [
    `🛒 New order #${order.code}`,
    `🚘 ${lottery.title} (${lottery.carName})`,
    `👤 ${order.fullName} · ${order.phone}${order.phoneVerified === false ? ' ⚠️ NOT verified (typed by the customer)' : ''}`,
    `🆔 Telegram: ${who}`,
    `🎟 Numbers: ${numbers.map((n) => String(n).padStart(4, '0')).join(', ')}`,
    `💰 Total: ${order.total.toLocaleString('en-US')} Birr`,
  ];
  if (bank) lines.push(`🏦 Bank: ${bank.bankName}`);
  if (order.senderAccount) lines.push(`📤 Sent from: ${order.senderAccount}`);
  lines.push('', '⏳ Waiting for your approval.');
  const caption = lines.join('\n');

  const extra = { reply_markup: orderKeyboard(String(order._id)) };
  const copies = [];
  const file = path.join(config.uploadDir, order.receiptUrl.replace('/uploads/', ''));
  for (const adminId of new Set(config.adminIds)) {
    try {
      const m = await bot.api.sendPhoto(adminId, new InputFile(file), { caption, ...extra });
      copies.push({ chat: adminId, msg: m.message_id, photo: true });
    } catch {
      try {
        const m = await bot.api.sendMessage(adminId, caption, extra); // if the photo could not be sent
        copies.push({ chat: adminId, msg: m.message_id, photo: false });
      } catch (e) {
        console.warn('Could not notify admin', adminId, e.message);
      }
    }
  }
  if (copies.length) await Order.updateOne({ _id: order._id }, { adminText: caption, adminMsgs: copies });
}

// ---------- Approve / Reject buttons under the notification ----------
const REASONS = [
  ['p', '💸 Payment not received'],
  ['a', '🔢 Wrong amount'],
  ['u', '🖼 Receipt unclear'],
  ['n', 'No reason'],
];
const REASON_TEXT = { p: 'Payment not received', a: 'Wrong amount', u: 'Receipt unclear', n: '' };

// callback data is short: ord:<action>:<orderId>[:<reason>]   (Telegram allows 64 bytes)
function orderKeyboard(id, mode = 'main') {
  const kb = new InlineKeyboard();
  if (mode === 'confirm') {
    kb.text('✅ Yes, approve', `ord:ay:${id}`).text('↩ Back', `ord:bk:${id}`);
  } else if (mode === 'reasons') {
    for (const [code, label] of REASONS) kb.text(label, `ord:rr:${id}:${code}`).row();
    kb.text('↩ Back', `ord:bk:${id}`);
  } else {
    kb.text('✅ Approve', `ord:ap:${id}`).text('❌ Reject', `ord:rj:${id}`).row();
    if (config.webAppUrl.startsWith('https://')) kb.webApp('🛠 Open admin panel', `${config.webAppUrl}/admin`);
  }
  return kb;
}

// After a decision (from a button OR from the admin panel) every admin's copy shows the result
export async function updateAdminCopies(order, kind, by, reason) {
  if (!bot || !order.adminMsgs?.length || !order.adminText) return;
  let when = '';
  try {
    when = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Addis_Ababa', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
    }).format(new Date());
  } catch {}
  const line =
    kind === 'approved'
      ? `✅ APPROVED by ${by}${when ? ' · ' + when : ''}`
      : `❌ REJECTED by ${by}${reason ? ' · Reason: ' + reason : ''}${when ? ' · ' + when : ''}`;
  const text = `${order.adminText.replace('⏳ Waiting for your approval.', '').trimEnd()}\n\n${line}`;

  const kb = new InlineKeyboard();
  if (config.webAppUrl.startsWith('https://')) kb.webApp('🛠 Open admin panel', `${config.webAppUrl}/admin`);
  for (const m of order.adminMsgs) {
    try {
      if (m.photo) await bot.api.editMessageCaption(m.chat, m.msg, { caption: text, reply_markup: kb });
      else await bot.api.editMessageText(m.chat, m.msg, text, { reply_markup: kb });
    } catch (e) {
      if (!/not modified/i.test(e.message)) console.warn('Could not update admin message', m.chat, e.message);
    }
  }
}

function registerOrderButtons(b) {
  b.callbackQuery(/^ord:(ap|ay|rj|rr|bk):([a-f\d]{24})(?::([paun]))?$/, async (ctx) => {
    const [, action, id, code] = ctx.match;
    const alert = (text) => ctx.answerCallbackQuery({ text, show_alert: true });
    try {
      const admin = await User.findOne({ telegramId: ctx.from.id });
      if (!isAdminId(ctx.from.id, admin)) return await alert('Only admins can do this.');

      const order = await Order.findById(id);
      if (!order) return await alert('Order not found.');
      if (order.status !== 'PENDING') {
        // someone already decided (another admin, or the admin panel): show the result here too
        await alert(`This order is already ${order.status.toLowerCase()}.`);
        await updateAdminCopies(order, order.status === 'APPROVED' ? 'approved' : 'rejected', 'another admin', order.rejectReason);
        return;
      }

      const by = ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name;
      if (action === 'ap') {
        await ctx.editMessageReplyMarkup({ reply_markup: orderKeyboard(id, 'confirm') });
        return await ctx.answerCallbackQuery({ text: 'Tap "Yes, approve" to confirm.' });
      }
      if (action === 'rj') {
        await ctx.editMessageReplyMarkup({ reply_markup: orderKeyboard(id, 'reasons') });
        return await ctx.answerCallbackQuery({ text: 'Choose a reason.' });
      }
      if (action === 'bk') {
        await ctx.editMessageReplyMarkup({ reply_markup: orderKeyboard(id) });
        return await ctx.answerCallbackQuery();
      }

      const { approveOrder, rejectOrder } = await import('../services/orders.js'); // loaded here to avoid a circular import
      if (action === 'ay') {
        await approveOrder(id, by);
        return await ctx.answerCallbackQuery({ text: '✅ Approved. The buyer was notified.' });
      }
      if (action === 'rr') {
        await rejectOrder(id, REASON_TEXT[code ?? 'n'], by);
        return await ctx.answerCallbackQuery({ text: '❌ Rejected. The numbers are free again.' });
      }
    } catch (e) {
      console.warn('Order button failed:', e.message);
      await ctx
        .answerCallbackQuery({
          text: e.code === 'order_not_pending' ? 'Already handled.' : 'Something went wrong. Use the admin panel.',
          show_alert: true,
        })
        .catch(() => {});
    }
  });
}
