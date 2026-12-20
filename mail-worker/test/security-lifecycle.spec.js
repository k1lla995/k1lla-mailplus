import { env, SELF } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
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
