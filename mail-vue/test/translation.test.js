import { test } from 'node:test'
import assert from 'node:assert/strict'
import { effectScope } from 'vue'
import { useTranslationSession } from '../src/utils/translation-session.js'
import { appendTranslation, originalContent, sameDraft } from '../src/utils/translation-draft.js'

function setup(t, request, config = async () => ({ hasApiKey: true, defaultTargetLanguage: 'English' })) {
  const scope = effectScope()
  t.after(() => scope.stop())
  const errors = []
  const session = scope.run(() => useTranslationSession(config, request, (error, key) => errors.push(error || key)))
  return { ...session, errors }
}

test('a late response cannot overwrite another draft even if the request ignores cancellation', async t => {
  const old = Promise.withResolvers()
  let oldSignal
  const s = setup(t, (payload, signal) => {
    if (payload.subject === 'A') {
      oldSignal = signal
      return old.promise
    }
    return { text: payload.subject }
  })
  const pending = s.open({ subject: 'A' })
  await Promise.resolve()
  s.visible.value = false
  assert.equal(oldSignal.aborted, true)
  await s.open({ subject: 'B' })
  old.resolve({ text: 'A' })
  await pending
  assert.equal(s.result.value.text, 'B')
  assert.equal(s.loading.value, false)
})

test('closing while settings load prevents a translation request', async t => {
  const config = Promise.withResolvers()
  let requests = 0
  const s = setup(t, () => requests++, () => config.promise)
  const pending = s.open({ emailId: 5 })
  s.visible.value = false
  config.resolve({ hasApiKey: true })
  await pending
  assert.equal(requests, 0)
  assert.equal(s.loading.value, false)
})

test('changing language and a failed retry both invalidate the previous result', async t => {
  const s = setup(t, ({ targetLanguage }) => {
    if (targetLanguage === 'Japanese') throw new Error('failed')
    return { text: targetLanguage }
  })
  await s.open({ emailId: 1 })
  assert.equal(s.result.value.text, 'English')
  s.targetLanguage.value = 'Japanese'
  assert.equal(s.result.value, null)
  await s.translate()
  assert.equal(s.errors.length, 1)
  assert.equal(s.result.value, null)
})

test('changing language cancels the in-flight request', async t => {
  const old = Promise.withResolvers()
  const s = setup(t, () => old.promise)
  const pending = s.open({ emailId: 4 })
  await Promise.resolve()
  s.targetLanguage.value = 'French'
  old.resolve({ text: 'old' })
  await pending
  assert.equal(s.result.value, null)
  assert.equal(s.loading.value, false)
})

test('new translations preserve edits after the translated block and unmatched legacy markers', () => {
  const first = appendTranslation('<p>A</p>', 'Translation', '<p>First</p>')
  const edited = first + '<p>B</p>'
  assert.equal(originalContent(edited), '<p>A</p><p>B</p>')
  const next = appendTranslation(edited, 'Translation', '<p>Second</p>')
  assert.equal(originalContent(next), '<p>A</p><p>B</p>')
  assert.ok(!next.includes('First'))
  for (const marker of ['<!-- mailplus-translation -->', '<!-- mailplus-translation:start -->']) {
    const incomplete = '<p>A</p>' + marker + '<p>Important edit</p>'
    assert.equal(originalContent(incomplete), incomplete)
  }
})

test('applying a translation requires the same draft, subject and complete content', () => {
  const draft = { draftId: 7, emailId: 4, content: 'Body', subject: 'Hello' }
  assert.ok(sameDraft(draft, { ...draft }))
  for (const key of Object.keys(draft)) assert.ok(!sameDraft(draft, { ...draft, [key]: 'changed' }))
})
