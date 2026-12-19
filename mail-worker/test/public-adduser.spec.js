import { env, SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

const BASE_URL = 'http://example.com/api';
const JWT_SECRET = 'b7f29a1d-18e2-4d3b-941f-f6b2c97c02fd';

async function jsonRequest(path, init) {
	const response = await SELF.fetch(`${BASE_URL}${path}`, init);
	return response.json();
}

async function publicToken() {
	const initialized = await jsonRequest(`/init/${JWT_SECRET}`);
	const token = await jsonRequest('/public/genToken', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'admin@example.com', password: initialized.admin.temporaryPassword })
	});
	return token.data.token;
}

describe('public addUser SQL injection hardening', () => {
	it('stores a malicious User-Agent as data instead of executing it', async () => {
		const token = await publicToken();

		const maliciousUa = "Mozilla/5.0 Chrome/120.0.0.0'); DROP TABLE user;--";

		const response = await jsonRequest('/public/addUser', {
			method: 'POST',
			headers: {
				Authorization: token,
				'content-type': 'application/json',
				'user-agent': maliciousUa
			},
			body: JSON.stringify({
				list: [{ email: 'victim@example.com', password: 'victim-password' }]
			})
		});
		expect(response.code).toBe(200);

		// 注入若生效，user 表将被删除，下面的查询会直接失败
		const created = await env.db.prepare(
			'SELECT os, browser, device, active_ip AS activeIp FROM user WHERE email = ? COLLATE NOCASE'
		).bind('victim@example.com').first();
		expect(created).toBeTruthy();

		const { total } = await env.db.prepare('SELECT COUNT(*) AS total FROM user').first();
		expect(total).toBeGreaterThanOrEqual(2);

		const account = await env.db.prepare(
			'SELECT user_id AS userId FROM account WHERE email = ? COLLATE NOCASE'
		).bind('victim@example.com').first();
		expect(account.userId).toBeGreaterThan(0);
	});
});
