/** Host-side classification of a user-question batch matching the Client plan-review rule. */
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'

/**
 * Classify one user-question request as a plan review or a generic question.
 * Mirrors the Client `planReviewOf` narrowing exactly: one question, plan-review
 * intent with detail, not multi-select, at most two options, and an approve option.
 * @param questions - the request's whole question batch.
 * @returns `plan-review` when the Client presents the plan-review card, otherwise `question`.
 */
export function requestedQuestionKind(questions: readonly AskUserQuestionItem[]): 'plan-review' | 'question' {
  if (questions.length !== 1) return 'question'
  // Length-checked above; the index read narrows the batch to its only question.
  const question = questions[0] as AskUserQuestionItem
  const intent = question.intent
  if (intent?.kind !== 'plan-review' || question.detail === undefined) return 'question'
  if (question.multiSelect === true) return 'question'
  const options = question.options ?? []
  if (options.length > 2) return 'question'
  if (!options.some(option => option.label === intent.approve)) return 'question'
  return 'plan-review'
}
