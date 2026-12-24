import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import emailService from '../src/service/email-service';
import userService from '../src/service/user-service';
import { recycleReasonConst } from '../src/const/entity-const';
import { dbInit } from '../src/init/init';
import { email } from '../src/email/email';
import blockedSenders from '../src/service/blocked-sender-service';
import telegramService from '../src/service/telegram-service';

const run = (sql, ...args) => env.db.prepare(sql).bind(...args).run();
const first = (sql, ...args) => env.db.prepare(sql).bind(...args).first();
const sender = 'member@example.com';
const other = 'other@example.com';
let member, root;

beforeAll(async () => {
	const response = await SELF.fetch('http://example.com/api/init/' + env.jwt_secret);
	expect((await response.json()).message).toBe('success');
	root = await first('SELECT user_id AS userId FROM user WHERE email = ?', env.admin);
	member = await first("INSERT INTO user(email,password,salt) VALUES (?, 'pwd', 'salt') RETURNING user_id AS userId", sender);
	const account = await first('INSERT INTO account(user_id,email) VALUES (?,?) RETURNING account_id AS accountId', member.userId, sender);
	member.accountId = account.accountId;
	await run("UPDATE role SET send_type = 'count', send_count = 2 WHERE role_id = 1");
});

function context(send) {
	const setting = { send: 0, domainList: ['@example.com'], resendTokens: { 'example.com': 'test' } };
	return {
		env: { db: env.db, kv: env.kv, admin: env.admin, email: send ? { send } : undefined },
		get: key => key === 'user' ? root : key === 'setting' ? setting : undefined
	};
}

const used = async () => (await first('SELECT send_count FROM user WHERE user_id = ?', member.userId)).send_count;
const sendMail = (c, receiveEmail, extra) => emailService.send(c, {
	accountId: member.accountId, receiveEmail, subject: 'test', content: '<p>test</p>', text: 'test', ...extra
}, member.userId);
const external = ['one@outside.test', 'two@outside.test'];

describe('incoming mailing lists', () => {
	it('blocks only future deliveries for the owner, including other aliases, and stops forwarding', async () => {
		const alias = 'inbox@example.com';
		await run('INSERT INTO account(user_id,email) VALUES (?,?)', root.userId, alias);
		const receive = async (to, from) => {
			const raw = ['From: ' + from, 'To: ' + to, 'Subject: News', '', 'Content'].join('\r\n');
			await email({ to, raw: new Response(raw).body }, env);
			return first('SELECT * FROM email ORDER BY email_id DESC LIMIT 1');
		};
		const original = await receive(env.admin, 'News@outside.test');
		await blockedSenders.block(env.db, root.userId, original.email_id);
		await blockedSenders.block(env.db, root.userId, original.email_id);
		expect(await blockedSenders.list(env.db, root.userId)).toEqual(['news@outside.test']);
		await blockedSenders.unblock(env.db, member.userId, 'news@outside.test');
		const push = vi.spyOn(telegramService, 'sendEmailToUser');
		try {
			const blocked = await receive(alias, 'NEWS@outside.test');
			expect(blocked).toMatchObject({ is_del: 1, recycle_reason: 'blacklist', status: 0 });
			expect(blocked.delete_time).toBeTruthy();
			expect(push).not.toHaveBeenCalled();
		} finally {
			push.mockRestore();
		}
		expect((await receive(env.admin, 'other@outside.test')).is_del).toBe(0);
		expect((await receive(sender, 'news@outside.test')).is_del).toBe(0);
		await blockedSenders.unblock(env.db, root.userId, 'News@outside.test');
		expect((await receive(alias, 'news@outside.test')).is_del).toBe(0);
		expect(await first('SELECT is_del FROM email WHERE email_id = ?', original.email_id)).toEqual({ is_del: 0 });
	});

	it('delivers internal copies independently, preserving the sent copy and other recipients', async () => {
		const account = await first('SELECT account_id FROM account WHERE email = ?', env.admin);
		await run('INSERT INTO email(user_id,account_id,send_email) VALUES (?,?,?)', root.userId, account.account_id, sender);
		const { id } = await first('SELECT MAX(email_id) AS id FROM email');
		await blockedSenders.block(env.db, root.userId, id);
		const [sent] = await sendMail(context(), [env.admin, sender]);
		expect(sent.isDel).toBe(0);
		const { results } = await env.db.prepare('SELECT user_id,is_del,recycle_reason FROM email WHERE email_id > ? ORDER BY email_id').bind(sent.emailId).all();
		expect(results).toEqual([
			{ user_id: root.userId, is_del: 1, recycle_reason: 'blacklist' },
			{ user_id: member.userId, is_del: 0, recycle_reason: null }
		]);
	});

	it('keeps the folded unsubscribe header through delivery, migration and inbox retrieval', async () => {
		const raw = [
			'From: Updates <updates@outside.test>',
			'To: ' + env.admin,
			'Subject: Newsletter',
			'List-Unsubscribe: <mailto:leave@outside.test>,',
			' <https://outside.test/leave?id=abc>',
			'', 'News'
		].join('\r\n');
		await email({ to: env.admin, raw: new Response(raw).body }, env);
		await dbInit.v4_5DB(context());
		const { list } = await emailService.list(context(), { type: 0, allReceive: 1, size: 10 }, root.userId);
		expect(list).toHaveLength(1);
		expect(list[0].listUnsubscribe).toBe('<mailto:leave@outside.test>, <https://outside.test/leave?id=abc>');
		const otherInbox = await emailService.list(context(), { type: 0, allReceive: 1, size: 10 }, member.userId);
		expect(otherInbox.list).toHaveLength(0);
		const admin = await emailService.allList(context(), { size: 10 });
		const latest = await emailService.allEmailLatest(context(), { emailId: 0 });
		for (const row of [admin.list[0], admin.latestEmail, latest[0]]) {
			expect(row.emailId).toBe(list[0].emailId);
			expect(row).not.toHaveProperty('listUnsubscribe');
		}
	});

	it('delivers mail without storing ambiguous or oversized unsubscribe headers', async () => {
		for (const header of [
			'List-Unsubscribe: <https://one.example/>\r\nLIST-UNSUBSCRIBE: <https://two.example/>',
			'List-Unsubscribe: <https://news.example/' + 'a'.repeat(8192) + '>'
		]) {
			const raw = ['From: updates@outside.test', 'To: ' + env.admin, header, '', 'News'].join('\r\n');
			await email({ to: env.admin, raw: new Response(raw).body }, env);
		}
		const { list } = await emailService.list(context(), { type: 0, allReceive: 1, size: 10 }, root.userId);
		expect(list.map(mail => mail.listUnsubscribe)).toEqual([null, null]);
	});
});

describe('outgoing mail quota', () => {
	it('checks individual addresses and single-line headers before reserving quota or sending', async () => {
		const send = vi.fn();
		const c = context(send);
		for (const extra of [
			{ receiveEmail: [external.join(',')] }, { receiveEmail: [null] },
			{ subject: 'Two\r\nlines' }, { name: 'Two\nlines' }, { subject: ['invalid'] }
		]) {
			await expect(sendMail(c, external, extra)).rejects.toMatchObject({ code: 400 });
		}
		await expect(sendMail(c, external, { accountId: -1 })).rejects.toThrow();
		expect(send).not.toHaveBeenCalled();
		expect(await used()).toBe(0);
	});

	it('reserves all recipients atomically before calling the provider', async () => {
		const send = vi.fn(async () => {
			expect(await used()).toBe(2);
			return { messageId: 'accepted' };
		});
		const c = context(send);
		const result = await Promise.allSettled([sendMail(c, external), sendMail(c, external)]);
		expect(result.filter(r => r.status === 'fulfilled')).toHaveLength(1);
		expect(result.find(r => r.status === 'rejected').reason.code).toBe(403);
		expect(send).toHaveBeenCalledTimes(1);
		expect(await used()).toBe(2);
	});

	it('checks attachment limits up front and refunds thrown and returned provider failures', async () => {
		const send = vi.fn().mockRejectedValue(new Error('offline'));
		const c = context(send);
		await expect(sendMail(c, external, { attachments: Array(11).fill({}) })).rejects.toThrow();
		expect(send).not.toHaveBeenCalled();
		await expect(sendMail(c, external)).rejects.toThrow('offline');
		expect(await used()).toBe(0);
		const resend = vi.spyOn(emailService, 'sendByResend').mockResolvedValue({ error: { message: 'refused' } });
		try {
			await expect(sendMail(context(), external)).rejects.toThrow('refused');
			expect(await used()).toBe(0);
		} finally {
			resend.mockRestore();
		}
	});

	it('keeps the charge after provider acceptance even if saving the sent copy fails', async () => {
		await run("CREATE TRIGGER reject_copy BEFORE INSERT ON email BEGIN SELECT RAISE(ABORT, 'copy failed'); END");
		await expect(sendMail(context(async () => ({ messageId: 'accepted' })), external)).rejects.toThrow();
		expect(await used()).toBe(2);
	});

	it.each(['daily', 'manual'])('does not refund a previous reservation after a %s reset', async reset => {
		await run("UPDATE role SET send_type = 'day' WHERE role_id = 1");
		const c = context(async () => {
			if (reset === 'daily') await userService.resetDaySendCount(c);
			else await userService.resetSendCount(c, member);
			expect(await used()).toBe(0);
			await sendMail(c, [sender]);
			throw new Error('late failure');
		});
		await expect(sendMail(c, external)).rejects.toThrow('late failure');
		expect(await used()).toBe(1);
		await expect(sendMail(c, external)).rejects.toMatchObject({ code: 403 });
	});

	it('refunds only undelivered internal recipients on partial failure', async () => {
		await run(`CREATE TRIGGER reject_second BEFORE INSERT ON email WHEN NEW.to_email = '${other}'
			BEGIN SELECT RAISE(ABORT, 'second failed'); END`);
		await expect(sendMail(context(), [sender, other])).rejects.toThrow();
		expect(await used()).toBe(1);
	});

	it('leaves unlimited and internal-only roles unmetered', async () => {
		await run("UPDATE role SET send_type = 'internal' WHERE role_id = 1");
		await sendMail(context(), [sender]);
		await expect(sendMail(context(), external)).rejects.toMatchObject({ code: 403 });
		await run("UPDATE role SET send_type = 'count', send_count = 0 WHERE role_id = 1");
		await sendMail(context(async () => ({ messageId: 'accepted' })), external);
		expect(await used()).toBe(0);
	});
});

async function seedMail(count, userId = member.userId, age = '-31 days') {
	await run(`WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n < ?)
		INSERT INTO email(user_id,account_id,is_del,delete_time,recycle_reason)
		SELECT ?, ?, 1, datetime('now', ?), 'recent_delete' FROM ids`, count, userId, member.accountId, age);
	return (await first('SELECT MAX(email_id) AS id FROM email')).id;
}

async function attach(userId, emailId, key) {
	await run('INSERT INTO attachments(user_id, account_id, email_id, key) VALUES (?, ?, ?, ?)',
		userId, member.accountId, emailId, key);
	await env.kv.put(key, 'file');
}

describe('user deletion and recovery', () => {
	it('upgrades without resetting existing quotas or deleting recoverable users’ data', async () => {
		await run('ALTER TABLE user DROP COLUMN send_count_epoch');
		await run('UPDATE user SET send_count = 1, is_del = 1 WHERE user_id = ?', member.userId);
		await run('INSERT INTO contact(user_id,email) VALUES (?,?), (99999,?)', member.userId, other, sender);
		await run('INSERT INTO translation_config(user_id) VALUES (99999)');
		await dbInit.v4_4DB(context());
		await dbInit.v4_4DB(context());
		expect(await used()).toBe(1);
		expect(await first('SELECT COUNT(*) AS n FROM translation_config')).toEqual({ n: 0 });
		expect(await first('SELECT COUNT(*) AS n FROM contact')).toEqual({ n: 1 });
		expect(await first('SELECT user_id FROM contact')).toEqual({ user_id: member.userId });
	});

	it('rolls back the entire database cleanup if a dependent deletion fails', async () => {
		await seedMail(1);
		await run('INSERT INTO contact(user_id,email) VALUES (?,?)', member.userId, other);
		await run("CREATE TRIGGER block_delete BEFORE DELETE ON user BEGIN SELECT RAISE(ABORT, 'blocked'); END");
		await expect(userService.physicsDelete(context(), { userIds: String(member.userId) })).rejects.toThrow();
		expect(await first('SELECT COUNT(*) AS n FROM contact')).toEqual({ n: 1 });
		expect(await first('SELECT COUNT(*) AS n FROM email')).toEqual({ n: 1 });
	});

	it('keeps normal mail and all trash reasons and timestamps unchanged during full recovery', async () => {
		for (const reason of Object.values(recycleReasonConst)) {
			const id = await seedMail(1, member.userId, '-1 day');
			await run('UPDATE email SET recycle_reason = ? WHERE email_id = ?', reason, id);
		}
		await run('INSERT INTO email(user_id, account_id) VALUES (?,?)', member.userId, member.accountId);
		const states = async () => (await env.db.prepare('SELECT email_id,is_del,delete_time,recycle_reason FROM email ORDER BY email_id').all()).results;
		const before = await states();
		await userService.delete(context(), member.userId);
		await userService.restore(context(), { userId: member.userId, type: 1 });
		expect(await userService.selectById(context(), member.userId)).toBeTruthy();
		expect(await states()).toEqual(before);
	});

	it('purges private records and sessions while preserving other users and shared resources', async () => {
		const id = member.userId;
		const mail = await seedMail(1);
		const retained = await seedMail(1, root.userId);
		await attach(id, mail, 'attachments/private');
		await attach(id, mail, 'attachments/shared');
		await attach(root.userId, retained, 'attachments/shared');
		await run('INSERT INTO star(user_id, email_id) VALUES (?,?)', id, mail);
		await run('INSERT INTO contact(user_id, email) VALUES (?,?), (?,?)', id, other, root.userId, sender);
		await run('INSERT INTO translation_config(user_id) VALUES (?)', id);
		await run('INSERT INTO user_telegram(user_id) VALUES (?)', id);
		await run('INSERT INTO blocked_sender(user_id,address) VALUES (?,?)', id, other);
		await run("INSERT INTO telegram_binding(code_hash,user_id,expires_at) VALUES ('code',?,CURRENT_TIMESTAMP)", id);
		await run("INSERT INTO login_session(token,user_id,expires_at) VALUES ('token',?,0)", id);
		await run("INSERT INTO reg_key(code,user_id) VALUES ('invite',?)", id);
		await run('UPDATE role SET user_id = ? WHERE role_id = 1', id);
		await env.kv.put('auth-uid:' + id, 'session');
		await userService.physicsDelete(context(), { userIds: String(id) });
		for (const table of ['user', 'account', 'email', 'star', 'attachments', 'contact', 'translation_config',
			'user_telegram', 'telegram_binding', 'login_session', 'blocked_sender']) {
			expect(await first(`SELECT 1 FROM ${table} WHERE user_id = ?`, id), table).toBeNull();
		}
		expect(await first("SELECT user_id FROM reg_key WHERE code = 'invite'")).toEqual({ user_id: 0 });
		expect(await first('SELECT user_id FROM role WHERE role_id = 1')).toEqual({ user_id: null });
		expect(await first('SELECT email FROM contact WHERE user_id = ?', root.userId)).toEqual({ email: sender });
		expect(await env.kv.get('auth-uid:' + id)).toBeNull();
		expect(await env.kv.get('attachments/private')).toBeNull();
		expect(await env.kv.get('attachments/shared')).toBe('file');
	});
});

describe('trash cleanup', () => {
	it('bounds automatic cleanup and hides the backlog until the next run', async () => {
		const expired = await seedMail(2501);
		const recent = await seedMail(1, member.userId, '-25 days');
		const c = context();
		const page = await emailService.recycleList(c, {}, member.userId);
		expect(page).toMatchObject({ autoCleaned: 2500, total: 1, expiringCount: 1 });
		expect(page.list.map(row => row.emailId)).toEqual([recent]);
		const results = await emailService.search(c, { includeRecycle: true }, member.userId);
		expect(results.map(row => row.emailId)).toEqual([recent]);
		expect(await emailService.restore(c, { emailIds: expired }, member.userId)).toBe(0);
		expect(await emailService.clearExpired(c)).toBe(1);
	});

	it('cleans multiple batches with stars and shared attachments, scoped by owner and age', async () => {
		const last = await seedMail(1001);
		const recent = await seedMail(1, member.userId, '-2 days');
		await seedMail(1, root.userId);
		await run('INSERT INTO star(user_id, email_id) SELECT user_id, email_id FROM email');
		await attach(member.userId, last - 1000, 'attachments/expired');
		await attach(member.userId, last, 'attachments/expired');
		await attach(member.userId, last, 'attachments/shared');
		await attach(member.userId, recent, 'attachments/shared');
		const c = context();
		expect(await emailService.clearExpired(c, member.userId)).toBe(1001);
		expect(await first('SELECT COUNT(*) AS n FROM star')).toEqual({ n: 2 });
		expect(await first('SELECT email_id FROM attachments')).toEqual({ email_id: recent });
		expect(await env.kv.get('attachments/expired')).toBeNull();
		expect(await env.kv.get('attachments/shared')).toBe('file');
		expect(await emailService.clearExpired(c)).toBe(1);
		expect(await emailService.clearExpired(c)).toBe(0);
		expect(await emailService.clearRecycle(c, member.userId)).toBe(1);
		expect(await env.kv.get('attachments/shared')).toBeNull();
	});

	it('handles selections over 100 IDs and never permanently deletes live or other users’ mail', async () => {
		const last = await seedMail(150, member.userId, '-1 day');
		const foreign = await seedMail(1, root.userId, '-1 day');
		const emailIds = Array.from({ length: 150 }, (_, i) => last - i).concat(foreign).join(',');
		const c = context();
		expect(await emailService.restore(c, { emailIds }, member.userId)).toBe(150);
		await emailService.delete(c, { emailIds }, member.userId);
		await emailService.restore(c, { emailIds: last }, member.userId);
		expect(await emailService.permanentDelete(c, { emailIds }, member.userId)).toBe(149);
		expect(await first('SELECT COUNT(*) AS n FROM email')).toEqual({ n: 2 });
	});
});
