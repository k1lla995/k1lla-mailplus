export const repository = 'disposable-email-domains/disposable-email-domains';
const api = `https://api.github.com/repos/${repository}`;
const domainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function isDomain(value) {
	return typeof value === 'string' && value.length <= 253 && domainPattern.test(value);
}

async function request(path, accept) {
	const response = await fetch(api + path, {
		headers: { 'User-Agent': 'k1lla-mailplus-domain-updater', Accept: accept },
		signal: AbortSignal.timeout(15000)
	});
	if (!response.ok) throw new Error(`Disposable-domain request failed (HTTP ${response.status})`);
	return response;
}

export async function fetchDomainList(currentRevision, previousCount) {
	const head = await request('/commits/main', 'application/vnd.github+json');
	const { sha } = await head.json();
	if (typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid disposable-domain revision');
	if (sha === currentRevision) return null;

	const response = await request(`/contents/disposable_email_blocklist.conf?ref=${sha}`, 'application/vnd.github.raw+json');
	const domains = new Set();
	for (const line of (await response.text()).split('\n')) {
		const domain = line.trim().toLowerCase();
		if (!domain || domain.startsWith('#')) continue;
		if (!isDomain(domain)) throw new Error('Invalid disposable-domain list format');
		domains.add(domain);
	}
	// Reject empty or truncated responses before replacing the last known good list.
	if (!domains.size || domains.size < previousCount / 2) throw new Error('Disposable-domain list is unexpectedly small');
	return { revision: sha, domains: [...domains].sort() };
}
