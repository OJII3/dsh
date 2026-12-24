/** Real Loader composition: the notifications Host row boots from cordis.yml and persists push state. */
import { createECDH, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import * as Notifications from '../src/index.ts'

const PACKAGE = '@deepseek-ai/dsh-client-ui-session-notifications'
let context: Context | undefined
let root: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function boot(storageDir: string): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-session-push-loader-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    `- name: '${PACKAGE}'`,
    '  config:',
    `    storageDir: ${JSON.stringify(storageDir)}`,
    "    subject: 'mailto:user@example.com'",
    '',
  ].join('\n'))
  const ctx = context = new Context()
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (specifier !== PACKAGE) throw new Error(`unexpected Loader import: ${specifier}`)
      return Notifications
    },
  } as never
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return ctx
}

describe('Session push Loader composition', () => {
  it('mounts the Host service, retains subscriptions across restarts, and removes them on unsubscribe', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-session-push-data-'))
    try {
      const first = await boot(dir)
      const service = first.sessionPush
      expect(service).toBeDefined()
      const info = await service.info()
      expect(info.enabled).toBe(true)
      const curve = createECDH('prime256v1')
      curve.generateKeys()
      const subscription = {
        endpoint: 'https://push.example.test/composition',
        expirationTime: null,
        keys: { p256dh: curve.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
      }
      await service.subscribe({ subscription, locale: 'en' })
      expect(JSON.parse(await readFile(join(dir, 'subscriptions.json'), 'utf8'))).toMatchObject({
        subscriptions: [{ endpoint: subscription.endpoint, locale: 'en' }],
      })
      expect(JSON.parse(await readFile(join(dir, 'vapid.json'), 'utf8'))).toMatchObject({ version: 1 })
      await first.fiber.dispose()

      const second = await boot(dir)
      expect(await second.sessionPush.info()).toEqual(info)
      await second.sessionPush.unsubscribe(subscription.endpoint)
      expect(JSON.parse(await readFile(join(dir, 'subscriptions.json'), 'utf8'))).toEqual({ version: 1, subscriptions: [] })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
