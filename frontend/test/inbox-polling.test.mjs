import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { effectScope, ref, watch, nextTick } from 'vue'

const read = file => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
const api = read('api/index.js')
const box = read('components/MailBox.vue')
const ok = { status: 200, data: { results: [{ id: 7 }], count: 1 } }
const unauthorized = { status: 401, data: 'Unauthorized' }

function inbox(t, enabled = true) {
  const scope = effectScope()
  const timers = new Map()
  let id = 0, calls = 0, response = ok
  const state = {
    ref, watch, autoRefresh: ref(enabled), configAutoRefreshInterval: ref(2),
    loading: ref(false), jwt: ref('fixture'), auth: ref(''), userJwt: ref(''),
    adminAuth: ref(''), userSettings: ref({}), openSettings: ref({}),
    i18n: { global: { locale: ref('en') } }, isMobile: ref(false),
    message: { error() {} }, console: { error() {} }, processItem: async item => item,
    instance: { request: async () => { calls++; return response } },
    setInterval(fn, delay) { assert.equal(delay, 1000); timers.set(++id, fn); return id },
    clearInterval(key) { timers.delete(key) }
  }
  // Use the real request, watch and refresh functions with a fake transport and clock.
  const program = [
    api.slice(api.indexOf('export class UnauthorizedError'), api.indexOf('let openSettingsRequest')).replace('export ', ''),
    "const props = { fetchMailData: () => apiFetch('/api/mails') }",
    box.slice(box.indexOf('const autoRefreshInterval'), box.indexOf('const showAttachments')),
    'const curMail = ref(null)',
    box.slice(box.indexOf('const refreshPaused'), box.indexOf('const clickRow')),
    '({ page, pageSize, refresh, manual: () => backFirstPageAndRefresh(true), data, curMail, refreshPaused })'
  ].join(';\n')
  const view = scope.run(() => runInNewContext(program, state))
  t.after(() => scope.stop())
  return {
    ...view, state, timers, calls: () => calls, reply: r => { response = r },
    async tick(seconds) {
      await nextTick()
      for (let i = 0; i < seconds; i++) {
        for (const fn of [...timers.values()]) await fn()
        await nextTick()
      }
    }
  }
}

test('401 pauses without clearing the mailbox, only a successful manual refresh resumes', async t => {
  const x = inbox(t)
  await x.refresh()
  const selected = x.curMail.value
  x.reply(unauthorized)
  await x.tick(12)
  assert.equal(x.calls(), 2)
  assert.equal(x.timers.size, 0)
  assert.equal(x.state.autoRefresh.value, true)
  assert.equal(x.state.jwt.value, 'fixture')
  assert.equal(x.curMail.value, selected)
  assert.equal(x.data.value[0].id, 7)
  x.reply({ status: 500, data: 'retry' })
  await x.manual()
  await x.tick(6)
  assert.equal(x.calls(), 3)
  x.reply(ok)
  await x.refresh()
  await x.tick(6)
  assert.equal(x.calls(), 4)
  await x.manual()
  await x.tick(1)
  assert.equal(x.calls(), 5)
  assert.equal(x.timers.size, 1)
  await x.tick(1)
  assert.equal(x.calls(), 6)
})

for (const enabled of [false, true]) test('disabled ' + (enabled ? 'while paused' : 'on entry') + ' stays disabled', async t => {
  const x = inbox(t, enabled)
  x.reply(unauthorized)
  await x.refresh()
  x.state.autoRefresh.value = false
  x.reply(ok)
  await x.manual()
  await x.tick(8)
  assert.equal(x.calls(), 2)
  assert.equal(x.timers.size, 0)
  assert.equal(x.state.autoRefresh.value, false)
})

test('structured 401 and non-auth errors do not pause', async t => {
  const x = inbox(t)
  for (const r of [{ status: 401, data: { code: 'KNOWN' } }, { status: 403 }]) {
    x.reply(r)
    await x.tick(2)
    assert.equal(x.timers.size, 1)
  }
  assert.equal(x.calls(), 2)
})

test('late 401 cannot pause a newer successful request', async t => {
  const x = inbox(t)
  let resolve
  x.reply(new Promise(done => { resolve = done }))
  const stale = x.refresh()
  x.reply(ok)
  await x.manual()
  resolve(unauthorized)
  await stale
  await x.tick(2)
  assert.equal(x.calls(), 3)
  assert.equal(x.timers.size, 1)
})

for (const status of [200, 401]) test('return to loaded page discards late ' + status, async t => {
  const x = inbox(t)
  x.reply({ status: 200, data: { results: [{ id: 1 }], count: 41 } })
  await x.refresh()
  let resolve
  x.reply(new Promise(done => { resolve = done }))
  x.page.value = 2
  await nextTick()
  assert.equal(x.calls(), 2)
  x.page.value = 1
  await nextTick()
  assert.equal(x.state.loading.value, false)
  resolve(status === 401 ? unauthorized :
    { status, data: { results: [{ id: 21 }], count: 41 } })
  await new Promise(done => setImmediate(done))
  assert.equal(x.page.value, 1)
  assert.equal(x.data.value[0].id, 1)
  assert.equal(x.refreshPaused.value, false)
  assert.equal(x.timers.size, 1)
  assert.equal(x.calls(), 2)
})
