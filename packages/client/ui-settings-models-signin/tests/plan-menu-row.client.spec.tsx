// @vitest-environment jsdom
/** The model menu's plan row: it states the plan only when a sign-in pays. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { PlanMenuRow } from '../src/client/PlanMenuRow.tsx'
import type {} from '../src/client/index.ts'
import type { ModelSignInFlowView } from '../src/types.ts'

afterEach(cleanup)

const t = (key: string): string => key

/** One flow whose stored record came from a sign-in. */
const GRANTED: ModelSignInFlowView = {
  key: 'llm-pi-ai/openai-codex',
  provider: 'openai-codex',
  label: 'OpenAI (ChatGPT plan)',
  methods: [{ id: 'oauth', label: 'OpenAI (ChatGPT plan)' }],
  signedIn: true,
  credential: 'grant',
}

/** Render the row over one flow and one selection. */
function bench(options: { flows?: readonly ModelSignInFlowView[]; provider?: string | null } = {}) {
  const dismiss = vi.fn()
  const provider = options.provider === undefined ? 'openai-codex' : options.provider
  const props: Partial<Parameters<typeof PlanMenuRow>[0]> = {
    dismiss,
    current: provider === null ? null : { provider, model: 'gpt-6.2-sol' },
    list: vi.fn(async () => [...options.flows ?? [GRANTED]]),
    t,
  }
  render(<PlanMenuRow {...props as Parameters<typeof PlanMenuRow>[0]} />)
  return { dismiss }
}

describe('PlanMenuRow', () => {
  it('names the plan and offers its usage page when a sign-in pays', async () => {
    bench()

    const row = await screen.findByRole('menuitem')
    expect(row.textContent).toContain('planInUse')
    expect(row.textContent).toContain('manageUsage')
    expect(row.getAttribute('href')).toBe('https://chatgpt.com/settings/usage')
  })

  it('closes the menu when the row is taken', async () => {
    const { dismiss } = bench()

    ;(await screen.findByRole('menuitem')).click()
    expect(dismiss).toHaveBeenCalled()
  })

  it('says nothing when an API key pays for the selection', async () => {
    bench({ flows: [{ ...GRANTED, credential: 'api-key', signedIn: false }] })

    await waitFor(() => { expect(screen.queryByRole('menuitem')).toBeNull() })
  })

  it('says nothing while no selection has resolved', async () => {
    bench({ provider: null })

    await waitFor(() => { expect(screen.queryByRole('menuitem')).toBeNull() })
  })

  it('says nothing for a provider no flow serves', async () => {
    bench({ provider: 'anthropic' })

    await waitFor(() => { expect(screen.queryByRole('menuitem')).toBeNull() })
  })
})
