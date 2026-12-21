import { getCookie, setCookie } from 'hono/cookie';
import constant from '../const/constant';
import jwtUtils from '../utils/jwt-utils';
import BizError from '../error/biz-error';
import { t } from '../i18n/i18n';

const SESSION_COOKIE = 'mailplus_session';

export function setSessionCookie(c, token) {
	if (!c.get('webSession')) return;
	const url = new URL(c.req.url);
	const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
	setCookie(c, SESSION_COOKIE, token || '', {
		httpOnly: true,
		secure: url.protocol === 'https:' || !local,
		sameSite: 'Strict',
		path: '/api',
		maxAge: token ? constant.TOKEN_EXPIRE : 0
	});
}

// Run on initialization, or on first login for an existing installation.
// D1 revokes sessions in the same transaction as the account change.
export async function ensureSessionSchema(db) {
	await db.batch([
		db.prepare(`CREATE TABLE IF NOT EXISTS login_session (
			token TEXT PRIMARY KEY,
			user_id INTEGER NOT NULL REFERENCES user(user_id) ON DELETE CASCADE,
			expires_at INTEGER NOT NULL
		)`),
		db.prepare('CREATE INDEX IF NOT EXISTS idx_session_user ON login_session(user_id)'),
		db.prepare(`CREATE TRIGGER IF NOT EXISTS invalidate_user_sessions
			AFTER UPDATE OF password, salt, status, is_del ON user
			WHEN NEW.password <> OLD.password OR NEW.salt <> OLD.salt
				OR NEW.status <> OLD.status OR NEW.is_del <> OLD.is_del
			BEGIN DELETE FROM login_session WHERE user_id = OLD.user_id; END`)
	]);
}

export async function createSession(c, user) {
	const db = c.env.db;
	const token = crypto.randomUUID();
	const { userId, salt } = user;
	const jwt = await jwtUtils.generateToken(c, { purpose: 'login', userId, token }, constant.TOKEN_EXPIRE);
	// Do not admit an in-flight login if the password changed after verification.
	const insert = () => db.batch([
		db.prepare(`INSERT INTO login_session (token, user_id, expires_at)
			SELECT ?, user_id, unixepoch() + ? FROM user
			WHERE user_id = ? AND salt = ? AND is_del = 0 AND status = 0`)
			.bind(token, constant.TOKEN_EXPIRE, userId, salt),
		db.prepare(`DELETE FROM login_session WHERE user_id = ? AND rowid IN (
			SELECT rowid FROM login_session WHERE user_id = ? ORDER BY rowid DESC LIMIT -1 OFFSET 10
		)`).bind(userId, userId)
	]);
	let result;
	try {
		result = await insert();
	} catch (error) {
		if (!/no such table: (?:main\.)?login_session/i.test(error.message)) throw error;
		await ensureSessionSchema(db);
		result = await insert();
	}
	if (!result[0].meta.changes) throw new BizError(t('authExpired'), 401);
	return jwt;
}

export async function getSession(c) {
	const token = c.get('webSession') ? getCookie(c, SESSION_COOKIE) : c.req.header(constant.TOKEN_HEADER);
	const claims = await jwtUtils.verifyToken(c, token);
	if (claims?.purpose !== 'login' || !claims.exp || !claims.token || !claims.userId) return null;
	const user = await c.env.db.prepare(`SELECT u.user_id AS userId, u.email, u.type, u.active_time AS activeTime
		FROM login_session s JOIN user u ON u.user_id = s.user_id
		WHERE s.token = ? AND s.user_id = ? AND s.expires_at > unixepoch()
			AND u.status = 0 AND u.is_del = 0`).bind(claims.token, claims.userId).first();
	return user ? { user, token: claims.token } : null;
}

export async function revokeSession(c) {
	await c.env.db.prepare('DELETE FROM login_session WHERE user_id = ? AND token = ?')
		.bind(c.get('user').userId, c.get('sessionToken')).run();
}
