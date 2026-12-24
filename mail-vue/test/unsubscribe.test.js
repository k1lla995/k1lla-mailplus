import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findUnsubscribe } from '../src/utils/unsubscribe.js'

function incoming(listUnsubscribe, canSend = true) {
  return findUnsubscribe({ type: 0, listUnsubscribe }, null, () => canSend)
}

test('prefers an HTTPS header URL and preserves the signed query string', () => {
  const href = 'https://news.example.org/leave?id=A%2Fb&list=1,2'
  assert.deepEqual(incoming('<mailto:leave@example.org>, <http://example.org/>, <' + href + '>'), {
    kind: 'web', href, origin: 'https://news.example.org'
  })
  assert.equal(incoming('https://news.example.org/leave', false).kind, 'web')
  assert.equal(incoming('<http://news.example.org/leave>, <mailto:leave@example.org>').kind, 'mail')
  assert.equal(incoming('<http://news.example.org/leave>, <mailto:leave@example.org>', false).kind, 'web')
})

test('mailto allows only a single recipient, plain subject and body, with send permission', () => {
  const header = '<mailto:leave%2B123@example.org?Subject=Stop%20now&body=A+B%0D%0AC&bcc=extra@example.org>'
  assert.deepEqual(incoming(header), {
    kind: 'mail', address: 'leave+123@example.org', subject: 'Stop now', body: 'A+B\r\nC'
  })
  assert.equal(incoming(header, false), null)
  const restricted = { type: 0, listUnsubscribe: header, text: '退订 https://example.org/u' }
  assert.equal(findUnsubscribe(restricted, null, address => address.endsWith('@internal.test')).kind, 'web')
  assert.equal(incoming('<mailto:leave@example.org>').subject, 'Unsubscribe')
})

test('rejects unsafe or malformed destinations and ignores outgoing messages', () => {
  for (const href of [
    'javascript:alert(1)', 'data:text/html,x', '//news.example.org/leave', 'https://user@news.example.org/',
    'https://127.0.0.1/', 'http://localhost/', 'mailto:a@example.org,b@example.org',
    'mailto:%zz@example.org', 'mailto:a@example.org?subject=ok%0ABcc:other@example.org',
    'mailto:a@example.org?subject=one&Subject=two', 'mailto:a@example.org?body=%E2%80%AE',
    'mailto:a@example.org?subject=%E2%80%A8', 'http://[::1]/', 'https://news.localhost./',
    'https://example.internal/', 'https://example.local/', 'https://example..org/'
  ]) assert.equal(incoming('<' + href + '>'), null, href)
  assert.equal(findUnsubscribe({ type: 1, listUnsubscribe: '<https://example.org/leave>' }), null)
})

test('uses explicit links in old HTML messages, skipping quotes and unrelated links', () => {
  const link = (href, textContent, quoted = false) => ({
    textContent, closest: () => quoted, getAttribute: key => key === 'href' ? href : null
  })
  const body = { querySelectorAll: () => [
    link('https://example.org/unsubscribe', '退订', true),
    link('https://example.org/privacy', 'Privacy'),
    link('javascript:alert(1)', 'Unsubscribe'),
    link('https://example.org/u?id=123', '点击这里取消订阅')
  ] }
  assert.equal(findUnsubscribe({ type: 0, content: 'html' }, body).href, 'https://example.org/u?id=123')
  assert.equal(findUnsubscribe({ type: 0, content: 'html', listUnsubscribe: '<https://example.org/header>' }, body).href,
    'https://example.org/header')
})

test('does not promote a hidden HTML link or an unshown MIME alternative', () => {
  const mail = { type: 0, content: 'html', text: 'Unsubscribe: https://other.example.org/u' }
  assert.equal(findUnsubscribe(mail, null), null)
  for (const style of [{ display: 'none' }, { visibility: 'hidden' }, { opacity: '0' }]) {
    const link = {
      textContent: 'Unsubscribe', closest: () => null, parentElement: { style },
      getAttribute: () => 'https://example.org/leave'
    }
    assert.equal(findUnsubscribe(mail, { querySelectorAll: () => [link] }), null)
  }
})

test('skips the mailbox host and ignores website paths that only mention unsubscribe', t => {
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location')
  t.after(() => location ? Object.defineProperty(globalThis, 'location', location) : delete globalThis.location)
  globalThis.location = { hostname: 'mail.example.org' }
  assert.equal(incoming('https://MAIL.example.org./unsubscribe'), null)
  for (const path of ['how-to-unsubscribe', 'about?url=/unsubscribe', 'unsubscribe/../news']) {
    assert.equal(findUnsubscribe({ type: 0, text: 'https://example.org/' + path }), null)
  }
})

test('finds plain text instructions without treating ordinary URLs as unsubscribe links', () => {
  const fromText = text => findUnsubscribe({ type: 0, text })
  assert.equal(fromText('Unsubscribe:\n<https://news.example.org/u?list=abc>').href, 'https://news.example.org/u?list=abc')
  assert.equal(fromText('退订请点击：https://news.example.org/u。').href, 'https://news.example.org/u')
  assert.equal(fromText('退订 <https://news.example.org/u?id=abc!>').href, 'https://news.example.org/u?id=abc!')
  assert.equal(fromText('https://news.example.org/unsubscribe?id=5').kind, 'web')
  assert.equal(fromText('Read more at https://news.example.org/news'), null)
  assert.equal(fromText('Unsubscribe'), null)
  assert.equal(fromText('Quoted reply\n> Unsubscribe: https://news.example.org/unsubscribe'), null)
  assert.equal(fromText('> Unsubscribe:\nhttps://news.example.org/u'), null)
  assert.equal(fromText('Unsubscribe from this list.\nPrivacy policy: https://news.example.org/privacy'), null)
  assert.equal(fromText('退订说明请阅读帮助中心。\n官网 https://news.example.org'), null)
  assert.equal(fromText('Unsubscribe:\n\nhttps://news.example.org'), null)
})
