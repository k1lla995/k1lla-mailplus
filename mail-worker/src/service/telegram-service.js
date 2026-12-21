import orm from '../entity/orm';
import setting from '../entity/setting';
import settingService from './setting-service';
import jwtUtils from '../utils/jwt-utils';
import emailMsgTemplate from '../template/email-msg';
import domainUtils from '../utils/domain-uitls';
import userTelegramService from './user-telegram-service';
import BizError from '../error/biz-error';

const BIND_CODE_RE = /^\/start(?:@\w+)?(?:\s+bind_?([a-f0-9]{36}))?\s*$/i;
const TELEGRAM_REQUEST_TIMEOUT_MS = 10_000;

function normalizeTgBotUsername(input) {
	if (!input || typeof input !== 'string') return '';
	let value = input.trim();
	if (!value) return '';
	const fromUrl = value.match(/(?:https?:\/\/)?(?:t\.me|telegram\.me)\/([A-Za-z0-9_]+)/i);
	if (fromUrl) value = fromUrl[1];
	value = value.replace(/^@/, '');
	if (!/^[A-Za-z0-9_]{5,32}$/.test(value)) return '';
	return value;
}

function buildBotBindLink(username, code) {
	const bot = normalizeTgBotUsername(username);
	if (!bot || !code) return '';
	return `https://t.me/${bot}?start=bind_${code}`;
}


async function telegramApi(token, method, body = {}) {
	const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body ?? {}),
		signal: AbortSignal.timeout(TELEGRAM_REQUEST_TIMEOUT_MS)
	});
	const raw = await response.text();
	let payload = null;
	try {
		payload = raw ? JSON.parse(raw) : null;
	} catch {
		payload = null;
	}
	if (!response.ok || !payload?.ok) {
		const detail = payload?.description || raw || `HTTP ${response.status}`;
		throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
	}
	return payload.result;
}

async function schedule(c, promise) {
	if (c.executionCtx?.waitUntil) {
		c.executionCtx.waitUntil(promise);
		return;
	}
	await promise;
}

async function replyTelegram(token, chatId, text) {
	if (!token || chatId == null) return;
	await telegramApi(token, 'sendMessage', { chat_id: chatId, text });
}

const telegramService = {
	async preview(c, token) {
		const claims = await jwtUtils.verifyToken(c, token);
		if (claims?.purpose !== 'telegram-preview' || !claims.exp || !claims.version ||
			!Number.isSafeInteger(claims.userId) || !Number.isSafeInteger(claims.emailId)) return null;

		return c.env.db.prepare(`SELECT e.email_id AS emailId, e.user_id AS userId, e.content, e.text
			FROM email e
			JOIN user u ON u.user_id = e.user_id
			JOIN account a ON a.account_id = e.account_id AND a.user_id = e.user_id
			JOIN user_telegram tg ON tg.user_id = e.user_id
			WHERE e.email_id = ? AND e.user_id = ? AND e.is_del = 0
			  AND u.is_del = 0 AND u.status = 0 AND a.is_del = 0
			  AND tg.authorized = 1 AND tg.push_enabled = 1 AND tg.chat_id <> '' AND tg.updated_at = ?`)
			.bind(claims.emailId, claims.userId, claims.version).first();
	},

	async sendEmailToUser(c, emailRow) {
		const recipient = await userTelegramService.recipient(c, emailRow.userId);
		if (!recipient?.chatId) return;
		await this.sendEmailToBot(c, emailRow, recipient);
	},

	async sendEmailToBot(c, emailRow, { chatId, updatedAt }) {
		const { tgBotToken, customDomain, tgMsgTo, tgMsgFrom, tgMsgText } = await settingService.query(c);
		if (!tgBotToken) return;
		const jwtToken = await jwtUtils.generateToken(c, {
			purpose: 'telegram-preview', emailId: emailRow.emailId, userId: emailRow.userId, version: updatedAt
		}, 60 * 60 * 24);
		const webAppUrl = customDomain
			? `${domainUtils.toOssDomain(customDomain)}/api/telegram/getEmail/${jwtToken}`
			: 'https://www.cloudflare.com/404';
		const inlineKeyboard = [[{ text: 'View', web_app: { url: webAppUrl } }]];
		if (emailRow.code) inlineKeyboard.push([{ text: emailRow.code, copy_text: { text: emailRow.code } }]);

		// The preview was signed asynchronously. Drop it if the account or binding changed meanwhile.
		const current = await userTelegramService.recipient(c, emailRow.userId);
		if (!current?.chatId || current.chatId !== chatId || current.updatedAt !== updatedAt) return;

		try {
			await telegramApi(tgBotToken, 'sendMessage', {
				chat_id: chatId,
				parse_mode: 'HTML',
				text: emailMsgTemplate(emailRow, tgMsgTo, tgMsgFrom, tgMsgText),
				reply_markup: { inline_keyboard: inlineKeyboard }
			});
		} catch (error) {
			console.error('Telegram forwarding failed:', error.message);
		}
	},

	async configureWebhook(c) {
		// Always read a fresh copy from DB/KV after potential earlier mutations in the request.
		await settingService.refresh(c);
		const settings = await settingService.query(c);
		if (!settings.tgBotToken) throw new BizError('Configure a Telegram bot token first');

		// Rotate secret every time so Telegram and DB never drift after accidental empty overwrites.
		const secret = crypto.randomUUID().replace(/-/g, '');
		const webhookUrl = `${new URL(c.req.url).origin}/api/telegram/webhook`;

		try {
			await telegramApi(settings.tgBotToken, 'setWebhook', {
				url: webhookUrl,
				secret_token: secret,
				allowed_updates: ['message'],
				drop_pending_updates: false
			});
		} catch (error) {
			throw new BizError(`Telegram webhook setup failed: ${error.message}`);
		}

		let botUsername = normalizeTgBotUsername(settings.tgBotUsername);
		try {
			const me = await telegramApi(settings.tgBotToken, 'getMe', {});
			const fromToken = normalizeTgBotUsername(me?.username || '');
			if (fromToken) botUsername = fromToken;
		} catch (error) {
			console.warn('getMe failed:', error.message);
		}

		const patch = { tgWebhookSecret: secret };
		if (botUsername) patch.tgBotUsername = botUsername;
		await orm(c).update(setting).set(patch).run();
		await settingService.refresh(c);

		let webhookInfo = null;
		try {
			webhookInfo = await telegramApi(settings.tgBotToken, 'getWebhookInfo', {});
		} catch (error) {
			console.warn('getWebhookInfo failed:', error.message);
		}

		return {
			webhookUrl,
			hasSecret: true,
			botUsername,
			botLink: botUsername ? `https://t.me/${botUsername}` : '',
			webhookInfo: webhookInfo ? {
				url: webhookInfo.url,
				pendingUpdateCount: webhookInfo.pending_update_count,
				lastErrorMessage: webhookInfo.last_error_message || '',
				lastErrorDate: webhookInfo.last_error_date || null
			} : null
		};
	},

	async handleWebhook(c, update) {
		const settings = await settingService.query(c);
		const headerSecret = c.req.header('X-Telegram-Bot-Api-Secret-Token') || c.req.header('x-telegram-bot-api-secret-token') || '';
		if (!settings.tgWebhookSecret || headerSecret !== settings.tgWebhookSecret) {
			console.error('Invalid Telegram webhook secret', {
				hasConfiguredSecret: Boolean(settings.tgWebhookSecret),
				hasHeaderSecret: Boolean(headerSecret)
			});
			throw new BizError('Invalid Telegram webhook', 401);
		}

		const message = update?.message;
		if (!message?.chat || message.chat.type !== 'private') return;
		if (typeof message.text !== 'string') return;

		const match = message.text.trim().match(BIND_CODE_RE);
		if (!match) return;

		const bindCode = match[1];
		if (!bindCode) {
			await schedule(c, replyTelegram(
				settings.tgBotToken,
				message.chat.id,
				'Please generate a binding command in Personal Settings, then send it here.\n请先在网站「个人设置」生成绑定命令后再发送。'
			).catch(error => console.error('Telegram help reply failed:', error.message)));
			return;
		}

		const result = await userTelegramService.consumeBinding(c, bindCode, message.chat);
		if (result?.ok) {
			await schedule(c, replyTelegram(
				settings.tgBotToken,
				message.chat.id,
				'Telegram binding completed. Enable the push switch in Personal Settings to receive emails.\n绑定成功。请回到网站「个人设置」打开推送开关后才会转发邮件。'
			).catch(error => console.error('Telegram binding confirmation failed:', error.message)));
			return;
		}

		const reason = result?.reason || 'invalid';
		const tips = {
			expired: 'Binding code expired or already used. Generate a new one in Personal Settings (valid 10 minutes).\n绑定码已过期或已使用，请在个人设置重新生成（10分钟内有效）。',
			unauthorized: 'This account is not authorized for Telegram push. Ask the root admin to authorize it first.\n该账号未授权 Telegram 推送，请联系站长授权。',
			invalid: 'Invalid binding code. Copy the full command from Personal Settings and try again.\n绑定码无效，请从个人设置复制完整命令后重试。'
		};

		await schedule(c, replyTelegram(
			settings.tgBotToken,
			message.chat.id,
			tips[reason] || tips.invalid
		).catch(error => console.error('Telegram bind failure reply failed:', error.message)));
	}
};

export default telegramService;
