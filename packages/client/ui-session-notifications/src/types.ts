/** Wire types shared by the Session Web Push Host face and its Client callers. */

/** Browser-created Web Push subscription keys. */
export interface PushSubscriptionKeys {
  /** P-256 ECDH public key, base64url without padding. */
  readonly p256dh: string
  /** 16-byte authentication secret, base64url without padding. */
  readonly auth: string
}

/** One browser Web Push subscription as created by `PushManager`. */
export interface PushSubscriptionInput {
  /** Push service endpoint URL owned by the browser's push service. */
  readonly endpoint: string
  /** Browser-reported expiry time in milliseconds, or null when it does not expire. */
  readonly expirationTime: number | null
  /** Encryption keys for the subscription. */
  readonly keys: PushSubscriptionKeys
}

/** Request to register or refresh one browser subscription and its notification locale. */
export interface SessionPushSubscribeRequest {
  /** Browser subscription to retain against future Session notifications. */
  readonly subscription: PushSubscriptionInput
  /** Active browser locale used to localize notification text. */
  readonly locale: string
}

/** Host Web Push subscription capability read by a Client page. */
export interface SessionPushInfo {
  /** Whether the Host accepts subscriptions and can deliver pushes. */
  readonly enabled: boolean
  /** VAPID public key for PushManager subscriptions, or null when push is unavailable. */
  readonly publicKey: string | null
  /**
   * Why push is unavailable when {@link enabled} is false. `disabled` is an
   * authoritative deployment switch; `unavailable` is a retryable Host state
   * such as unreadable storage or a closing service.
   */
  readonly reason?: 'disabled' | 'unavailable'
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** A subscription request failed validation before storage changed. */
    'session-push/invalid-subscription': { readonly field: string }
    /** The Host retained its configured maximum subscriptions. */
    'session-push/subscription-limit': { readonly max: number }
    /** The Host could not read or write its push subscription state. */
    'session-push/storage-unavailable': {}
    /** Push delivery is disabled or unavailable on this Host. */
    'session-push/unavailable': {}
  }
}
