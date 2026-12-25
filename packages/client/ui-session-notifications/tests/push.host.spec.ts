/** Host Session Web Push: validation, locking, persistence, triggers, delivery, and Remote API behavior. */
import { createECDH, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionPushError } from '../src/errors.ts'
import SessionPushService, { type Config } from '../src/index.ts'
import { PushDelivery, type PushNotificationDraft } from '../src/push-delivery.ts'
import { PushSubscriptionStore, VapidKeyStore, invalidPushSubscriptionField, isValidPushEndpoint, isValidPushLocale, isValidVapidSubject, type PushSubscriptionRecord, type VapidKeys } from '../src/push-store.ts'
import { createWebPushTransport, generateVapidKeys, type PushTransport } from '../src/push-transport.ts'
import { requestedQuestionKind } from '../src/question-kind.ts'
import { SessionNotificationTriggers } from '../src/triggers.ts'

const roots: Context[] = []
const directories: string[] = []
const sessionId = SessionId('session-1')

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function publicKey(): string {
  const curve = createECDH('prime256v1')
  curve.generateKeys()
  return curve.getPublicKey().toString('base64url')
}

function keys(): { readonly p256dh: string; readonly auth: string } {
  return { p256dh: publicKey(), auth: randomBytes(16).toString('base64url') }
}

function subscription(endpoint = 'https://push.example.test/sessions/one'): PushSubscriptionRecord {
  return {
    endpoint,
    expirationTime: null,
    keys: keys(),
    locale: 'en',
    createdAt: 1,
    updatedAt: 1,
  }
}

function validVapid(): VapidKeys {
  const curve = createECDH('prime256v1')
  curve.generateKeys()
  return {
    publicKey: curve.getPublicKey().toString('base64url'),
    privateKey: curve.getPrivateKey().toString('base64url'),
  }
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-session-push-'))
  directories.push(dir)
  return dir
}

function fakeSession(
  id = sessionId,
  header: { origin?: 'subagent' | 'side' | 'rewind'; parentSession?: SessionId } = {},
): Session {
  return {
    id,
    header: { id, cwd: undefined, ...header },
  } as never
}

function fakeAgent(session = fakeSession()) {
  return { session } as never
}

function setupContext(sessionTitle?: string) {
  const ctx = new Context()
  roots.push(ctx)
  if (sessionTitle !== undefined) {
    ctx.provide('sessionTitle', { get: () => ({ title: sessionTitle }) } as never)
  }
  return ctx
}

type SentPayload = { readonly body: string; readonly title: string; readonly sessionId: string; readonly tag: string }

function sentPayloads(transport: FakeTransport): SentPayload[] {
  return transport.calls.map(call => JSON.parse(call.payload) as SentPayload)
}

class FakeTransport implements PushTransport {
  readonly calls: Array<{ readonly subscription: PushSubscriptionRecord; readonly payload: string; readonly options: Parameters<PushTransport['send']>[2] }> = []
  readonly results: Array<Error | undefined> = []

  async send(subscription: PushSubscriptionRecord, payload: string, options: Parameters<PushTransport['send']>[2]): Promise<void> {
    this.calls.push({ subscription, payload, options })
    const failure = this.results.shift()
    if (failure !== undefined) throw failure
  }
}

function statusError(statusCode: number): Error {
  return Object.assign(new Error('push service failed'), { statusCode })
}

describe('push validation', () => {
  it('accepts bounded public HTTPS endpoints, VAPID subjects, locales, and RFC key lengths', () => {
    expect(isValidPushEndpoint('https://push.example.test/a')).toBe(true)
    expect(isValidPushEndpoint('https://push.example.test:443/a')).toBe(true)
    expect(isValidPushEndpoint('http://push.example.test/a')).toBe(false)
    expect(isValidPushEndpoint('https://push.example.test/a b')).toBe(false)
    expect(isValidPushEndpoint('https://user:pass@push.example.test/a')).toBe(false)
    expect(isValidPushEndpoint('https://user@push.example.test/a')).toBe(false)
    expect(isValidPushEndpoint('https://localhost/a')).toBe(false)
    expect(isValidPushEndpoint('https://localhost./a')).toBe(false)
    expect(isValidPushEndpoint('https://127.0.0.1/a')).toBe(false)
    expect(isValidPushEndpoint('https://10.0.0.1/a')).toBe(false)
    expect(isValidPushEndpoint('https://192.168.1.1/a')).toBe(false)
    expect(isValidPushEndpoint('https://[::1]/a')).toBe(false)
    expect(isValidPushEndpoint('https://[2001:db8::1]/a')).toBe(false)
    expect(isValidPushEndpoint('https://push.example.test:8443/a')).toBe(false)
    expect(isValidPushEndpoint('https://push.example.test/a?x=1')).toBe(true)
    expect(isValidPushEndpoint(`https://push.example.test/${'a'.repeat(2048)}`)).toBe(false)
    expect(isValidPushEndpoint('not a url')).toBe(false)
    expect(isValidVapidSubject('mailto:user@example.com')).toBe(true)
    expect(isValidVapidSubject('https://example.com/contact')).toBe(true)
    expect(isValidVapidSubject('http://example.com')).toBe(false)
    expect(isValidVapidSubject('mailto:')).toBe(false)
    expect(isValidPushLocale('zh-CN')).toBe(true)
    expect(isValidPushLocale('bad locale')).toBe(false)
    expect(invalidPushSubscriptionField({ endpoint: 'https://push.example.test/a', expirationTime: null, keys: keys() })).toBeUndefined()
    expect(invalidPushSubscriptionField({ endpoint: 'https://push.example.test/a', expirationTime: null, keys: { p256dh: 'x', auth: keys().auth } })).toBe('keys')
    expect(invalidPushSubscriptionField({ endpoint: 'https://push.example.test/a', expirationTime: -1, keys: keys() })).toBe('expirationTime')
  })
})

describe('VapidKeyStore', () => {
  it('generates once, persists owner-only keys, and reuses them across instances', async () => {
    const dir = await tempDir()
    let generated = 0
    const generate = (): VapidKeys => {
      generated += 1
      return validVapid()
    }
    const first = await new VapidKeyStore(dir).loadOrCreate(generate)
    const second = await new VapidKeyStore(dir).loadOrCreate(generate)
    expect(second).toEqual(first)
    expect(generated).toBe(1)
    if (process.platform !== 'win32') {
      expect((await stat(join(dir, 'vapid.json'))).mode & 0o777).toBe(0o600)
    }
  })

  it('rejects malformed persisted key files and invalid generated keys', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'vapid.json'), JSON.stringify({ version: 1, publicKey: 'x', privateKey: 'y' }))
    await expect(new VapidKeyStore(dir).loadOrCreate(validVapid)).rejects.toMatchObject({ code: 'VAPID_INVALID' })
    const empty = await tempDir()
    await expect(new VapidKeyStore(empty).loadOrCreate(() => ({ publicKey: 'x', privateKey: 'y' }))).rejects.toMatchObject({ code: 'VAPID_INVALID' })
  })

  it('re-reads under the lock so concurrent creators keep one persisted pair', async () => {
    const dir = await tempDir()
    let generated = 0
    const generate = (): VapidKeys => {
      generated += 1
      return validVapid()
    }
    const [left, right] = await Promise.all([
      new VapidKeyStore(dir).loadOrCreate(generate),
      new VapidKeyStore(dir).loadOrCreate(generate),
    ])
    expect(left).toEqual(right)
    expect(generated).toBe(1)
  })
})

describe('PushSubscriptionStore', () => {
  it('persists updates, caps distinct endpoints, and removes stale records', async () => {
    const dir = await tempDir()
    const store = new PushSubscriptionStore(dir, () => {})
    await store.load()
    const first = subscription()
    await store.upsert(first, 'en', 2, 10)
    await store.upsert({ ...first, expirationTime: 99 }, 'zh', 2, 20)
    await store.upsert(subscription('https://push.example.test/two'), 'fr', 2, 30)
    await expect(store.upsert(subscription('https://push.example.test/three'), 'en', 2, 40))
      .rejects.toMatchObject({ code: 'SUBSCRIPTION_LIMIT' })
    expect(await store.list()).toHaveLength(2)
    expect((await store.list())[0]).toMatchObject({ locale: 'zh', expirationTime: 99, createdAt: 10, updatedAt: 20 })
    const reloaded = new PushSubscriptionStore(dir, () => {})
    await reloaded.load()
    expect(await reloaded.list()).toHaveLength(2)
    await reloaded.prune([first.endpoint, 'https://push.example.test/absent'])
    expect((await reloaded.list()).map(item => item.endpoint)).toEqual(['https://push.example.test/two'])
    await reloaded.remove('https://push.example.test/two')
    expect(await reloaded.list()).toEqual([])
    if (process.platform !== 'win32') {
      expect((await stat(join(dir, 'subscriptions.json'))).mode & 0o777).toBe(0o600)
    }
  })

  it('re-reads the current file under the lock and preserves another process record', async () => {
    const dir = await tempDir()
    const store = new PushSubscriptionStore(dir, () => {})
    await store.load()
    const external = subscription('https://push.example.test/external')
    await writeFile(join(dir, 'subscriptions.json'), JSON.stringify({ version: 1, subscriptions: [external] }))
    await store.upsert(subscription('https://push.example.test/local'), 'en', 10, 50)
    const persisted = JSON.parse(await readFile(join(dir, 'subscriptions.json'), 'utf8')) as { subscriptions: PushSubscriptionRecord[] }
    expect(persisted.subscriptions.map(item => item.endpoint)).toEqual([
      'https://push.example.test/external',
      'https://push.example.test/local',
    ])
    await writeFile(join(dir, 'subscriptions.json'), JSON.stringify({ version: 1, subscriptions: [external] }))
    expect((await store.list()).map(item => item.endpoint)).toEqual(['https://push.example.test/external'])
  })

  it('drops malformed stored records and reports malformed documents', async () => {
    const dir = await tempDir()
    const warnings: string[] = []
    await writeFile(join(dir, 'subscriptions.json'), JSON.stringify({
      version: 1,
      subscriptions: [subscription(), { endpoint: 'not-a-url' }, { endpoint: 7 }],
    }))
    const store = new PushSubscriptionStore(dir, (message) => { warnings.push(message) })
    await store.load()
    expect((await store.list()).map(item => item.endpoint)).toEqual(['https://push.example.test/sessions/one'])
    expect(warnings).toEqual(['session-push: dropped 2 malformed stored subscription(s)'])
    expect(JSON.parse(await readFile(join(dir, 'subscriptions.json'), 'utf8'))).toMatchObject({
      subscriptions: [{ endpoint: 'https://push.example.test/sessions/one' }],
    })
    const broken = await tempDir()
    await writeFile(join(broken, 'subscriptions.json'), '{not json')
    await expect(new PushSubscriptionStore(broken, () => {}).load()).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' })
  })
})

describe('SessionNotificationTriggers', () => {
  it('notifies only advancing turn numbers', () => {
    const turn = vi.fn()
    const input = vi.fn()
    const triggers = new SessionNotificationTriggers({ turn, input })
    const session = fakeSession()
    triggers.onTurnEnd(session, 1, false)
    triggers.onTurnEnd(session, 1, true)
    triggers.onTurnEnd(session, 2, true)
    triggers.forget(sessionId)
    triggers.onTurnEnd(session, 1, false)
    expect(turn.mock.calls).toEqual([
      [session, 1, false],
      [session, 2, true],
      [session, 1, false],
    ])
    expect(input).not.toHaveBeenCalled()
  })

  it('notifies for the effective pending request and when a lower-precedence request becomes effective', () => {
    const input = vi.fn()
    const triggers = new SessionNotificationTriggers({ turn: vi.fn(), input })
    const session = fakeSession()
    const settleQuestion = triggers.observeInput(session, 'question')
    expect(input).toHaveBeenLastCalledWith(session, 'question')
    const settleApproval = triggers.observeInput(session, 'approval')
    expect(input).toHaveBeenCalledTimes(1)
    const settlePlan = triggers.observeInput(session, 'plan-review')
    expect(input).toHaveBeenLastCalledWith(session, 'plan-review')
    settlePlan()
    expect(input).toHaveBeenLastCalledWith(session, 'question')
    settleQuestion()
    expect(input).toHaveBeenLastCalledWith(session, 'approval')
    settleApproval()
    settleApproval()
    expect(input).toHaveBeenCalledTimes(4)
  })

  it('ignores subagent-origin Sessions while ordinary, forked, side, and rewind Sessions still notify', () => {
    const turn = vi.fn()
    const input = vi.fn()
    const triggers = new SessionNotificationTriggers({ turn, input })
    const subagent = fakeSession(SessionId('subagent'), { origin: 'subagent' })
    const settleSubagent = triggers.observeInput(subagent, 'approval')
    settleSubagent()
    settleSubagent()
    triggers.onTurnEnd(subagent, 1, false)
    expect(turn).not.toHaveBeenCalled()
    expect(input).not.toHaveBeenCalled()

    const ordinary = fakeSession(SessionId('ordinary'))
    const fork = fakeSession(SessionId('fork'), { parentSession: ordinary.id })
    const side = fakeSession(SessionId('side'), { origin: 'side' })
    const rewind = fakeSession(SessionId('rewind'), { origin: 'rewind' })
    for (const session of [ordinary, fork, side, rewind]) {
      triggers.onTurnEnd(session, 1, false)
      triggers.observeInput(session, 'approval')()
    }
    const custom = fakeSession(SessionId('custom'))
    triggers.observeInput(custom, 'custom')()
    expect(turn.mock.calls).toEqual([
      [ordinary, 1, false],
      [fork, 1, false],
      [side, 1, false],
      [rewind, 1, false],
    ])
    expect(input.mock.calls).toEqual([
      [ordinary, 'approval'],
      [fork, 'approval'],
      [side, 'approval'],
      [rewind, 'approval'],
      [custom, 'custom'],
    ])
  })

  it('settles a superseded request silently and tolerates a Session forgotten before settlement', () => {
    const input = vi.fn()
    const triggers = new SessionNotificationTriggers({ turn: vi.fn(), input })
    const session = fakeSession()
    const settleApproval = triggers.observeInput(session, 'approval')
    const settleQuestion = triggers.observeInput(session, 'question')
    settleApproval()
    const forgotten = fakeSession(SessionId('forgotten'))
    const settleForgotten = triggers.observeInput(forgotten, 'approval')
    triggers.forget(forgotten.id)
    expect(() => { settleForgotten() }).not.toThrow()
    settleQuestion()
    expect(input.mock.calls).toEqual([
      [session, 'approval'],
      [session, 'question'],
      [forgotten, 'approval'],
    ])
  })
})

describe('requestedQuestionKind', () => {
  const question = (overrides: Record<string, unknown> = {}) => ({
    id: 'plan',
    question: 'Approve?',
    detail: 'plan body',
    options: [{ label: 'Approve' }, { label: 'Decline' }],
    intent: { kind: 'plan-review', approve: 'Approve' },
    ...overrides,
  }) as never

  it('matches the Client planReviewOf narrowing for every boundary', () => {
    expect(requestedQuestionKind([question()])).toBe('plan-review')
    expect(requestedQuestionKind([question({ options: [{ label: 'Approve' }] })])).toBe('plan-review')
    expect(requestedQuestionKind([question({ options: [] })])).toBe('question')
    expect(requestedQuestionKind([question({ options: [{ label: 'Approve' }, { label: 'Decline' }, { label: 'Other' }] })])).toBe('question')
    expect(requestedQuestionKind([question({ detail: undefined })])).toBe('question')
    expect(requestedQuestionKind([question({ multiSelect: true })])).toBe('question')
    expect(requestedQuestionKind([question({ intent: { kind: 'plan-review', approve: 'Ship it' } })])).toBe('question')
    expect(requestedQuestionKind([question({ intent: { kind: 'approval', approve: 'Approve' } })])).toBe('question')
    expect(requestedQuestionKind([question({ options: [{ label: 'Decline' }] })])).toBe('question')
    expect(requestedQuestionKind([question(), question()])).toBe('question')
    expect(requestedQuestionKind([])).toBe('question')
  })
})

describe('PushDelivery', () => {
  function delivery(
    store: { list: () => Promise<readonly PushSubscriptionRecord[]>; prune: (endpoints: readonly string[]) => Promise<void> },
    transport: FakeTransport,
    warned: string[],
    titleMaxBytes = 120,
  ) {
    return new PushDelivery({
      store,
      transport,
      configuration: () => ({ keys: validVapid(), subject: 'mailto:user@example.com', ttlSeconds: 60, timeoutMs: 1000 }),
      titleMaxBytes,
      warn: (message) => { warned.push(message) },
    })
  }

  it('builds localized payloads with the Session title and prunes 404/410 subscriptions', async () => {
    const records = [
      { ...subscription('https://push.example.test/en'), locale: 'en' },
      { ...subscription('https://push.example.test/zh'), locale: 'zh' },
      { ...subscription('https://push.example.test/gone'), locale: 'en' },
    ]
    const pruned: string[][] = []
    const transport = new FakeTransport()
    transport.results.push(undefined, undefined, statusError(410))
    const warned: string[] = []
    const draft: PushNotificationDraft = {
      sessionId,
      sessionTitle: 'A private Session title',
      event: { kind: 'turn', failed: false },
    }
    await delivery({
      list: async () => records,
      prune: async (endpoints) => { pruned.push([...endpoints]) },
    }, transport, warned).deliver(draft)
    const payloads = sentPayloads(transport)
    expect(payloads).toEqual([
      { version: 1, sessionId: 'session-1', title: 'A private Session title', body: 'Turn finished', tag: 'dsh-session-session-1' },
      { version: 1, sessionId: 'session-1', title: 'A private Session title', body: '回合已结束', tag: 'dsh-session-session-1' },
      { version: 1, sessionId: 'session-1', title: 'A private Session title', body: 'Turn finished', tag: 'dsh-session-session-1' },
    ])
    expect(pruned).toEqual([['https://push.example.test/gone']])
    expect(warned).toEqual([])
    expect(transport.calls[0]!.options).toMatchObject({ subject: 'mailto:user@example.com', ttlSeconds: 60, timeoutMs: 1000 })
  })

  it('delivers to subscriptions written by another process after the store was created', async () => {
    const dir = await tempDir()
    const store = new PushSubscriptionStore(dir, () => {})
    await store.load()
    const external = subscription('https://push.example.test/external')
    await writeFile(join(dir, 'subscriptions.json'), JSON.stringify({ version: 1, subscriptions: [external] }))
    const transport = new FakeTransport()
    const warned: string[] = []
    await delivery(store, transport, warned).deliver({
      sessionId,
      sessionTitle: 'Title',
      event: { kind: 'turn', failed: false },
    })
    expect(transport.calls.map(call => call.subscription.endpoint)).toEqual(['https://push.example.test/external'])
    expect(warned).toEqual([])
  })

  it('truncates the title within the byte budget and keeps the payload below 4 KiB', async () => {
    const store = { list: async () => [{ ...subscription(), locale: 'en' }], prune: async () => {} }
    const transport = new FakeTransport()
    const warned: string[] = []
    await delivery(store, transport, warned, 10).deliver({
      sessionId,
      sessionTitle: '界'.repeat(20),
      event: { kind: 'input', interactionKind: 'plan-review' },
    })
    const payload = sentPayloads(transport)[0]!
    expect(payload.title).toBe('界'.repeat(3))
    expect(payload.body).toBe('Plan waiting for your review')
    expect(Buffer.byteLength(transport.calls[0]!.payload)).toBeLessThanOrEqual(3993)
    expect(warned).toEqual([])
  })

  it('applies the fallback title within a tiny title budget', async () => {
    const store = { list: async () => [{ ...subscription(), locale: 'en' }], prune: async () => {} }
    const transport = new FakeTransport()
    const warned: string[] = []
    await delivery(store, transport, warned, 1).deliver({
      sessionId,
      sessionTitle: '界',
      event: { kind: 'turn', failed: false },
    })
    expect(sentPayloads(transport)[0]!.title).toBe('D')
    expect(warned).toEqual([])
  })

  it('keeps the full Session identity, hashes an oversized tag, and skips payloads that cannot fit', async () => {
    const store = { list: async () => [{ ...subscription(), locale: 'en' }], prune: async () => {} }
    const transport = new FakeTransport()
    const warned: string[] = []
    const longId = SessionId('x'.repeat(200))
    await delivery(store, transport, warned).deliver({
      sessionId: longId,
      sessionTitle: 'Title',
      event: { kind: 'turn', failed: false },
    })
    const payload = sentPayloads(transport)[0]!
    expect(payload.sessionId).toBe(longId)
    expect(payload.tag.length).toBeLessThanOrEqual(128)
    expect(payload.tag.startsWith('dsh-session-')).toBe(true)

    const nearLimit = SessionId('x'.repeat(3800))
    await delivery(store, transport, warned).deliver({
      sessionId: nearLimit,
      sessionTitle: 'Title',
      event: { kind: 'turn', failed: false },
    })
    expect(sentPayloads(transport)[1]!.sessionId).toBe(nearLimit)
    expect(Buffer.byteLength(transport.calls[1]!.payload)).toBeLessThanOrEqual(3993)

    const oversized = SessionId('x'.repeat(4000))
    await delivery(store, transport, warned).deliver({
      sessionId: oversized,
      sessionTitle: 'Title',
      event: { kind: 'turn', failed: false },
    })
    expect(transport.calls).toHaveLength(2)
    expect(warned).toEqual(['session-push: notification payload exceeds the Web Push size limit'])
  })

  it('contains non-gone transport failures and prune persistence failures', async () => {
    const transport = new FakeTransport()
    transport.results.push(statusError(500), new Error('network down'), statusError(404))
    const warned: string[] = []
    const store = {
      list: async () => [subscription('https://push.example.test/a'), subscription('https://push.example.test/b'), subscription('https://push.example.test/c')],
      prune: async () => { throw new Error('disk full') },
    }
    await delivery(store, transport, warned).deliver({
      sessionId,
      sessionTitle: undefined,
      event: { kind: 'input', interactionKind: 'unknown' },
    })
    expect(warned).toEqual([
      'session-push: push delivery failed with status 500',
      'session-push: push delivery failed without a push-service status code',
      'session-push: could not persist pruned subscriptions',
    ])
    expect(sentPayloads(transport)[0]!.title).toBe('DeepSeek Harness')
  })

  it('sends nothing while push is unavailable or stored subscriptions cannot be read', async () => {
    const transport = new FakeTransport()
    const push = new PushDelivery({
      store: { list: async () => [subscription()], prune: async () => {} },
      transport,
      configuration: () => undefined,
      titleMaxBytes: 120,
      warn: () => {},
    })
    await push.deliver({ sessionId, sessionTitle: 'Title', event: { kind: 'turn', failed: true } })
    expect(transport.calls).toEqual([])
    const warned: string[] = []
    await delivery({
      list: async () => { throw new SessionPushError('unreadable', 'STORAGE_UNAVAILABLE') },
      prune: async () => {},
    }, transport, warned).deliver({ sessionId, sessionTitle: 'Title', event: { kind: 'turn', failed: true } })
    expect(transport.calls).toEqual([])
    expect(warned).toEqual(['session-push: could not read stored subscriptions for delivery'])
  })
})

describe('createWebPushTransport', () => {
  it('sets redirect refusal and reports non-success status codes', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)
    const transport = createWebPushTransport()
    const record = subscription()
    await transport.send(record, '{"sessionId":"s"}', {
      subject: 'mailto:user@example.com',
      keys: generateVapidKeys(),
      ttlSeconds: 60,
      timeoutMs: 1000,
    })
    expect(fetchMock).toHaveBeenCalledOnce()
    const init = fetchMock.mock.calls[0]?.[1]
    expect(init?.redirect).toBe('error')
    expect(init?.method).toBe('POST')

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 410 }))
    await expect(transport.send(record, '{"sessionId":"s"}', {
      subject: 'mailto:user@example.com',
      keys: generateVapidKeys(),
      ttlSeconds: 60,
      timeoutMs: 1000,
    })).rejects.toMatchObject({ code: 'DELIVERY_FAILED', statusCode: 410 })
  })
})

describe('SessionPushService', () => {
  async function boot(
    overrides: Partial<Config> = {},
    options: { transport?: FakeTransport; sessionTitle?: string; profileHome?: string; defaultStorage?: boolean } = {},
  ) {
    const dir = await tempDir()
    const ctx = setupContext(options.sessionTitle)
    if (options.profileHome !== undefined) {
      ctx.provide('profileContext', { home: options.profileHome } as never)
    }
    const transport = options.transport ?? new FakeTransport()
    const config: Partial<Config> = {
      subject: 'mailto:user@example.com',
      ...(options.defaultStorage === true ? {} : { storageDir: dir }),
      ...overrides,
    }
    class TestService extends SessionPushService {
      constructor(inner: Context, cfg: Config) {
        super(inner, cfg, transport)
      }
    }
    await ctx.plugin(TestService, config)
    return { ctx, dir, transport, service: ctx.sessionPush }
  }

  it('registers, updates, and removes subscriptions through the Remote API', async () => {
    const { ctx, service } = await boot()
    const info = await service.info()
    expect(info.enabled).toBe(true)
    expect(info.publicKey).toMatch(/^[A-Za-z0-9_-]+$/)
    const first = subscription()
    await service.subscribe({ subscription: first, locale: 'en' })
    await service.subscribe({ subscription: first, locale: 'zh' })
    await service.unsubscribe(first.endpoint)
    await expect(service.subscribe({ subscription: { ...first, endpoint: 'http://push.example.test/x' }, locale: 'en' }))
      .rejects.toMatchObject({ code: 'session-push/invalid-subscription', details: { field: 'endpoint' } })
    await expect(service.subscribe({ subscription: first, locale: 'bad locale' }))
      .rejects.toMatchObject({ code: 'session-push/invalid-subscription', details: { field: 'locale' } })
    await expect(service.unsubscribe('not-a-url'))
      .rejects.toMatchObject({ code: 'session-push/invalid-subscription', details: { field: 'endpoint' } })
    expect(remoteMethods(service).map(method => method.method).sort()).toEqual(['info', 'subscribe', 'unsubscribe'])
    expect(remoteMethods(service).every(method => method.resources === undefined)).toBe(true)
    await ctx.fiber.dispose()
  })

  it('rejects subscriptions over capacity and when push is disabled', async () => {
    const { service } = await boot({ maxSubscriptions: 1 })
    await service.subscribe({ subscription: subscription(), locale: 'en' })
    await expect(service.subscribe({ subscription: subscription('https://push.example.test/two'), locale: 'en' }))
      .rejects.toMatchObject({ code: 'session-push/subscription-limit', details: { max: 1 } })
    const disabled = await boot({ enabled: false })
    expect(await disabled.service.info()).toEqual({ enabled: false, publicKey: null, reason: 'disabled' })
    await expect(disabled.service.subscribe({ subscription: subscription(), locale: 'en' }))
      .rejects.toMatchObject({ code: 'session-push/unavailable' })
  })

  it('durably removes a subscription even while push is disabled', async () => {
    const first = await boot()
    const record = subscription()
    await first.service.subscribe({ subscription: record, locale: 'en' })
    await first.ctx.fiber.dispose()
    const disabled = await boot({ enabled: false, storageDir: first.dir })
    await disabled.service.unsubscribe(record.endpoint)
    expect(JSON.parse(await readFile(join(first.dir, 'subscriptions.json'), 'utf8'))).toEqual({ version: 1, subscriptions: [] })
    const reenabled = await boot({ storageDir: first.dir })
    expect(await reenabled.service.info()).toMatchObject({ enabled: true })
    expect(JSON.parse(await readFile(join(first.dir, 'subscriptions.json'), 'utf8'))).toEqual({ version: 1, subscriptions: [] })
  })

  it('validates configuration pairs and survives corrupt key files as unavailable', async () => {
    const dir = await tempDir()
    const ctx = setupContext()
    await expect(ctx.plugin(SessionPushService, { storageDir: dir, publicKey: validVapid().publicKey }))
      .rejects.toBeInstanceOf(SessionPushError)
    const badSubject = setupContext()
    await expect(badSubject.plugin(SessionPushService, { storageDir: dir, subject: 'http://example.com' }))
      .rejects.toMatchObject({ code: 'CONFIG_INVALID' })
    await writeFile(join(dir, 'vapid.json'), '{not json')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const corrupt = setupContext()
    await corrupt.plugin(SessionPushService, { storageDir: dir, subject: 'mailto:user@example.com' })
    expect(await corrupt.sessionPush.info()).toEqual({ enabled: false, publicKey: null, reason: 'unavailable' })
    warn.mockRestore()
  })

  it('recovers VAPID readiness after the key file is repaired and subscribe retries loading', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'vapid.json'), '{not json')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { service } = await boot({ storageDir: dir })
    expect(await service.info()).toEqual({ enabled: false, publicKey: null, reason: 'unavailable' })
    const keys = validVapid()
    await writeFile(join(dir, 'vapid.json'), JSON.stringify({ version: 1, ...keys }))
    await service.subscribe({ subscription: subscription(), locale: 'en' })
    expect(await service.info()).toEqual({ enabled: true, publicKey: keys.publicKey })
    warn.mockRestore()
  })

  it('retries subscription loading after an initial failure and repair', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'subscriptions.json'), '{not json')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { service } = await boot({ storageDir: dir })
    expect(await service.info()).toEqual({ enabled: false, publicKey: null, reason: 'unavailable' })
    await writeFile(join(dir, 'subscriptions.json'), JSON.stringify({ version: 1, subscriptions: [] }))
    expect((await service.info()).enabled).toBe(true)
    warn.mockRestore()
  })

  it('reports unavailable when subscription storage becomes unreadable at runtime', async () => {
    const { service, dir } = await boot()
    const record = subscription()
    await service.subscribe({ subscription: record, locale: 'en' })
    const path = join(dir, 'subscriptions.json')
    const original = await readFile(path, 'utf8')
    await writeFile(path, '{not json')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await service.info()).toEqual({ enabled: false, publicKey: null, reason: 'unavailable' })
    await expect(service.subscribe({ subscription: record, locale: 'zh' }))
      .rejects.toMatchObject({ code: 'session-push/unavailable' })
    await writeFile(path, original)
    expect((await service.info()).enabled).toBe(true)
    await service.subscribe({ subscription: record, locale: 'zh' })
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({
      subscriptions: [{ endpoint: record.endpoint, locale: 'zh' }],
    })
    warn.mockRestore()
  })

  it('warns safely when delivery cannot read current subscription storage and recovers on a later event', async () => {
    const { ctx, service, dir, transport } = await boot()
    const record = subscription()
    await service.subscribe({ subscription: record, locale: 'en' })
    const path = join(dir, 'subscriptions.json')
    const original = await readFile(path, 'utf8')
    await writeFile(path, '{not json')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    ctx.emit('session/event', fakeSession(), {
      type: 'turn/end', seq: 1, time: 1, data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith('session-push: could not read stored subscriptions for delivery')
    })
    expect(transport.calls).toEqual([])
    await writeFile(path, original)
    ctx.emit('session/event', fakeSession(), {
      type: 'turn/end', seq: 2, time: 2, data: { turn: 2, reason: { kind: 'completed' } },
    } as never)
    await vi.waitFor(() => {
      expect(transport.calls).toHaveLength(1)
    })
    expect(sentPayloads(transport)[0]).toMatchObject({ sessionId: 'session-1', body: 'Turn finished' })
    warn.mockRestore()
  })

  it('recovers background delivery from an initial storage failure on a later event without a page request', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'subscriptions.json'), '{not json')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { ctx, transport } = await boot({ storageDir: dir })
    await writeFile(join(dir, 'subscriptions.json'), JSON.stringify({ version: 1, subscriptions: [subscription()] }))
    ctx.emit('session/event', fakeSession(), {
      type: 'turn/end', seq: 1, time: 1, data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await vi.waitFor(() => {
      expect(transport.calls).toHaveLength(1)
    })
    expect(sentPayloads(transport)[0]).toMatchObject({ sessionId: 'session-1', body: 'Turn finished' })
    warn.mockRestore()
  })

  it('coalesces concurrent readiness attempts across key and subscription loading', async () => {
    const dir = await tempDir()
    const ctx = setupContext()
    const service = new SessionPushService(ctx, { storageDir: dir, subject: 'mailto:user@example.com' })
    const results = await Promise.all([service.info(), service.info(), service.info()])
    expect(results.every(result => result.enabled)).toBe(true)
    expect(new Set(results.map(result => result.publicKey)).size).toBe(1)
  })

  it('stores default push state under the home state category', async () => {
    const home = await tempDir()
    const { service } = await boot({}, { profileHome: home, defaultStorage: true })
    expect((await service.info()).enabled).toBe(true)
    const record = subscription()
    await service.subscribe({ subscription: record, locale: 'en' })
    const path = join(home, 'state', 'client-ui-session-notifications', 'subscriptions.json')
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ subscriptions: [{ endpoint: record.endpoint }] })
  })

  it('keeps VAPID keys and subscriptions across restarts and pushes localized turn events', async () => {
    const first = await boot({}, { sessionTitle: 'Session title' })
    const info = await first.service.info()
    await first.service.subscribe({ subscription: subscription(), locale: 'zh' })
    await first.ctx.fiber.dispose()

    const transport = new FakeTransport()
    const second = await boot({ storageDir: first.dir }, { transport, sessionTitle: 'Session title' })
    expect(await second.service.info()).toEqual(info)
    const session = fakeSession()
    second.ctx.emit('session/event', session, {
      type: 'turn/end', seq: 1, time: 1, data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await vi.waitFor(() => { expect(transport.calls).toHaveLength(1) })
    expect(sentPayloads(transport)[0]).toMatchObject({ title: 'Session title', body: '回合已结束', sessionId: 'session-1' })
    second.ctx.emit('session/event', session, {
      type: 'turn/end', seq: 2, time: 2, data: { turn: 2, reason: { kind: 'error', error: { message: 'x', code: 'UNKNOWN' } } },
    } as never)
    await vi.waitFor(() => { expect(transport.calls).toHaveLength(2) })
    expect(sentPayloads(transport)[1]!.body).toBe('回合失败')
    second.ctx.emit('session/event', session, {
      type: 'turn/end', seq: 3, time: 3, data: { turn: 2, reason: { kind: 'completed' } },
    } as never)
    await Promise.resolve()
    expect(transport.calls).toHaveLength(2)
  })

  it('notifies for pending approval and question requests and withdraws on settlement', async () => {
    const { ctx, transport } = await boot({}, { sessionTitle: 'Session title' })
    await ctx.sessionPush.subscribe({ subscription: subscription(), locale: 'en' })
    const session = fakeSession()
    const gate = Promise.withResolvers<undefined>()
    const next = vi.fn(() => gate.promise.then(() => 'allowed-once'))
    const approval = ctx.waterfall('approval/request', { agent: fakeAgent(session), toolName: 'bash' } as never, next as never)
    await vi.waitFor(() => { expect(transport.calls).toHaveLength(1) })
    expect(sentPayloads(transport)[0]!.body).toBe('Waiting for your approval')
    gate.resolve(undefined)
    await approval
    const questionGate = Promise.withResolvers<undefined>()
    const question = ctx.waterfall('user-questions/request', {
      agent: fakeAgent(session),
      questions: [
        { id: 'plan', question: 'Approve?', detail: 'plan', options: [{ label: 'Approve' }], intent: { kind: 'plan-review', approve: 'Approve' } },
      ],
    } as never, (() => questionGate.promise.then(() => ({ answers: [] }))) as never)
    await vi.waitFor(() => { expect(transport.calls).toHaveLength(2) })
    expect(sentPayloads(transport)[1]!.body).toBe('Plan waiting for your review')
    questionGate.resolve(undefined)
    await question
  })

  it('sends no Web Push for subagent-origin turns or input requests while ordinary and forked Sessions still notify', async () => {
    const subagent = fakeSession(sessionId, { origin: 'subagent' })
    const sub = await boot({}, { sessionTitle: 'Session title' })
    await sub.ctx.sessionPush.subscribe({ subscription: subscription(), locale: 'en' })
    sub.ctx.emit('session/event', subagent, {
      type: 'turn/end', seq: 1, time: 1, data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await sub.ctx.waterfall('approval/request', { agent: fakeAgent(subagent), toolName: 'bash' } as never, (() => Promise.resolve('allowed')) as never)
    await sub.ctx.waterfall('user-questions/request', {
      agent: fakeAgent(subagent),
      questions: [{ id: 'question', question: 'Continue?', options: [{ label: 'Yes' }] }],
    } as never, (() => Promise.resolve({ answers: [] })) as never)
    await sub.ctx.fiber.dispose()
    expect(sub.transport.calls).toEqual([])

    const ordinary = await boot({}, { sessionTitle: 'Session title' })
    await ordinary.ctx.sessionPush.subscribe({ subscription: subscription(), locale: 'en' })
    const session = fakeSession()
    ordinary.ctx.emit('session/event', session, {
      type: 'turn/end', seq: 1, time: 1, data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await vi.waitFor(() => { expect(ordinary.transport.calls).toHaveLength(1) })
    expect(sentPayloads(ordinary.transport)[0]).toMatchObject({ sessionId, body: 'Turn finished' })
    await ordinary.ctx.waterfall('approval/request', { agent: fakeAgent(session), toolName: 'bash' } as never, (() => Promise.resolve('allowed')) as never)
    await vi.waitFor(() => { expect(ordinary.transport.calls).toHaveLength(2) })
    expect(sentPayloads(ordinary.transport)[1]!.body).toBe('Waiting for your approval')
    const fork = fakeSession(SessionId('fork'), { parentSession: sessionId })
    ordinary.ctx.emit('session/event', fork, {
      type: 'turn/end', seq: 1, time: 1, data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await vi.waitFor(() => { expect(ordinary.transport.calls).toHaveLength(3) })
    expect(sentPayloads(ordinary.transport)[2]).toMatchObject({ sessionId: 'fork', body: 'Turn finished' })
    await ordinary.ctx.waterfall('approval/request', { agent: fakeAgent(fork), toolName: 'bash' } as never, (() => Promise.resolve('allowed')) as never)
    await vi.waitFor(() => { expect(ordinary.transport.calls).toHaveLength(4) })
    expect(sentPayloads(ordinary.transport)[3]!.body).toBe('Waiting for your approval')
  })

  it('prunes subscriptions reported gone by the push service', async () => {
    const transport = new FakeTransport()
    const { ctx, service, dir } = await boot({}, { transport })
    await service.subscribe({ subscription: subscription(), locale: 'en' })
    transport.results.push(statusError(404))
    ctx.emit('session/event', fakeSession(), {
      type: 'turn/end', seq: 1, time: 1, data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await vi.waitFor(() => { expect(transport.calls).toHaveLength(1) })
    await vi.waitFor(async () => {
      const after = await readFile(join(dir, 'subscriptions.json'), 'utf8')
      expect(JSON.parse(after)).toMatchObject({ subscriptions: [] })
    })
  })
})
