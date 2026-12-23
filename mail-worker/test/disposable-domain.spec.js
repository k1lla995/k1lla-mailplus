import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src';
import { disposableDomains } from '../src/const/disposable-domains';
import KvConst from '../src/const/kv-const';
import analysisService from '../src/service/analysis-service';
import disposableDomainService from '../src/service/disposable-domain-service';
import emailService from '../src/service/email-service';
import userService from '../src/service/user-service';
import verifyRecordService from '../src/service/verify-record-service';

describe('disposable-domain service', () => {
	it('matches known disposable domains regardless of case', () => {
		expect(disposableDomainService.isDisposable('sender@10minutemail.com')).toBe(true);
		expect(disposableDomainService.isDisposable('SENDER@10MINUTEMAIL.COM')).toBe(true);
	});

	it('matches subdomains listed under a disposable parent domain', () => {
		expect(disposableDomainService.isDisposable('sender@mail.10minutemail.com')).toBe(true);
	});

	it('does not classify ordinary email domains as disposable', () => {
		expect(disposableDomainService.isDisposable('sender@example.com')).toBe(false);
	});
});

describe('daily disposable-domain updates', () => {
	const revision = 'a'.repeat(40);
	const key = KvConst.DISPOSABLE_DOMAINS;
	const list = [...disposableDomains].filter(domain => domain !== '10minutemail.com');
	const body = ['# blocklist', ' NEW.EXAMPLE ', 'new.example', ...list].join('\r\n');

	afterEach(() => vi.restoreAllMocks());

	it('publishes one normalized snapshot, applies removals and skips an unchanged revision', async () => {
		const fetch = vi.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(Response.json({ sha: revision }))
			.mockResolvedValueOnce(new Response(body))
			.mockResolvedValueOnce(Response.json({ sha: revision }));
		const kv = { get: env.kv.get.bind(env.kv), put: vi.fn(env.kv.put.bind(env.kv)) };
		expect(await disposableDomainService.getDomains(kv)).toBe(disposableDomains);
		await disposableDomainService.refresh(kv);
		expect(fetch).toHaveBeenNthCalledWith(2, expect.stringContaining('disposable_email_blocklist.conf?ref=' + revision),
			expect.objectContaining({ headers: expect.objectContaining({ Accept: 'application/vnd.github.raw+json' }) }));
		const snapshot = await env.kv.get(key, 'json');
		expect(snapshot.revision).toBe(revision);
		expect(snapshot.domains).toHaveLength(list.length + 1);
		const active = await disposableDomainService.getDomains(kv);
		expect(disposableDomainService.isDisposable('sender@sub.NEW.example', active)).toBe(true);
		expect(disposableDomainService.isDisposable('sender@10minutemail.com', active)).toBe(false);
		await disposableDomainService.refresh(kv);
		expect(kv.put).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it('loads KV on a cold start and refreshes an expired cache without contacting GitHub', async () => {
		const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
		const get = vi.fn().mockResolvedValue(JSON.stringify({ revision, domains: [...list, 'new.example'] }));
		const kv = { get };
		const first = await disposableDomainService.getDomains(kv);
		expect(first.has('new.example')).toBe(true);
		expect(await disposableDomainService.getDomains(kv)).toBe(first);
		expect(get).toHaveBeenCalledTimes(1);
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301000);
		get.mockResolvedValueOnce(JSON.stringify({ revision: 'b'.repeat(40), domains: list }));
		expect((await disposableDomainService.getDomains(kv)).has('new.example')).toBe(false);
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([new Response('new.example'), new Response(body + '\n<html>'), new Response(null, { status: 503 })])
		('keeps the previous version on a truncated, invalid or failed download (%#)', async response => {
			const old = JSON.stringify({ revision, domains: list });
			const kv = { get: vi.fn().mockResolvedValue(old), put: vi.fn() };
			vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ sha: 'b'.repeat(40) })).mockResolvedValueOnce(response);
			await expect(disposableDomainService.refresh(kv)).rejects.toThrow();
			expect(kv.put).not.toHaveBeenCalled();
		});

	it('does not activate a list if KV publication fails', async () => {
		const kv = { get: vi.fn().mockResolvedValue(null), put: vi.fn().mockRejectedValue(new Error('write failed')) };
		vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ sha: revision })).mockResolvedValueOnce(new Response(body));
		await expect(disposableDomainService.refresh(kv)).rejects.toThrow('write failed');
		expect(await disposableDomainService.getDomains(kv)).toBe(disposableDomains);
	});

	it('uses the bundled domains if KV is missing, malformed or unavailable', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		for (const get of [vi.fn().mockResolvedValue(null), vi.fn().mockResolvedValue('{'), vi.fn().mockRejectedValue(new Error('offline'))]) {
			expect(await disposableDomainService.getDomains({ get })).toBe(disposableDomains);
		}
	});

	it('isolates an upstream outage from the other scheduled tasks', async () => {
		const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(verifyRecordService, 'clearRecord').mockResolvedValue();
		vi.spyOn(userService, 'resetDaySendCount').mockResolvedValue();
		vi.spyOn(emailService, 'completeReceiveAll').mockResolvedValue();
		vi.spyOn(emailService, 'clearExpired').mockResolvedValue();
		const analysis = vi.spyOn(analysisService, 'refreshEchartsCache').mockResolvedValue();
		const ctx = createExecutionContext();
		await worker.scheduled({}, env, ctx);
		await waitOnExecutionContext(ctx);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(analysis).toHaveBeenCalledTimes(1);
	});
});
