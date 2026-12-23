/** Installed provider defaults for configuration surfaces. */

import type { Provider } from '@earendil-works/pi-ai'
import type { LlmConfigurableProvider } from '@deepseek-ai/dsh-llm'
import { PROVIDER_DATA } from './provider-data.generated.ts'
import { FIREWORKS_NEXUS_BASE_URL, FIREWORKS_NEXUS_ENV } from './local-providers.ts'

/** Display metadata for adapter-owned providers that pi-ai does not ship. */
const LOCAL_PROVIDER_DATA: Readonly<Record<string, {
  env: readonly string[]
  defaultBaseURL?: string
  baseURLEnv?: readonly string[]
}>> = {
  'fireworks-nexus': {
    env: FIREWORKS_NEXUS_ENV,
    defaultBaseURL: FIREWORKS_NEXUS_BASE_URL,
  },
}

/**
 * Return generated display metadata without executing authentication.
 * @param provider - Installed catalog provider, possibly from a newer consumer dependency.
 * @returns Known metadata, or only a fixed public endpoint for an unrecorded provider.
 */
export function providerDefaultsOf(provider: Provider): Pick<LlmConfigurableProvider, 'nativeAuth' | 'defaultBaseURL' | 'baseURLEnv'> {
  const data = PROVIDER_DATA[provider.id] ?? LOCAL_PROVIDER_DATA[provider.id]
  // A consumer can install a newer pi-ai within the dependency range. An
  // unrecorded provider remains configurable without guessed auth metadata.
  if (data === undefined) return provider.baseUrl && !provider.baseUrl.includes('{') ? { defaultBaseURL: provider.baseUrl } : {}
  const { env, ...endpoint } = data
  return { ...endpoint, nativeAuth: { env, oauth: provider.auth.oauth !== undefined } }
}
