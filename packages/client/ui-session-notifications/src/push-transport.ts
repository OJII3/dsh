/** Web Push sending through the maintained RFC 8291/8292 Web Crypto implementation. */
import { createECDH } from 'node:crypto'
import { buildPushPayload } from '@block65/webcrypto-web-push'
import { SessionPushError } from './errors.ts'
import type { PushSubscriptionRecord, VapidKeys } from './push-store.ts'

/** Options for one push service request. */
export interface PushSendOptions {
  /** VAPID contact subject. */
  readonly subject: string
  /** VAPID key pair used to sign the request. */
  readonly keys: VapidKeys
  /** Message retention time on the push service, in seconds. */
  readonly ttlSeconds: number
  /** Request timeout in milliseconds. */
  readonly timeoutMs: number
}

/** Injectable push delivery boundary so tests do not contact a push service. */
export interface PushTransport {
  /**
   * Send one encrypted payload to one browser subscription.
   * @param subscription - stored subscription endpoint and keys.
   * @param payload - JSON notification payload.
   * @param options - VAPID signing and request policy.
   */
  send(subscription: PushSubscriptionRecord, payload: string, options: PushSendOptions): Promise<void>
}

/**
 * Generate a fresh VAPID key pair in the format stored by {@link VapidKeyStore}.
 * @returns generated uncompressed P-256 public and private keys.
 */
export function generateVapidKeys(): VapidKeys {
  const curve = createECDH('prime256v1')
  curve.generateKeys()
  return {
    publicKey: curve.getPublicKey().toString('base64url'),
    privateKey: curve.getPrivateKey().toString('base64url'),
  }
}

/**
 * Create the production transport backed by `@block65/webcrypto-web-push`.
 * @returns a transport that sends only to the supplied subscription endpoint.
 */
export function createWebPushTransport(): PushTransport {
  return {
    async send(subscription, payload, options) {
      const request = await buildPushPayload(
        { data: payload, options: { ttl: options.ttlSeconds } },
        {
          endpoint: subscription.endpoint,
          expirationTime: subscription.expirationTime,
          keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
        },
        {
          subject: options.subject,
          publicKey: options.keys.publicKey,
          privateKey: options.keys.privateKey,
        },
      )
      const headers = new Headers()
      for (const [name, value] of Object.entries(request.headers)) {
        if (value !== undefined) headers.set(name, value)
      }
      let response: Response
      try {
        response = await fetch(subscription.endpoint, {
          method: 'POST',
          headers,
          body: request.body,
          redirect: 'error',
          signal: AbortSignal.timeout(options.timeoutMs),
        })
      } catch (error) {
        throw new SessionPushError('Push service request failed before a response', 'DELIVERY_FAILED', { cause: error })
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw Object.assign(
          new SessionPushError(`Push service responded with status ${String(response.status)}`, 'DELIVERY_FAILED'),
          { statusCode: response.status },
        )
      }
      await response.body?.cancel()
    },
  }
}
