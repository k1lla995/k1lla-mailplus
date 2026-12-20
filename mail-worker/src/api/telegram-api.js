import app from '../hono/hono';
import telegramService from '../service/telegram-service';
import emailTextTemplate from '../template/email-text';
import emailHtmlTemplate, { previewPolicy } from '../template/email-html';
import { privateFile } from '../service/file-access-service';

app.get('/telegram/getEmail/:token', async (c) => {
	c.header('Cache-Control', 'private, no-store');
	c.header('Referrer-Policy', 'no-referrer');
	c.header('X-Content-Type-Options', 'nosniff');
	c.header('Content-Security-Policy', previewPolicy);
	const mail = await telegramService.preview(c, c.req.param('token'));
	if (!mail) return c.text('Preview unavailable', 403);
	const key = c.req.query('image');
	if (key !== undefined) return privateFile(c, mail.emailId, key, mail);
	return c.html(mail.content ? emailHtmlTemplate(mail.content) : emailTextTemplate(mail.text));
});

app.post('/telegram/webhook', async (c) => {
	await telegramService.handleWebhook(c, await c.req.json());
	return c.json({ ok: true });
});

