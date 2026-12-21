// Vite proxies remote development APIs so the browser can keep a first-party cookie.
export const apiBase = import.meta.env.DEV ? '/api' : (import.meta.env.VITE_BASE_URL || '/api').replace(/\/+$/, '')
export const webHeaders = { 'X-Mailplus-Client': 'web' }

export function cvtR2Url(key) {
    if (!key || /^https?:\/\//i.test(key)) return key || ''
    return apiBase + '/oss/' + key
}
