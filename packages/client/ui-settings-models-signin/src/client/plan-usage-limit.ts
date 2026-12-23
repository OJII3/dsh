/**
 * Provider failure code OpenAI returns when a request outruns the plan usage a
 * sign-in authorized. pi-ai flattens provider failures to their message text —
 * as the adapter's own error classifier already notes — so a surface detects
 * this state by finding this code in the reported failure.
 */
export const PLAN_USAGE_LIMIT_CODE = 'subscription_sharing_usage_limit_exceeded'
