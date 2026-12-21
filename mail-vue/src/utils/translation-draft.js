// Never discard everything after a lone marker. Older drafts have no end
// marker and may contain user edits after the previous translation.
const start = '<!-- mailplus-translation:start -->'
const end = '<!-- mailplus-translation:end -->'

export function originalContent(html) {
  const from = html.lastIndexOf(start)
  if (from < 0) return html
  const to = html.indexOf(end, from + start.length)
  if (to < 0) return html
  return html.slice(0, from) + html.slice(to + end.length)
}

export function appendTranslation(html, label, translatedHtml) {
  return `${originalContent(html)}${start}<div class="mceNonEditable"><hr><div><strong>${label}</strong></div>${translatedHtml}</div>${end}`
}

export function sameDraft(snapshot, current) {
  return snapshot.draftId === current.draftId && snapshot.emailId === current.emailId &&
    snapshot.subject === current.subject && snapshot.content === current.content
}
