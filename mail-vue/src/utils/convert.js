export const apiBase = (import.meta.env.VITE_BASE_URL || '/api').replace(/\/+$/, '')

export function cvtR2Url(key) {
    if (!key || /^https?:\/\//i.test(key)) return key || ''
    return apiBase + '/oss/' + key
}
