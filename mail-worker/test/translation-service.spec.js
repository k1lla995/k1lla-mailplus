import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { dbInit } from '../src/init/init';
import { parseHTML } from 'linkedom';
import emailUtils from '../src/utils/email-utils';
import translationService, {
	buildTranslationResult,
	createTranslationSource,
	parseTranslation,
	responseFormats,
	splitTranslationChunks
} from '../src/translation/translation-service';

function configContext(row) {
	return {
		env: {
			db: {
				prepare: () => ({
					bind: () => ({ first: async () => row })
				})
			}
		}
	};
}

describe('translation provider model discovery', () => {
	it('loads and normalizes models from an OpenAI-compatible upstream', async () => {
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: [{ id: 'z-model' }, { id: 'a-model' }, { id: 'a-model' }] }), { status: 200 }));
		await expect(translationService.listModels(configContext(null), 1, {
			provider: 'custom', baseUrl: 'https://example.com/v1', apiKey: 'Bearer test-key'
		})).resolves.toEqual({ models: ['a-model', 'z-model'] });
		expect(fetchMock).toHaveBeenCalledWith('https://example.com/v1/models', expect.objectContaining({ method: 'GET', headers: expect.objectContaining({ authorization: 'Bearer test-key' }) }));
		fetchMock.mockRestore();
	});

	it('does not send a saved key to a different Base URL', async () => {
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: [{ id: 'public-model' }] }), { status: 200 }));
		const savedRow = { provider: 'openai', base_url: 'https://saved.example/v1', model: 'saved-model', default_target_language: 'Chinese', api_key_cipher: 'encrypted-key' };
		await expect(translationService.listModels(configContext(savedRow), 1, {
			provider: 'openai', baseUrl: 'https://new.example/v1'
		})).resolves.toEqual({ models: ['public-model'] });
		expect(fetchMock).toHaveBeenCalledWith('https://new.example/v1/models', expect.objectContaining({ headers: { accept: 'application/json' } }));
		fetchMock.mockRestore();
	});

	it('explains that a new Base URL needs its own API key when the upstream rejects an anonymous request', async () => {
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), { status: 401 }));
		const savedRow = { provider: 'openai', base_url: 'https://saved.example/v1', model: 'saved-model', default_target_language: 'Chinese', api_key_cipher: 'encrypted-key' };
		await expect(translationService.listModels(configContext(savedRow), 1, {
			provider: 'openai', baseUrl: 'https://new.example/v1'
		})).rejects.toThrow('Translation provider requires an API key to load models');
		fetchMock.mockRestore();
	});

	it('does not send a replacement key to the previous URL when switching providers', async () => {
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [] }));
		try {
			const savedRow = { provider: 'custom', base_url: 'https://old.example/v1', api_key_cipher: 'saved' };
			await translationService.listModels(configContext(savedRow), 1, { provider: 'openai', apiKey: 'new-key' });
			expect(fetchMock).toHaveBeenCalledWith('https://api.openai.com/v1/models', expect.objectContaining({
				redirect: 'error', headers: expect.objectContaining({ authorization: 'Bearer new-key' })
			}));
			await expect(translationService.listModels(configContext(savedRow), 1, {
				provider: 'custom', baseUrl: '', apiKey: 'new-key'
			})).rejects.toThrow('Base URL is required');
			expect(fetchMock).toHaveBeenCalledTimes(1);
		} finally {
			fetchMock.mockRestore();
		}
	});

	it('uses Anthropic model-list authentication and endpoint', async () => {
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: [{ id: 'claude-current' }] }), { status: 200 }));
		await expect(translationService.listModels(configContext(null), 1, {
			provider: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'test-key'
		})).resolves.toEqual({ models: ['claude-current'] });
		expect(fetchMock).toHaveBeenCalledWith('https://api.anthropic.com/v1/models', expect.objectContaining({ headers: expect.objectContaining({ 'x-api-key': 'test-key' }) }));
		fetchMock.mockRestore();
	});

	it.each(['deepseek', 'mimo', 'anthropic'])('does not hardcode a %s model', async provider => {
		const baseRow = {
			provider,
			base_url: '',
			default_target_language: 'Chinese',
			api_key_cipher: 'saved-key'
		};

		await expect(translationService.getConfig(configContext({ ...baseRow, model: '' }), 1))
			.resolves.toMatchObject({ provider, model: '' });
	});
});

describe('translation response parsing', () => {
	const source = { subject: 'Welcome', text: 'Please verify your account.' };

	it('accepts a complete structured translation', () => {
		expect(parseTranslation('{"subject":"欢迎","body":"请验证您的帐户。"}', source)).toEqual({
			subject: '欢迎',
			text: '请验证您的帐户。'
		});
	});

	it('accepts parsed objects and common gateway field aliases', () => {
		expect(parseTranslation({ translated_subject: '欢迎', translated_body: '请验证您的帐户。' }, source)).toEqual({
			subject: '欢迎',
			text: '请验证您的帐户。'
		});
		expect(parseTranslation('请验证您的帐户。', source)).toEqual({
			subject: source.subject,
			text: '请验证您的帐户。'
		});
		expect(parseTranslation('第一行\n第二行', source)?.text).toBe('第一行\n第二行');
		expect(parseTranslation('翻译结果如下：\nBody: 请验证您的帐户。', source)?.text).toBe('翻译结果如下：\nBody: 请验证您的帐户。');
	});

	it('preserves literal escape sequences in translated content', () => {
		const body = String.raw`const value = "quoted";\nconst tab = \t;\nconst path = C:\new\test;`;
		const result = parseTranslation(JSON.stringify({ subject: 'Welcome', body }), source);
		expect(result?.text).toBe(body);
		expect(parseTranslation(String.raw`Code: \n\t\"`, source)?.text).toBe(String.raw`Code: \n\t\"`);
	});

	it('rejects the common English refusal fallback', () => {
		expect(parseTranslation("Sorry, I can't respond to that. Let's try another topic.", source)).toBeNull();
		expect(parseTranslation('{"subject":"Welcome","body":"很抱歉，我似乎无法对此做出响应。让我们尝试其他主题"}', source)).toBeNull();
	});

	it('decodes a JSON-encoded JSON object but rejects malformed JSON fragments', () => {
		expect(parseTranslation(JSON.stringify('{"subject":"欢迎","body":"请验证您的帐户。"}'), source)).toEqual({
			subject: '欢迎',
			text: '请验证您的帐户。'
		});
		expect(parseTranslation('{"subject":"欢迎","body":"请验证您的帐户。"}{"subject":"欢迎"}', source)).toBeNull();
	});

	it('does not pass a provider refusal through as email content', () => {
		expect(parseTranslation('抱歉，我似乎无法就此话题进行聊天。让我们尝试其他主题。', source)).toBeNull();
		expect(parseTranslation('很抱歉，我似乎无法对此做出响应。让我们尝试其他主题', source)).toBeNull();
		expect(parseTranslation('{"subject":"欢迎","body":"抱歉，我似乎无法就此话题进行聊天。"}', source)).toBeNull();
	});

	it('removes an exact duplicated response without altering normal repeated lines', () => {
		const result = parseTranslation('{"subject":"欢迎","body":"这是一段足够长的翻译内容，用于验证模型重复完整响应时的清理逻辑。\\n这是一段足够长的翻译内容，用于验证模型重复完整响应时的清理逻辑。"}', source);
		expect(result?.text).toBe('这是一段足够长的翻译内容，用于验证模型重复完整响应时的清理逻辑。');
		const repeated = parseTranslation('{"subject":"欢迎","body":"第一段\\n第一段\\n第二段\\n第二段"}', source);
		expect(repeated?.text).toBe('第一段\n第一段\n第二段\n第二段');
	});

	it('splits long source text without dropping content', () => {
		const input = '第一行\n第二行\n第三行';
		const chunks = splitTranslationChunks(input, 5);
		expect(chunks.join('\n')).toBe(input);
		expect(chunks.every(chunk => chunk.length <= 5)).toBe(true);
	});

	it('applies a structured-output fallback chain to every provider', () => {
		for (const provider of ['openai', 'deepseek', 'mimo', 'qwen', 'anthropic', 'custom']) {
			const formats = responseFormats({ provider });
			expect(formats.at(-1)).toBeNull();
			expect(formats.slice(0, -1)).toContainEqual(expect.stringMatching(/^json_(?:schema|object)$/));
		}
		expect(responseFormats({ provider: 'openai' })).toEqual(['json_schema', 'json_object', null]);
		expect(responseFormats({ provider: 'anthropic' })).toEqual(['json_schema', null]);
	});
});

describe('HTML email translation', () => {
	it('rebuilds translated text into the original HTML without changing links or layout', () => {
		const href = 'https://example.com/verify?token=abc&lang=en';
		const html = `<table role="presentation" style="width:600px"><tbody><tr><td><a href="${href.replace('&', '&amp;')}" style="display:inline-block;background:#1264a3;color:#fff">Verify <strong>now</strong></a></td><td><img src="https://example.com/logo.png" width="120" alt="Logo"></td></tr></tbody></table><div style="display:none">Hidden preheader</div>`;
		const source = createTranslationSource('Welcome', html);

		expect(source.segments.map(segment => segment.text)).toEqual(['Verify', 'now']);
		const translated = parseTranslation(JSON.stringify({
			subject: '欢迎',
			segments: source.segments.map(segment => ({
				id: segment.id,
				text: segment.text === 'Verify' ? '验证' : '现在'
			}))
		}), source);
		const result = buildTranslationResult(source, translated);
		const { document } = parseHTML(`<!DOCTYPE html><html><body>${result.html}</body></html>`);
		const link = document.querySelector('a');

		expect(result.subject).toBe('欢迎');
		expect(link.getAttribute('href')).toBe(href);
		expect(link.getAttribute('style')).toBe('display:inline-block;background:#1264a3;color:#fff');
		expect(link.textContent).toBe('验证 现在');
		expect(document.querySelector('table').getAttribute('role')).toBe('presentation');
		expect(document.querySelector('img').getAttribute('src')).toBe('https://example.com/logo.png');
		expect(document.querySelector('div').textContent).toBe('Hidden preheader');
		expect(result.text).toContain(`<${href}>`);
	});

	it('rejects incomplete segment responses instead of dropping HTML text', () => {
		const source = createTranslationSource('Welcome', '<p>Hello <a href="https://example.com">account</a></p>');
		const incomplete = JSON.stringify({ subject: '欢迎', segments: [{ id: 0, text: '你好' }] });
		expect(parseTranslation(incomplete, source)).toBeNull();
	});

	it('keeps link destinations in the plain-text HTML fallback', () => {
		expect(emailUtils.htmlToText('<p>Open <a href="https://example.com/reset">your account</a>.</p>'))
			.toContain('your account <https://example.com/reset>');
	});
});

describe('translation fidelity', () => {
	it.each(['<body><p>Hello</p></body>', '<html><head><title>Skip me</title></head><p>Hello</p></html>'])('translates a partial document %s', html => {
		const source = createTranslationSource('', html);
		expect(source.segments).toEqual([{ id: 0, text: 'Hello' }]);
		const result = buildTranslationResult(source, { subject: '', segments: [{ id: 0, text: '你好' }] });
		expect(result.html).toContain('<p>你好</p>');
		expect(result.text).toBe('你好');
	});

	it('uses the plain alternative when HTML has no visible text', () => {
		expect(createTranslationSource('Test', 'Fallback', '<img src="logo"><div hidden>Skip</div>'))
			.toEqual({ subject: 'Test', text: 'Fallback' });
	});

	it('preserves legitimate customer service replies and long repeated lines', () => {
		const line = 'Sorry, we cannot assist with your order until Monday.';
		const body = ['Hello', line, line, 'Thanks'].join('\n');
		expect(parseTranslation({ body }, { text: 'Original' }).text).toBe(body);
		expect(parseTranslation({ body: line }, { text: 'Original' }).text).toBe(line);
		const source = createTranslationSource('', '<p>Original</p>');
		const reply = '很抱歉，我们无法处理您上周提交的订单，请联系客服。';
		expect(parseTranslation({ segments: [{ id: 0, text: reply }] }, source).text).toBe(reply);
	});

	it('unwraps an encoded translation instead of displaying its JSON as the body', () => {
		const translation = JSON.stringify({ subject: 'Title', body: 'Body' });
		expect(parseTranslation({ translation }, { subject: 'Original', text: 'Original' }))
			.toEqual({ subject: 'Title', text: 'Body' });
	});
});

describe('translation service with local D1 storage', () => {
	const c = { env: { db: env.db, jwt_secret: 'local-test' } };
	const config = { provider: 'custom', baseUrl: 'https://relay.example/v1', model: 'mock', apiKey: 'mock-key' };
	let upstream;

	beforeEach(async () => {
		await dbInit.v4_3DB(c);
		await translationService.saveConfig(c, 1, config);
		upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
			if (options.method === 'GET') return Response.json({ data: [{ id: 'mock' }] });
			const request = JSON.parse(options.body);
			const source = JSON.parse(request.messages.at(-1).content.replace(/^<email-source>|<\/email-source>$/g, ''));
			const text = JSON.stringify({
				subject: source.subject?.toUpperCase(),
				body: source.body?.toUpperCase(),
				segments: source.segments?.map(({ id, text }) => ({ id, text: text.toUpperCase() }))
			});
			return request.system ? Response.json({ content: [{ type: 'text', text }] })
				: Response.json({ choices: [{ message: { content: text } }] });
		});
	});
	afterEach(() => vi.restoreAllMocks());

	it.each([true, false])('preserves order, repeated blocks, Unicode and separators beyond 16k (HTML %s)', async html => {
		const text = 'x'.repeat(3999) + '😀' + 'a'.repeat(16000) + ' end\n\nlast line';
		const content = html ? '<p>' + text + '</p>' : text;
		const result = await translationService.translate(c, 1, { subject: 'test', content });
		expect(result.subject).toBe('TEST');
		expect(html ? result.html : result.text).toBe(html ? '<p>' + text.toUpperCase() + '</p>' : text.toUpperCase());
		expect(upstream.mock.calls.length).toBeGreaterThan(4);
		for (const [, options] of upstream.mock.calls) {
			expect(options.headers.authorization).toBe('Bearer mock-key');
			expect(options.body).not.toMatch(/\\ud83d|\\ude00/i);
		}
	});

	it('preserves whitespace at HTML chunk boundaries', async () => {
		const content = '<p>' + 'a'.repeat(3999) + ' word</p>';
		const result = await translationService.translate(c, 1, { content });
		expect(result.html).toBe('<p>' + 'A'.repeat(3999) + ' WORD</p>');
	});

	it('fails before calling the provider if the entire mail cannot be processed', async () => {
		await expect(translationService.translate(c, 1, { content: 'x'.repeat(130000) })).rejects.toThrow('too long');
		expect(upstream).not.toHaveBeenCalled();
	});

	it.each(['', '/v1', '/v1/messages', '/v1/models'])('uses one Anthropic v1 prefix with base suffix %s', async suffix => {
		await translationService.saveConfig(c, 1, { ...config, provider: 'anthropic', baseUrl: 'https://relay.example' + suffix });
		await translationService.listModels(c, 1);
		await translationService.translate(c, 1, { content: 'Hello' });
		expect(upstream.mock.calls.map(([url]) => url)).toEqual(['https://relay.example/v1/models', 'https://relay.example/v1/messages']);
	});

	it.each(['/', '/v1/', '/v1/chat/completions', '/v1/models'])('uses an OpenAI relay with base suffix %s', async suffix => {
		await translationService.saveConfig(c, 1, { ...config, provider: 'openai', baseUrl: 'https://relay.example' + suffix });
		await translationService.listModels(c, 1);
		await translationService.translate(c, 1, { content: 'Hello' });
		expect(upstream.mock.calls.map(([url]) => url)).toEqual(['https://relay.example/v1/models', 'https://relay.example/v1/chat/completions']);
	});

	it('retries without structured output for incompatible gateways', async () => {
		upstream.mockResolvedValueOnce(Response.json({}, { status: 400 }));
		const result = await translationService.translate(c, 1, { content: 'test' });
		expect(result.text).toBe('TEST');
		expect(upstream.mock.calls.map(([, opts]) => JSON.parse(opts.body).response_format)).toEqual([{ type: 'json_object' }, undefined]);
	});

	it('rejects truncated and explicitly refused output', async () => {
		upstream.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'length', message: { content: 'Partial' } }] }));
		await expect(translationService.translate(c, 1, { content: 'Hello' })).rejects.toThrow('truncated');
		upstream.mockResolvedValueOnce(Response.json({ choices: [{ message: { refusal: 'Unsupported content' } }] }));
		await expect(translationService.translate(c, 1, { content: 'Hello' })).rejects.toThrow();
	});

	it('reports deleted key groups safely for both endpoints', async () => {
		upstream.mockImplementation(async () => Response.json({ code: 'GROUP_DELETED', message: 'private provider detail' }, { status: 403 }));
		await expect(translationService.listModels(c, 1)).rejects.toThrow('deleted group');
		await expect(translationService.translate(c, 1, { content: 'Hello' })).rejects.toThrow('deleted group');
	});
});
