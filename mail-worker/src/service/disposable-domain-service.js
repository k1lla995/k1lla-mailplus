import { disposableDomains } from '../const/disposable-domains';
import KvConst from '../const/kv-const';
import { fetchDomainList, isDomain } from '../utils/disposable-domain-source.mjs';

const cache = new WeakMap();
const cacheMs = 5 * 60 * 1000;

async function readSnapshot(kv) {
	const raw = await kv.get(KvConst.DISPOSABLE_DOMAINS);
	if (!raw) return null;
	try {
		const data = JSON.parse(raw);
		if (/^[a-f0-9]{40}$/.test(data?.revision) && Array.isArray(data.domains)
			&& data.domains.length >= disposableDomains.size / 2 && data.domains.every(isDomain)) {
			return data;
		}
	} catch {
		// A malformed entry can be repaired by the next scheduled refresh.
	}
	console.warn('Ignoring invalid disposable-domain snapshot');
	return null;
}

function remember(kv, snapshot) {
	const domains = snapshot ? new Set(snapshot.domains) : disposableDomains;
	cache.set(kv, { domains, expires: Date.now() + cacheMs });
	return domains;
}

const disposableDomainService = {
	async refresh(kv) {
		const current = await readSnapshot(kv);
		const previousCount = Math.max(disposableDomains.size, current?.domains.length ?? 0);
		const next = await fetchDomainList(current?.revision, previousCount);
		if (!next) return;

		// Publish the revision and the entire list in one write, without an expiration.
		await kv.put(KvConst.DISPOSABLE_DOMAINS, JSON.stringify({ ...next, updatedAt: new Date().toISOString() }));
		remember(kv, next);
		console.log(`Updated ${next.domains.length} disposable domains from ${next.revision}`);
	},

	async getDomains(kv) {
		if (!kv) return disposableDomains;
		const cached = cache.get(kv);
		if (cached && cached.expires > Date.now()) return cached.domains;
		try {
			return remember(kv, await readSnapshot(kv));
		} catch (error) {
			console.warn('Failed to read disposable domains', error);
			return cached?.domains ?? disposableDomains;
		}
	},

	isDisposable(email, domains = disposableDomains) {
		const domain = String(email || '').trim().split('@').pop().toLowerCase().replace(/\.+$/, '');
		const labels = domain.split('.');

		for (let index = 0; index < labels.length - 1; index += 1) {
			if (domains.has(labels.slice(index).join('.'))) {
				return true;
			}
		}

		return false;
	},
};

export default disposableDomainService;
