import { env, SELF } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import telegramService from '../src/service/telegram-service';
import userTelegramService from '../src/service/user-telegram-service';
import KvConst from '../src/const/kv-const';
import jwtUtils from '../src/utils/jwt-utils';
import attService from '../src/service/att-service';
import s3Service from '../src/service/s3-service';
import { privateFile } from '../src/service/file-access-service';

const base = 'http://example.com/api';
const api = (path, token, method = 'GET', data) => SELF.fetch(base + path, {
	method, headers: { Authorization: token || '', 'Content-Type': 'application/json' },
	body: data ? JSON.stringify(data) : undefined
});
const json = async (...args) => (await api(...args)).json();
const init = async () => (await json('/init/' + env.jwt_secret)).admin.temporaryPassword;
const login = async (password, email = env.admin) => {
	const result = await json('/login', '', 'POST', { email, password });
	expect(result.code).toBe(200);
	return result.data.token;
};
const info = async token => (await json('/my/loginUserInfo', token)).code;

describe('device session lifecycle', () => {
	it('only blocks senders of received mail owned by the authenticated user, including after upgrading', async () => {
		const token = await login(await init());
		const path = '/my/blocked-senders';
		const { data: user } = await json('/my/loginUserInfo', token);
		await env.db.exec('DROP TABLE blocked_sender');
		expect((await json(path)).code).toBe(401);
		expect((await json(path, token)).data).toEqual([]);
		const add = async (owner, type) => (await env.db.prepare(
			'INSERT INTO email(user_id,account_id,type,send_email) VALUES (?,?,?,?) RETURNING email_id AS id'
		).bind(owner, user.account.accountId, type, 'Sender@outside.test').first()).id;
		for (const emailId of [await add(user.userId, 1), await add(0, 0), -1]) {
			expect((await json(path, token, 'PUT', { emailId })).code).toBe(404);
		}
		const emailId = await add(user.userId, 0);
		expect((await json(path, token, 'PUT', { emailId, address: 'ignored@example.com', userId: 0 })).code).toBe(200);
		expect((await json(path, token)).data).toEqual(['sender@outside.test']);
		expect((await json(path, token, 'DELETE', { address: 'Sender@outside.test' })).code).toBe(200);
		expect((await json(path, token)).data).toEqual([]);
	});

	it('keeps browser credentials in a scoped cookie and rejects cross-origin and unmarked requests', async () => {
		const password = await init();
		const origin = 'https://example.com';
		const web = (path, method = 'GET', extra = {}, body) => SELF.fetch(origin + '/api' + path, {
			method, headers: { Origin: origin, 'X-Mailplus-Client': 'web', 'Content-Type': 'application/json', ...extra },
			body: body && JSON.stringify(body)
		});
		const response = await web('/login', 'POST', {}, { email: env.admin, password });
		expect(await response.json()).toMatchObject({ code: 200, data: null });
		const cookie = response.headers.get('Set-Cookie');
		for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/api', 'Max-Age=2592000']) {
			expect(cookie).toContain(flag);
		}
		const headers = { Cookie: cookie.split(';')[0] };
		const config = await web('/setting/websiteConfig', 'GET', headers);
		expect((await config.json()).data.authenticated).toBe(true);
		expect(config.headers.get('Cache-Control')).toContain('no-store');
		const infoPath = '/my/loginUserInfo';
		const unmarked = await SELF.fetch(origin + '/api' + infoPath, { headers });
		expect((await unmarked.json()).code).toBe(401);
		expect((await web('/logout', 'DELETE', { ...headers, Origin: 'https://other.example.com' })).status).toBe(403);
		const user = (await (await web(infoPath, 'GET', headers)).json()).data;
		const emailId = await createMail({ userId: user.userId, accountId: user.account.accountId });
		const attachment = await web('/email/attachment?' + new URLSearchParams({ emailId, key: imageKey }), 'GET', headers);
		expect(await attachment.text()).toBe('image bytes');
		const logout = await web('/logout', 'DELETE', headers);
		expect(logout.headers.get('Set-Cookie')).toContain('Max-Age=0');
		expect((await (await web(infoPath, 'GET', headers)).json()).code).toBe(401);
	});

	it('signs out only the requesting device and rejects expired sessions', async () => {
		const password = await init();
		const first = await login(password);
		const second = await login(password);
		const claims = await jwtUtils.verifyToken({ env }, first);
		expect(claims.exp - claims.iat).toBe(30 * 86400);
		expect((await json('/logout', first, 'DELETE')).code).toBe(200);
		expect(await info(first)).toBe(401);
		expect((await json('/logout', first, 'DELETE')).code).toBe(401);
		expect(await info(second)).toBe(200);
		await env.db.prepare('UPDATE login_session SET expires_at = 0').run();
		expect(await info(second)).toBe(401);
	});

	it('initializes sessions automatically on upgrade and requires the current password for self-service changes', async () => {
		const currentPassword = await init();
		await env.db.exec('DROP TRIGGER invalidate_user_sessions');
		await env.db.exec('DROP TABLE login_session');
		const first = await login(currentPassword);
		const second = await login(currentPassword);
		const password = 'next-user-password';
		const change = data => json('/my/resetPassword', first, 'PUT', data);
		expect((await change({ password })).code).not.toBe(200);
		expect((await change({ currentPassword: 'wrong', password })).code).not.toBe(200);
		expect(await info(second)).toBe(200);
		expect((await change({ currentPassword, password })).code).toBe(200);
		expect(await info(first)).toBe(401);
		expect(await info(second)).toBe(401);
		expect(await info(await login(password))).toBe(200);
	});

	it('preserves authorized admin resets and invalidates sessions even if an account is re-enabled', async () => {
		const root = await login(await init());
		const member = await addMember(root, 'member@example.com');
		const password = 'admin-chosen-password';
		expect((await json('/user/setPwd', root, 'PUT', { password, userId: member.userId })).code).toBe(200);
		expect(await info(member.token)).toBe(401);
		const fresh = await login(password, member.email);
		for (const status of [1, 0]) {
			expect((await json('/user/setStatus', root, 'PUT', { userId: member.userId, status })).code).toBe(200);
		}
		expect(await info(fresh)).toBe(401);
		expect(await info(root)).toBe(200);
	});
});

async function addMember(root, email) {
	const password = 'example-password';
	expect((await json('/user/add', root, 'POST', { email, type: 1, password })).code).toBe(200);
	const token = await login(password, email);
	const { userId, account } = (await json('/my/loginUserInfo', token)).data;
	return { token, email, userId, accountId: account.accountId };
}

const imageKey = 'attachments/' + '1'.repeat(32) + '.png';
const docKey = 'attachments/' + '2'.repeat(32) + '.txt';
const imageHtml = '<p>Invoice</p><img src="{{domain}}' + imageKey + '">';
async function createMail(member) {
	const { userId, accountId } = member;
	const { emailId } = await env.db.prepare('INSERT INTO email(user_id, account_id, text) VALUES (?, ?, ?) RETURNING email_id AS emailId')
		.bind(userId, accountId, 'Text <b>only</b> & more').first();
	await attService.addAtt({ env }, [
		{ userId, accountId, emailId, key: imageKey, filename: '图.png', mimeType: 'image/png', type: 1, contentId: '<pic>', content: 'image bytes' },
		{ userId, accountId, emailId, key: docKey, filename: '账单.txt', mimeType: 'text/plain', type: 0, content: 'receipt' }
	]);
	return emailId;
}

describe('file access', () => {
	it('serves public assets, keeps private files scoped to mailbox owners and authorized admins', async () => {
		const root = await login(await init());
		const owner = await addMember(root, 'owner@example.com');
		const other = await addMember(root, 'other@example.com');
		const emailId = await createMail(owner);
		const path = '/email/attachment?' + new URLSearchParams({ emailId, key: docKey });
		expect((await api(path)).status).toBe(401);
		expect((await api(path, other.token)).status).toBe(404);
		expect((await api('/oss/' + docKey)).status).toBe(404);
		expect((await api('/oss/setting:')).status).toBe(404);
		expect((await SELF.fetch('http://example.com/' + docKey)).status).toBe(404);
		const response = await api(path, owner.token);
		expect(response.headers.get('Cache-Control')).toBe('private, no-store');
		expect(response.headers.get('Content-Disposition')).toContain('attachment;');
		expect(await response.text()).toBe('receipt');
		expect(await (await api(path, root)).text()).toBe('receipt');
		const background = 'static/background/' + 'a'.repeat(32) + '.png';
		await env.kv.put(background, 'public');
		expect(await (await api('/oss/' + background)).text()).toBe('public');
		expect(await (await SELF.fetch('http://example.com/' + background)).text()).toBe('public');
		const legacy = '<img src="' + imageKey + '">';
		expect((await attService.toImageUrlHtml({ env }, legacy, other.userId)).imageDataList).toHaveLength(0);
		expect((await attService.toImageUrlHtml({ env }, legacy, owner.userId)).imageDataList).toHaveLength(1);
		await env.db.prepare('DELETE FROM email WHERE email_id = ?').bind(emailId).run();
		expect((await api(path, owner.token)).status).toBe(404);
	});

	it('checks permissions before reading S3 and ignores public object response metadata', async () => {
		const root = await login(await init());
		const owner = await addMember(root, 'owner@example.com');
		const other = await addMember(root, 'other@example.com');
		const emailId = await createMail(owner);
		const config = { bucket: 'test', endpoint: 'example.com', s3AccessKey: 'example', s3SecretKey: 'example' };
		const ctx = actor => ({ env, get: key => key === 'setting' ? config : actor });
		const send = vi.fn(async () => ({
			Body: 'S3 bytes', CacheControl: 'public', ContentType: 'text/html', ContentDisposition: 'inline'
		}));
		const client = vi.spyOn(s3Service, 'client').mockResolvedValue({ send });
		try {
			expect((await privateFile(ctx(other), emailId, docKey)).status).toBe(404);
			expect(send).not.toHaveBeenCalled();
			const result = await privateFile(ctx(owner), emailId, docKey);
			expect(send).toHaveBeenCalledTimes(1);
			expect(result.headers.get('Cache-Control')).toBe('private, no-store');
			expect(result.headers.get('Content-Type')).toBe('application/octet-stream');
			expect(await result.text()).toBe('S3 bytes');
		} finally {
			client.mockRestore();
		}
	});

	it('copies embedded image ownership on internal mail delivery', async () => {
		const root = await login(await init());
		const recipient = await addMember(root, 'other@example.com');
		const { accountId } = (await json('/my/loginUserInfo', root)).data.account;
		expect((await json('/setting/set', root, 'PUT', { send: 0 })).code).toBe(200);
		const sent = await json('/email/send', root, 'POST', {
			accountId, receiveEmail: [recipient.email], subject: 'Embedded image',
			content: '<img src="data:image/png;base64,' + btoa('image bytes') + '">', text: ''
		});
		expect(sent.code).toBe(200);
		const row = await env.db.prepare('SELECT email_id AS emailId, content FROM email WHERE user_id = ?').bind(recipient.userId).first();
		const key = row.content.match(/\{\{domain\}\}(attachments\/[^"]+)/)[1];
		const path = '/email/attachment?' + new URLSearchParams({ emailId: row.emailId, key });
		expect(await (await api(path, recipient.token)).text()).toBe('image bytes');
	});
});

describe('private Telegram previews', () => {
	it('escapes text, limits image access, and rechecks message and binding on every request', async () => {
		const root = await login(await init());
		const member = await addMember(root, 'recipient@example.com');
		const emailId = await createMail(member);
		const version = new Date().toISOString();
		await env.db.prepare("INSERT INTO user_telegram(user_id, authorized, push_enabled, chat_id, updated_at) VALUES (?, 1, 1, '123', ?)").bind(member.userId, version).run();
		const claims = { purpose: 'telegram-preview', userId: member.userId, emailId, version };
		const preview = '/telegram/getEmail/' + await jwtUtils.generateToken({ env }, claims, 86400);
		const text = await api(preview);
		expect(text.status).toBe(200);
		expect(text.headers.get('Cache-Control')).toBe('private, no-store');
		expect(text.headers.get('Content-Security-Policy')).toContain("script-src 'none'");
		expect(text.headers.get('Referrer-Policy')).toBe('no-referrer');
		expect(await text.text()).toContain('Text &lt;b&gt;only&lt;/b&gt; &amp; more');
		await env.db.prepare('UPDATE email SET content = ? WHERE email_id = ?').bind(imageHtml, emailId).run();
		const html = await api(preview);
		const inline = '?image=' + encodeURIComponent(imageKey);
		expect(await html.text()).toContain(inline);
		expect(await (await api(preview + inline)).text()).toBe('image bytes');
		expect((await api(preview + '?image=' + encodeURIComponent(docKey))).status).toBe(404);
		expect((await api('/telegram/getEmail/' + root)).status).toBe(403);
		const expired = await jwtUtils.generateToken({ env }, claims, -1);
		expect((await api('/telegram/getEmail/' + expired)).status).toBe(403);
		await env.db.prepare('UPDATE email SET is_del = 1 WHERE email_id = ?').bind(emailId).run();
		expect((await api(preview)).status).toBe(403);
		await env.db.prepare('UPDATE email SET is_del = 0 WHERE email_id = ?').bind(emailId).run();
		expect((await json('/my/telegram', member.token, 'DELETE')).code).toBe(200);
		const denied = await api(preview);
		expect(denied.status).toBe(403);
		expect(denied.headers.get('Cache-Control')).toBe('private, no-store');
		expect((await api(preview + inline)).status).toBe(403);
	});
});

describe('sensitive settings and delivery', () => {
	it('only reuses a translation key for the same provider and normalized endpoint', async () => {
		const token = await login(await init());
		const save = data => json('/translation/config', token, 'PUT', data);
		const config = { provider: 'openai', baseUrl: 'https://example.com/v1', model: 'first' };
		const saved = await save({ ...config, apiKey: 'first-key' });
		expect(saved.data).toMatchObject({ ...config, hasApiKey: true });
		expect(saved.data.apiKey).toBeUndefined();
		const stored = () => env.db.prepare('SELECT provider, base_url, api_key_cipher FROM translation_config').first();
		const original = await stored();
		expect((await save({ ...config, model: 'second', baseUrl: 'https://EXAMPLE.COM/v1/' })).code).toBe(200);
		expect((await save({ ...config, provider: 'custom', apiKey: '   ' })).code).toBe(400);
		const changed = { ...config, baseUrl: 'https://example.com/other' };
		expect((await save(changed)).code).toBe(400);
		expect(await stored()).toEqual(original);
		expect((await save({ ...changed, apiKey: 'replacement' })).code).toBe(200);
		expect((await stored()).api_key_cipher).not.toBe(original.api_key_cipher);
	});

	it('filters notices on write and when reading legacy settings', async () => {
		const token = await login(await init());
		const noticeContent = '<p style="color:red" onclick="test()"><strong>Hello</strong><img src="x"></p><script>bad()</script>';
		const safe = '<p><strong>Hello</strong></p>';
		expect((await json('/setting/set', token, 'PUT', { noticeContent })).code).toBe(200);
		expect((await env.db.prepare('SELECT notice_content FROM setting').first()).notice_content).toBe(safe);
		const settings = await env.kv.get(KvConst.SETTING, 'json');
		await env.kv.put(KvConst.SETTING, JSON.stringify({ ...settings, noticeContent }));
		expect((await json('/setting/query', token)).data.noticeContent).toBe(safe);
		expect((await json('/setting/websiteConfig')).data.noticeContent).toBe(safe);
	});

	it('drops prepared Telegram messages after suspension, deletion or rebinding', async () => {
		const root = await login(await init());
		const { userId } = await addMember(root, 'queued@example.com');
		await env.db.prepare("INSERT INTO user_telegram(user_id, authorized, push_enabled, chat_id) VALUES (?, 1, 1, '123')").bind(userId).run();
		const c = { env, get: () => ({ tgBotToken: 'test' }) };
		const message = { userId, emailId: 7, text: 'hello' };
		const recipient = await userTelegramService.recipient(c, userId);
		const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"ok":true}'));
		try {
			for (const [status, deleted] of [[1, 0], [0, 1]]) {
				await env.db.prepare('UPDATE user SET status = ?, is_del = ? WHERE user_id = ?').bind(status, deleted, userId).run();
				await telegramService.sendEmailToBot(c, message, recipient);
			}
			await env.db.prepare('UPDATE user SET is_del = 0 WHERE user_id = ?').bind(userId).run();
			await env.db.prepare("UPDATE user_telegram SET chat_id = '456' WHERE user_id = ?").bind(userId).run();
			await telegramService.sendEmailToBot(c, message, recipient);
			expect(send).not.toHaveBeenCalled();
			await telegramService.sendEmailToUser(c, message);
			expect(send).toHaveBeenCalledTimes(1);
			expect(JSON.parse(send.mock.calls[0][1].body).chat_id).toBe('456');
		} finally {
			send.mockRestore();
		}
	});
});
