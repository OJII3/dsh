/** Durable VAPID key and Web Push subscription storage under the Host state directory. */
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { SessionPushError } from './errors.ts'
import type { PushSubscriptionInput } from './types.ts'

const VAPID_VERSION = 1
const SUBSCRIPTIONS_VERSION = 1
const STORE_FILE_MODE = 0o600
const STORE_DIR_MODE = 0o700
const BASE64URL = /^[A-Za-z0-9_-]+$/u
const LOCALE = /^[A-Za-z0-9-]{1,35}$/u
const MAX_ENDPOINT_LENGTH = 2048
const MAX_KEY_LENGTH = 256

/** VAPID key pair used to sign Web Push requests. */
export interface VapidKeys {
  /** Public key encoded as unpadded base64url. */
  readonly publicKey: string
  /** Private key encoded as unpadded base64url. */
  readonly privateKey: string
}

/** Retained browser subscription with its notification locale and timestamps. */
export interface PushSubscriptionRecord extends PushSubscriptionInput {
  /** Browser locale used to localize notification copy. */
  readonly locale: string
  /** First accepted registration time in milliseconds. */
  readonly createdAt: number
  /** Last accepted registration or locale refresh time in milliseconds. */
  readonly updatedAt: number
}

const vapidFileSchema = z.strictObject({
  version: z.literal(VAPID_VERSION),
  publicKey: z.string().min(1),
  privateKey: z.string().min(1),
})

const subscriptionFileSchema = z.strictObject({
  version: z.literal(SUBSCRIPTIONS_VERSION),
  subscriptions: z.array(z.unknown()),
})

const storedSubscriptionSchema = z.strictObject({
  endpoint: z.string(),
  expirationTime: z.number().nullable(),
  keys: z.strictObject({ p256dh: z.string(), auth: z.string() }),
  locale: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
})

/**
 * Decode and validate one base64url value.
 * @param value - encoded text.
 * @returns decoded bytes, or undefined for malformed text.
 */
function decodeBase64Url(value: string): Buffer | undefined {
  if (value.length === 0 || value.length > MAX_KEY_LENGTH || !BASE64URL.test(value)) return undefined
  return Buffer.from(value, 'base64url')
}

/**
 * Validate one VAPID key pair.
 * @param keys - public and private base64url strings.
 * @returns whether both keys decode to their Web Push fixed lengths.
 */
export function isValidVapidKeys(keys: VapidKeys): boolean {
  const publicKey = decodeBase64Url(keys.publicKey)
  return publicKey?.length === 65
    && publicKey[0] === 0x04
    && decodeBase64Url(keys.privateKey)?.length === 32
}

/**
 * Validate the VAPID contact subject.
 * @param subject - configured `mailto:` or `https:` contact.
 * @returns whether the subject satisfies the Web Push VAPID claim rules.
 */
export function isValidVapidSubject(subject: string): boolean {
  if (subject.length > 512) return false
  if (subject.startsWith('mailto:')) return subject.length > 'mailto:'.length && !/\s/u.test(subject)
  if (!subject.startsWith('https://')) return false
  try {
    const url = new URL(subject)
    return url.protocol === 'https:' && url.hostname.length > 0
  } catch (_invalidSubjectUrl: unknown) {
    return false
  }
}

/**
 * Validate one push subscription endpoint.
 * @param endpoint - browser-reported push service URL.
 * @returns whether the endpoint is a bounded HTTPS URL on a public hostname with the default port.
 */
export function isValidPushEndpoint(endpoint: string): boolean {
  if (endpoint.length === 0 || endpoint.length > MAX_ENDPOINT_LENGTH || /\s/u.test(endpoint)) return false
  let url: URL
  try {
    url = new URL(endpoint)
  } catch (_invalidEndpointUrl: unknown) {
    return false
  }
  if (url.protocol !== 'https:' || url.hostname.length === 0) return false
  if (url.username !== '' || url.password !== '') return false
  if (url.port !== '') return false
  const host = url.hostname.toLowerCase().replace(/\.$/u, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return false
  if (host.startsWith('[') && host.endsWith(']')) return false
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host)) return false
  if (host.includes(':')) return false
  return true
}

/**
 * Validate one browser locale label.
 * @param locale - browser-reported locale.
 * @returns whether the label is bounded and safe to retain.
 */
export function isValidPushLocale(locale: string): boolean {
  return LOCALE.test(locale)
}

/**
 * Validate a subscription's encryption keys.
 * @param keys - browser-created subscription keys.
 * @returns whether both keys decode to RFC 8291 lengths.
 */
export function isValidPushKeys(keys: PushSubscriptionInput['keys']): boolean {
  const publicKey = decodeBase64Url(keys.p256dh)
  return publicKey?.length === 65
    && publicKey[0] === 0x04
    && decodeBase64Url(keys.auth)?.length === 16
}

/**
 * Validate one subscription input at the Remote boundary.
 * @param input - untrusted subscription fields.
 * @returns the first invalid field name, or undefined when valid.
 */
export function invalidPushSubscriptionField(input: PushSubscriptionInput): string | undefined {
  if (!isValidPushEndpoint(input.endpoint)) return 'endpoint'
  if (input.expirationTime !== null
    && (!Number.isFinite(input.expirationTime) || input.expirationTime < 0)) return 'expirationTime'
  if (!isValidPushKeys(input.keys)) return 'keys'
  return undefined
}

/** Read one JSON file, returning undefined when it does not exist. */
async function readJsonFile(path: string): Promise<unknown> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new SessionPushError('Push notification storage could not be read', 'STORAGE_UNAVAILABLE', { cause: error })
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed
  } catch (error) {
    throw new SessionPushError('Push notification storage is not valid JSON', 'STORAGE_UNAVAILABLE', { cause: error })
  }
}

/** Persist one JSON file atomically with owner-only permissions. */
async function writeJsonFile(path: string, value: unknown): Promise<void> {
  try {
    await writeFileAtomic(path, `${JSON.stringify(value)}\n`, { mode: STORE_FILE_MODE, dirMode: STORE_DIR_MODE })
  } catch (error) {
    throw new SessionPushError('Push notification storage could not be written', 'STORAGE_UNAVAILABLE', { cause: error })
  }
}

/** Ensure the owner directory exists before taking its file lock. */
async function ensureDirectory(directory: string): Promise<void> {
  try {
    await mkdir(directory, { recursive: true, mode: STORE_DIR_MODE })
  } catch (error) {
    throw new SessionPushError('Push notification storage directory is unavailable', 'STORAGE_UNAVAILABLE', { cause: error })
  }
}

/** Whether a thrown failure is the atomic-write lock timeout. */
function isFileLockTimeout(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'FILE_LOCK_TIMEOUT'
}

/** Run one read-modify-write under the cross-process writer lock for one file. */
async function withStoreLock<T>(directory: string, path: string, operation: () => Promise<T>): Promise<T> {
  await ensureDirectory(directory)
  try {
    return await withFileLock(path, operation)
  } catch (error) {
    if (error instanceof SessionPushError) throw error
    if (isFileLockTimeout(error)) {
      throw new SessionPushError('Push notification storage lock timed out', 'STORAGE_UNAVAILABLE', { cause: error })
    }
    throw new SessionPushError('Push notification storage is unavailable', 'STORAGE_UNAVAILABLE', { cause: error })
  }
}

/** VAPID key file owner; generates and persists the pair only when the file is absent. */
export class VapidKeyStore {
  /** @param directory - Host state directory containing the key file. */
  constructor(private readonly directory: string) {}

  /**
   * Read the persisted key pair or create and persist a fresh one under the file lock.
   * @param generate - key generator invoked only when no key file exists.
   * @returns validated key pair.
   * @throws SessionPushError when persisted keys are malformed or storage fails.
   */
  async loadOrCreate(generate: () => VapidKeys): Promise<VapidKeys> {
    const path = join(this.directory, 'vapid.json')
    return await withStoreLock(this.directory, path, async () => {
      const raw = await readJsonFile(path)
      if (raw === undefined) {
        const generated = generate()
        if (!isValidVapidKeys(generated)) {
          throw new SessionPushError('Generated VAPID keys are invalid', 'VAPID_INVALID')
        }
        await writeJsonFile(path, { version: VAPID_VERSION, ...generated })
        return generated
      }
      const parsed = vapidFileSchema.safeParse(raw)
      if (!parsed.success) {
        throw new SessionPushError('Persisted VAPID keys are malformed', 'VAPID_INVALID', { cause: parsed.error })
      }
      const keys = { publicKey: parsed.data.publicKey, privateKey: parsed.data.privateKey }
      if (!isValidVapidKeys(keys)) {
        throw new SessionPushError('Persisted VAPID keys are invalid', 'VAPID_INVALID')
      }
      return keys
    })
  }
}

/** Cross-process-safe subscription file owner; every mutation re-reads under the writer lock. */
export class PushSubscriptionStore {
  private readonly path: string

  /**
   * @param directory - Host state directory containing the subscription file.
   * @param warn - safe diagnostic sink for dropped malformed records.
   */
  constructor(private readonly directory: string, private readonly warn: (message: string) => void) {
    this.path = join(directory, 'subscriptions.json')
  }

  /**
   * Read retained subscriptions, dropping malformed records and rewriting the cleaned file under the lock.
   * @returns nothing; retained subscriptions are read through {@link list}.
   * @throws SessionPushError when the file itself is unreadable or not the expected document.
   */
  async load(): Promise<void> {
    const { dropped } = await this.readRecords()
    if (dropped === 0) return
    this.warn(`session-push: dropped ${String(dropped)} malformed stored subscription(s)`)
    await withStoreLock(this.directory, this.path, async () => {
      const current = await this.readRecords()
      await this.persist(current.records)
    })
  }

  /**
   * Read the current persisted subscriptions without taking the writer lock.
   * @returns a detached snapshot of all retained subscriptions in file order.
   */
  async list(): Promise<readonly PushSubscriptionRecord[]> {
    return (await this.readRecords()).records
  }

  /**
   * Insert or refresh one subscription under the writer lock. An existing endpoint updates its keys, expiry, locale, and update time.
   * @param input - validated subscription fields.
   * @param locale - validated browser locale.
   * @param maxSubscriptions - maximum distinct endpoints retained.
   * @param now - current time in milliseconds.
   * @throws SessionPushError for the subscription limit or storage failure.
   */
  async upsert(input: PushSubscriptionInput, locale: string, maxSubscriptions: number, now: number): Promise<void> {
    await withStoreLock(this.directory, this.path, async () => {
      const { records } = await this.readRecords()
      const existingIndex = records.findIndex(record => record.endpoint === input.endpoint)
      if (existingIndex < 0 && records.length >= maxSubscriptions) {
        throw new SessionPushError('The Host retained its maximum push subscriptions', 'SUBSCRIPTION_LIMIT')
      }
      const existing = existingIndex < 0 ? undefined : records[existingIndex]
      const record: PushSubscriptionRecord = {
        endpoint: input.endpoint,
        expirationTime: input.expirationTime,
        keys: { p256dh: input.keys.p256dh, auth: input.keys.auth },
        locale,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      }
      const next = existingIndex < 0
        ? [...records, record]
        : records.map((current, index) => index === existingIndex ? record : current)
      await this.persist(next)
    })
  }

  /**
   * Remove one endpoint under the writer lock, persisting only when it was retained.
   * @param endpoint - validated push endpoint.
   * @throws SessionPushError when persistence fails.
   */
  async remove(endpoint: string): Promise<void> {
    await withStoreLock(this.directory, this.path, async () => {
      const { records } = await this.readRecords()
      if (!records.some(record => record.endpoint === endpoint)) return
      await this.persist(records.filter(record => record.endpoint !== endpoint))
    })
  }

  /**
   * Remove several dead endpoints in one persisted write under the writer lock.
   * @param endpoints - endpoints the push service reported gone.
   * @throws SessionPushError when persistence fails.
   */
  async prune(endpoints: readonly string[]): Promise<void> {
    const dead = new Set(endpoints)
    if (dead.size === 0) return
    await withStoreLock(this.directory, this.path, async () => {
      const { records } = await this.readRecords()
      const next = records.filter(record => !dead.has(record.endpoint))
      if (next.length === records.length) return
      await this.persist(next)
    })
  }

  private async readRecords(): Promise<{ readonly records: readonly PushSubscriptionRecord[]; readonly dropped: number }> {
    const raw = await readJsonFile(this.path)
    if (raw === undefined) return { records: [], dropped: 0 }
    const parsedFile = subscriptionFileSchema.safeParse(raw)
    if (!parsedFile.success) {
      throw new SessionPushError('Stored push subscriptions are malformed', 'STORAGE_UNAVAILABLE', { cause: parsedFile.error })
    }
    let dropped = 0
    const records: PushSubscriptionRecord[] = []
    for (const entry of parsedFile.data.subscriptions) {
      const parsed = storedSubscriptionSchema.safeParse(entry)
      if (!parsed.success) {
        dropped += 1
        continue
      }
      const { endpoint, expirationTime, keys, locale, createdAt, updatedAt } = parsed.data
      if (invalidPushSubscriptionField({ endpoint, expirationTime, keys }) !== undefined
        || !isValidPushLocale(locale)
        || !Number.isFinite(createdAt) || !Number.isFinite(updatedAt)) {
        dropped += 1
        continue
      }
      records.push({ endpoint, expirationTime, keys, locale, createdAt, updatedAt })
    }
    return { records, dropped }
  }

  private async persist(records: readonly PushSubscriptionRecord[]): Promise<void> {
    await writeJsonFile(this.path, { version: SUBSCRIPTIONS_VERSION, subscriptions: records })
  }
}
