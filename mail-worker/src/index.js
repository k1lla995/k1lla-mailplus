import app from './hono/webs';
import { email } from './email/email';
import userService from './service/user-service';
import verifyRecordService from './service/verify-record-service';
import emailService from './service/email-service';
import { publicAsset } from './service/file-access-service';
import analysisService from './service/analysis-service';
import disposableDomainService from './service/disposable-domain-service';
export default {
	 async fetch(req, env, ctx) {

		const url = new URL(req.url)

		if (url.pathname.startsWith('/api/')) {
			url.pathname = url.pathname.replace('/api', '')
			req = new Request(url.toString(), req)
			return app.fetch(req, env, ctx);
		}

		if (url.pathname.startsWith('/attachments/')) return new Response(null, { status: 404 });
		if (url.pathname.startsWith('/static/')) {
			return publicAsset({ env }, url.pathname.slice(1));
		}

		return env.assets.fetch(req);
	},
	email: email,
	async scheduled(c, env, ctx) {
		ctx.waitUntil(disposableDomainService.refresh(env.kv).catch(error => {
			console.error('Disposable-domain update failed, retaining existing rules', error);
		}));
		await verifyRecordService.clearRecord({ env })
		await userService.resetDaySendCount({ env })
		await emailService.completeReceiveAll({ env })
		await emailService.clearExpired({ env })
		await analysisService.refreshEchartsCache({ env })
	},
};
