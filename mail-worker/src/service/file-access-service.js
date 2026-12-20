import r2Service from './r2-service';
import permService from './perm-service';
import adminUtils from '../utils/admin-utils';
import { attConst } from '../const/entity-const';

const publicKey = /^static\/(?:background|pwa-icon)\/[a-f0-9]{32}\.(png|jpe?g|webp|gif|bmp|avif|mp4|webm)$/i;
const imageType = /^image\/(?:png|jpeg|webp|gif|bmp|avif)$/i;

export function isAttachmentKey(key) {
	return typeof key === 'string' && /^attachments\/[^/\\\x00-\x1f]+$/.test(key) &&
		key !== 'attachments/.' && key !== 'attachments/..';
}

function unavailable() {
	return new Response(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
}

async function readObject(c, key) {
	try {
		return await r2Service.getObj(c, key);
	} catch (error) {
		if (error.name === 'NoSuchKey' || error.$metadata?.httpStatusCode === 404) return null;
		throw error;
	}
}

// Only app-generated background and icon paths may be read without a session.
export async function publicAsset(c, key) {
	const match = publicKey.exec(key);
	if (!match) return unavailable();
	const obj = await readObject(c, key);
	if (!obj) return unavailable();
	const ext = match[1].toLowerCase();
	const type = ['mp4', 'webm'].includes(ext) ? 'video/' + ext : 'image/' + (ext === 'jpg' ? 'jpeg' : ext);
	return new Response(obj.body, { headers: {
		'Content-Type': type,
		'X-Content-Type-Options': 'nosniff',
		'Cache-Control': 'public, max-age=31536000, immutable'
	} });
}

// A Telegram preview can only request embedded images from its verified message.
export async function privateFile(c, emailId, key, preview = null) {
	if (!Number.isSafeInteger(emailId) || emailId <= 0 || !isAttachmentKey(key)) return unavailable();
	const file = await c.env.db.prepare(`SELECT a.user_id AS userId, a.filename, a.mime_type AS mimeType, a.type
		FROM attachments a JOIN email e ON e.email_id = a.email_id AND e.user_id = a.user_id
		WHERE a.email_id = ? AND a.key = ? ORDER BY a.type DESC LIMIT 1`).bind(emailId, key).first();
	if (!file) return unavailable();

	const mime = imageType.test(file.mimeType) ? file.mimeType.toLowerCase() : 'application/octet-stream';
	if (preview) {
		if (preview.emailId !== emailId || preview.userId !== file.userId ||
			file.type !== attConst.type.EMBED || !imageType.test(mime)) return unavailable();
	} else {
		const actor = c.get('user');
		if (!actor || (actor.userId !== file.userId && !adminUtils.isAdminUser(actor, c.env.admin)
			&& !(await permService.userPermKeys(c, actor.userId)).includes('all-email:query'))) return unavailable();
	}

	const obj = await readObject(c, key);
	if (!obj) return unavailable();
	const filename = encodeURIComponent(file.filename || 'attachment').replace(/'/g, '%27');
	return new Response(obj.body, { headers: {
		'Content-Type': mime,
		'Content-Disposition': (preview ? 'inline' : 'attachment') + "; filename*=UTF-8''" + filename,
		'X-Content-Type-Options': 'nosniff',
		'Content-Security-Policy': "default-src 'none'; sandbox",
		'Cache-Control': 'private, no-store'
	} });
}
