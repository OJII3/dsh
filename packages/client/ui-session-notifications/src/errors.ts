/** Host-side failures owned by Session Web Push delivery. */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Machine-routable Session Web Push failure codes. */
export type SessionPushErrorCode =
  | 'CONFIG_INVALID'
  | 'STORAGE_UNAVAILABLE'
  | 'SUBSCRIPTION_LIMIT'
  | 'VAPID_INVALID'
  | 'DELIVERY_FAILED'

/** Host Session Web Push failure with a stable code and retained cause. */
export class SessionPushError extends HarnessError {
  /**
   * @param message - safe diagnostic without subscription endpoints or keys.
   * @param code - stable failure class.
   * @param options - optional cause.
   */
  constructor(message: string, override readonly code: SessionPushErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'SessionPushError'
  }
}
