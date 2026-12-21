import DOMPurify from 'dompurify'
import { noticeHtml } from '../../../shared/notice.js'

export function sanitizeNoticeHtml(html) {
  const template = document.createElement('template')
  template.innerHTML = String(html || '')
  return noticeHtml(document, template.content)
}

const SANITIZE_OPTIONS = {
  FORBID_TAGS: [
    'script', 'style', 'iframe', 'object', 'embed', 'base', 'meta', 'form',
    'input', 'button', 'textarea', 'select', 'option', 'svg', 'math'
  ],
  FORBID_ATTR: ['srcdoc', 'formaction']
}

export function sanitizeEmailHtml(html) {
  return DOMPurify.sanitize(html || '', SANITIZE_OPTIONS)
}
