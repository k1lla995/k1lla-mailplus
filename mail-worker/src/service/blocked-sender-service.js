import { emailConst } from '../const/entity-const';
import BizError from '../error/biz-error';
import { t } from '../i18n/i18n';
import verifyUtils from '../utils/verify-utils';

export function ensureBlockedSenderSchema(db) {
	return db.prepare('CREATE TABLE IF NOT EXISTS blocked_sender (' +
		'user_id INTEGER NOT NULL REFERENCES user(user_id) ON DELETE CASCADE, ' +
		'address TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY (user_id, address))').run();
}

// Already-initialized mailboxes can receive mail before the next migration runs.
async function withTable(db, query) {
	try {
		return await query();
	} catch (error) {
		if (!/no such table: (?:main\.)?blocked_sender\b/i.test(error.message)) throw error;
		await ensureBlockedSenderSchema(db);
		return query();
	}
}

function normalizeAddress(address) {
	const value = typeof address === 'string' ? address.trim().toLowerCase() : '';
	if (value.length > 254 || !verifyUtils.isEmail(value)) throw new BizError(t('notEmail'), 400);
	return value;
}

const blockedSenders = {
	async list(db, userId) {
		const { results } = await withTable(db, () => db.prepare(
			'SELECT address FROM blocked_sender WHERE user_id = ? ORDER BY address'
		).bind(userId).all());
		return results.map(row => row.address);
	},

	async block(db, userId, emailId) {
		if (!Number.isSafeInteger(emailId) || emailId <= 0) throw new BizError(t('notExist'), 404);
		const mail = await db.prepare(
			'SELECT send_email FROM email WHERE email_id = ? AND user_id = ? AND type = ?'
		).bind(emailId, userId, emailConst.type.RECEIVE).first();
		if (!mail) throw new BizError(t('notExist'), 404);
		const address = normalizeAddress(mail.send_email);
		await withTable(db, () => db.prepare(
			'INSERT INTO blocked_sender (user_id, address) VALUES (?, ?) ON CONFLICT DO NOTHING'
		).bind(userId, address).run());
		return address;
	},

	async unblock(db, userId, address) {
		const value = normalizeAddress(address);
		await withTable(db, () => db.prepare(
			'DELETE FROM blocked_sender WHERE user_id = ? AND address = ?'
		).bind(userId, value).run());
		return value;
	},

	async blockedRecipients(db, userIds, sender) {
		if (!userIds.length || !sender) return new Set();
		const { results } = await withTable(db, () => db.prepare(
			'SELECT user_id FROM blocked_sender WHERE user_id IN (SELECT value FROM json_each(?)) AND address = ?'
		).bind(JSON.stringify(userIds), sender.trim()).all());
		return new Set(results.map(row => row.user_id));
	}
};

export default blockedSenders;
