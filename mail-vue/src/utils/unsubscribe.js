import { isEmail } from './verify-utils.js'

const label = /^(?:(?:点击|點擊|点此|按此|请|請|这里|這裡|此处|此處|\s)*(?:退[订訂]|取消[订訂][阅閱])|(?:click (?:here )?to )?(?:unsubscribe|opt[ -]?out)\b)/i
const instruction = /(?:退[订訂]|取消[订訂][阅閱]|\bunsubscribe\b|\bopt[ -]?out\b)(?:链接|地址|请点击|請點擊| here| link|,? click here)?[ \t:：,，-]*$/i
const unsubscribePath = /\/(?:unsubscribe|unsub|opt-out)(?:$|\/|\.(?:html?|php|aspx?)$)/i
const unsafeText = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/
const localHost = /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/i

function isExternalHost(hostname) {
  const host = hostname.replace(/\.$/, '')
  const current = globalThis.location?.hostname?.replace(/\.$/, '')
  if (host === current || localHost.test(host) || host.length > 253 || !host.includes('.')) return false
  if (/^[\d.]+$/.test(host)) return false
  return host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))
}

function parseTarget(value, canSendTo, requirePath = false) {
  const href = value.trim()
  if (href.length > 8192 || !/^(?:https?:\/\/[^/]|mailto:)/i.test(href) || /[\s\\]/.test(href) || unsafeText.test(href)) return null
  try {
    const url = new URL(href)
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      if (requirePath && !unsubscribePath.test(url.pathname)) return null
      if (url.username || url.password || !isExternalHost(url.hostname)) return null
      return { kind: 'web', href: url.href, origin: url.origin }
    }
    if (requirePath || url.protocol !== 'mailto:' || url.host) return null
    const address = decodeURIComponent(url.pathname)
    if (address.length > 254 || !isEmail(address) || !canSendTo?.(address)) return null

    // Only copy the subject and body into a single-recipient draft.
    const fields = new URLSearchParams(url.search.replaceAll('+', '%2B'))
    const draft = {}
    for (const [name, value] of fields) {
      const key = name.toLowerCase()
      if (key !== 'subject' && key !== 'body') continue
      if (Object.hasOwn(draft, key) || unsafeText.test(value)) return null
      if (key === 'subject' && /[\t\r\n\u2028\u2029]/.test(value)) return null
      draft[key] = value.trim() ? value : 'Unsubscribe'
    }
    const { subject = 'Unsubscribe', body = 'Unsubscribe' } = draft
    return { kind: 'mail', address, subject, body }
  } catch {
    return null
  }
}

function fromHeader(header, canSendTo) {
  if (!header.includes('<')) return parseTarget(header, canSendTo)
  let fallback = null
  for (const [, value] of header.matchAll(/<([^<>]+)>/g)) {
    const target = parseTarget(value, canSendTo)
    if (target?.href?.startsWith('https:')) return target
    if (target && (!fallback || (fallback.kind === 'web' && target.kind === 'mail'))) fallback = target
  }
  return fallback
}

function visibleLink(link) {
  if (link.closest('blockquote, [hidden], [inert], [aria-hidden="true"], .gmail_quote, .yahoo_quoted')) return false
  for (let node = link; node; node = node.parentElement) {
    const style = node.style
    if (style?.display === 'none' || style?.visibility === 'hidden' || style?.opacity === '0') return false
  }
  return true
}

function fromHtml(body, canSendTo) {
  for (const link of body?.querySelectorAll('a[href]') || []) {
    const href = link.getAttribute('href')
    if (href.length > 8192) continue
    const text = (link.innerText ?? link.textContent).trim()
    const explicit = label.test(text) || (!text && label.test(link.getAttribute('aria-label') || link.title || ''))
    const target = parseTarget(href, canSendTo, !explicit)
    if (!target) continue
    if (!visibleLink(link)) continue
    return target
  }
  return null
}

export function findUnsubscribe(mail, renderedBody, canSendTo) {
  if (mail?.type !== 0) return null
  if (mail.listUnsubscribe) {
    const target = fromHeader(mail.listUnsubscribe, canSendTo)
    if (target) return target
  }

  // Only inspect the displayed part. A different MIME alternative may contain unrelated links.
  if (mail.content) return fromHtml(renderedBody, canSendTo)

  const text = mail.text || ''
  let previousInstruction = false
  for (const [line] of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    const value = line.trim()
    if (value.startsWith('>') || !value) {
      previousInstruction = false
      continue
    }
    for (const match of value.matchAll(/(?:^|[\s<(:：，])((?:https?:\/\/|mailto:)[^\s<>"，。！？]+)/gi)) {
      if (match[1].length > 8192) continue
      const before = value.slice(Math.max(0, match.index - 80), match.index).trim()
      const explicit = instruction.test(before) || (!before && previousInstruction)
      // Keep delimiters inside <...> intact, including punctuation in signed links.
      let end = match[1].length
      if (!match[0].startsWith('<')) {
        while (end && '.,;:!?)'.includes(match[1][end - 1])) end--
      }
      const href = match[1].slice(0, end)
      const target = parseTarget(href, canSendTo, !explicit)
      if (target) return target
    }
    previousInstruction = instruction.test(value.slice(-80))
  }
  return null
}
