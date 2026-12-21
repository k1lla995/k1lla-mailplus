import { Hono } from 'hono';
const app = new Hono();

import result from '../model/result';
import { cors } from 'hono/cors';

// Only an explicitly configured frontend may make credentialed cross-origin requests.
// Keep token-based API clients independent of browser cookies.
const apiCors = cors();
const webCors = cors({ origin: (origin, c) => origin === c.env.web_origin ? origin : null, credentials: true });

app.use('*', async (c, next) => {
	const origin = c.req.header('Origin');
	const trustedFrontend = origin && origin !== 'null' && origin === c.env.web_origin;
	if (c.req.header('X-Mailplus-Client') === 'web') {
		if (origin && origin !== new URL(c.req.url).origin && !trustedFrontend) {
			return c.json(result.fail('Invalid request origin', 403), 403);
		}
		c.set('webSession', true);
		c.header('Cache-Control', 'private, no-store');
	}
	return trustedFrontend ? webCors(c, next) : apiCors(c, next);
});

app.onError((err, c) => {
	if (err.name === 'BizError') {
		console.log(err.message);
	} else {
		console.error(err);
	}

	if (err.message === `Cannot read properties of undefined (reading 'get')`) {
		return c.json(result.fail('KV数据库未绑定 KV database not bound',502));
	}

	if (err.message === `Cannot read properties of undefined (reading 'put')`) {
		return c.json(result.fail('KV数据库未绑定 KV database not bound',502));
	}

	if (err.message === `Cannot read properties of undefined (reading 'prepare')`) {
		return c.json(result.fail('D1数据库未绑定 D1 database not bound',502));
	}

	return c.json(result.fail(err.message, err.code));
});

export default app;


