// Rebuild a fresh fragment from the same allowlist in the Worker and browser.
// Never copy attributes or markup from the input DOM.
const allowed = new Set([
  'p', 'br', 'div', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'a',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'h1', 'h2', 'h3', 'hr'
])
const discard = new Set(['script', 'style', 'template', 'iframe', 'object', 'svg', 'math', 'noscript'])

export function noticeHtml(document, root) {
  const container = document.createElement('div')

  function copy(source, target, depth) {
    if (depth > 64) return
    for (const node of source.childNodes) {
      if (node.nodeType === 3) {
        target.appendChild(document.createTextNode(node.textContent))
        continue
      }
      if (node.nodeType !== 1) continue
      const tag = node.localName.toLowerCase()
      if (discard.has(tag)) continue
      if (!allowed.has(tag)) {
        copy(node, target, depth + 1)
        continue
      }

      const element = document.createElement(tag)
      if (tag === 'a') {
        const href = node.getAttribute('href')?.trim() || ''
        if (/^(?:https?:\/\/|mailto:)/i.test(href) && !/[\s<>"'\\\u0000-\u001f]/.test(href)) {
          element.setAttribute('href', href)
          element.setAttribute('target', '_blank')
          element.setAttribute('rel', 'noopener noreferrer')
        }
      }
      target.appendChild(element)
      copy(node, element, depth + 1)
    }
  }

  copy(root, container, 0)
  return container.innerHTML
}
