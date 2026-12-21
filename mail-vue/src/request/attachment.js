import { clearLocalSession } from '@/utils/session.js'
import { apiBase, webHeaders } from '@/utils/convert.js'
import { fileToBase64 } from '@/utils/file-utils.js'
import { sanitizeEmailHtml } from '@/utils/sanitize-html.js'

export async function fetchAttachment(emailId, key) {
  const params = new URLSearchParams({ emailId, key })
  const response = await fetch(apiBase + '/email/attachment?' + params, {
    headers: webHeaders,
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error'
  })
  if (response.status === 401) clearLocalSession()
  if (!response.ok) throw new Error('Attachment unavailable')
  const blob = await response.blob()
  if (blob.type !== 'application/octet-stream' && !blob.type.startsWith('image/')) {
    throw new Error('Unexpected attachment response')
  }
  return blob
}

export async function resolveInlineImages(html, emailId) {
  if (!html?.includes('{{domain}}attachments/')) return html || ''
  const template = document.createElement('template')
  template.innerHTML = sanitizeEmailHtml(html)
  const images = template.content.querySelectorAll('img[src^="{{domain}}attachments/"]')
  const requests = new Map()
  for (const img of images) {
    const key = img.getAttribute('src').slice('{{domain}}'.length)
    img.removeAttribute('src')
    img.removeAttribute('srcset')
    if (!requests.has(key)) requests.set(key, [])
    requests.get(key).push(img)
  }
  // Bound simultaneous reads even when a message contains many images.
  const pending = Array.from(requests)
  async function load() {
    while (pending.length) {
      const [key, nodes] = pending.shift()
      try {
        const blob = await fetchAttachment(emailId, key)
        if (!blob.type.startsWith('image/')) continue
        const src = await fileToBase64(blob, true)
        for (const img of nodes) img.setAttribute('src', src)
      } catch {
        // A missing image must not prevent the rest of the message from rendering.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, load))
  return template.innerHTML
}
