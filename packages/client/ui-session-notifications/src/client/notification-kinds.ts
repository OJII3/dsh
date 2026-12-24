/** Interaction kinds whose notifications the Host owns while Web Push is active. */
const HOST_PUSHED_INTERACTION_KINDS: ReadonlySet<string> = new Set(['approval', 'plan-review', 'question'])

/**
 * Whether the Host Web Push path owns notifications for one pending interaction kind.
 * @param kind - domain interaction kind.
 * @returns true for approval, plan-review, and question requests.
 */
export function isHostPushedInteractionKind(kind: string): boolean {
  return HOST_PUSHED_INTERACTION_KINDS.has(kind)
}
