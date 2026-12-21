import app from '../hono/hono';
import loginService from '../service/login-service';
import result from '../model/result';
import { revokeSession, setSessionCookie } from '../security/session-service';

app.post('/login', async (c) => {
	const token = await loginService.login(c, await c.req.json());
	if (c.get('webSession')) {
		setSessionCookie(c, token);
		return c.json(result.ok());
	}
	return c.json(result.ok({ token }));
});

app.post('/register', async (c) => {
	const registration = await loginService.register(c, await c.req.json());
	return c.json(result.ok(registration));
});

app.delete('/logout', async (c) => {
	await revokeSession(c);
	setSessionCookie(c, null);
	return c.json(result.ok());
});

