/**
 * Providers this adapter serves beside the installed pi-ai catalog.
 * @module dsh-llm-pi-ai/local-providers
 */
import type { Api, ApiKeyAuth, Model, Provider, ProviderStreams } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'

/** Environment variables the Fireworks Nexus route reads, in lookup order. */
export const FIREWORKS_NEXUS_ENV: readonly string[] = ['FIREWORKS_NEXUS_API_KEY', 'FIREWORKS_API_KEY']

/** Provider endpoint shown by configuration surfaces when the profile leaves one unset. */
export const FIREWORKS_NEXUS_BASE_URL = 'https://api.fireworks.ai/inference/v1'

const FIREWORKS_NEXUS_ID = 'fireworks-nexus'

const AUTO_MODEL: Model<'openai-completions'> = {
  id: 'auto',
  name: 'Nexus Auto',
  api: 'openai-completions',
  provider: FIREWORKS_NEXUS_ID,
  baseUrl: FIREWORKS_NEXUS_BASE_URL,
  reasoning: true,
  input: ['text', 'image'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1048575,
  maxTokens: 131072,
  compat: { sendSessionAffinityHeaders: true },
  thinkingLevelMap: {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: 'max',
  },
}

const DEEPSEEK_V4P1_FLASH_1214_MODEL: Model<'openai-completions'> = {
  id: 'accounts/fireworks/models/deepseek-v4p1-flash-1214',
  name: 'DeepSeek V4.1 Flash 1214',
  api: 'openai-completions',
  provider: FIREWORKS_NEXUS_ID,
  baseUrl: FIREWORKS_NEXUS_BASE_URL,
  reasoning: true,
  input: ['text', 'image'],
  cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
  contextWindow: 1048576,
  maxTokens: 384000,
  compat: { sendSessionAffinityHeaders: true },
  thinkingLevelMap: {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: 'max',
  },
  inputLimits: {
    images: {
      resize: {
        maxWidth: 2000,
        maxHeight: 2000,
        maxBytes: 4718592,
        jpegQuality: 80,
      },
    },
  },
}

const DEEPSEEK_V4P1_FLASH_1214_ULTRAFAST_MODEL: Model<'openai-completions'> = {
  id: 'accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast',
  name: 'DeepSeek V4.1 Flash 1214 Ultra-fast',
  api: 'openai-completions',
  provider: FIREWORKS_NEXUS_ID,
  baseUrl: FIREWORKS_NEXUS_BASE_URL,
  reasoning: true,
  input: ['text', 'image'],
  cost: { input: 0.375, output: 1.5, cacheRead: 0.0075, cacheWrite: 0 },
  contextWindow: 1048576,
  maxTokens: 384000,
  compat: { sendSessionAffinityHeaders: true },
  thinkingLevelMap: {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: 'max',
  },
  inputLimits: {
    images: {
      resize: {
        maxWidth: 2000,
        maxHeight: 2000,
        maxBytes: 4718592,
        jpegQuality: 80,
      },
    },
  },
}

const FIREWORKS_NEXUS_MODELS: readonly Model<Api>[] = [
  AUTO_MODEL,
  DEEPSEEK_V4P1_FLASH_1214_MODEL,
  DEEPSEEK_V4P1_FLASH_1214_ULTRAFAST_MODEL,
]

/**
 * Load one pi-ai API implementation on first use so the browser-worker preview
 * can construct this provider without loading Node-only protocol modules.
 * @param load - factory for the protocol implementation.
 * @returns a stream implementation that resolves the factory on first request.
 */
function lazyStreams(load: () => ProviderStreams): ProviderStreams {
  let streams: ProviderStreams | undefined
  const current = (): ProviderStreams => (streams ??= load())
  return {
    stream: (model, context, options) => current().stream(model, context, options),
    streamSimple: (model, context, options) => current().streamSimple(model, context, options),
  }
}

const STREAMS: Partial<Record<Api, ProviderStreams>> = {
  'openai-completions': lazyStreams(openAICompletionsApi),
}

const API_KEY_AUTH: ApiKeyAuth = {
  name: 'Fireworks Nexus API key',
  resolve: async ({ ctx, credential, signal }) => {
    signal.throwIfAborted()
    if (credential?.key) {
      return {
        auth: { apiKey: credential.key },
        ...credential.env === undefined ? {} : { env: credential.env },
        source: 'stored credential',
      }
    }
    for (const envVar of FIREWORKS_NEXUS_ENV) {
      const value = await ctx.env(envVar)
      signal.throwIfAborted()
      if (value) return { auth: { apiKey: value }, source: envVar }
    }
    return undefined
  },
}

function streamsFor(model: Model<Api>): ProviderStreams {
  const streams = STREAMS[model.api]
  if (streams === undefined) {
    throw /* plain-error: invalid provider model api invariant; callers never branch on a code. */ new Error(
      `fireworks-nexus: no API implementation for "${model.api}"`,
    )
  }
  return streams
}

const FIREWORKS_NEXUS_PROVIDER: Provider = {
  id: FIREWORKS_NEXUS_ID,
  name: 'Fireworks Nexus',
  baseUrl: FIREWORKS_NEXUS_BASE_URL,
  auth: { apiKey: API_KEY_AUTH },
  getModels: () => FIREWORKS_NEXUS_MODELS,
  stream: (model, context, options) => streamsFor(model).stream(model, context, options),
  streamSimple: (model, context, options) => streamsFor(model).streamSimple(model, context, options),
}

/**
 * Providers this adapter serves beside the installed pi-ai catalog, in catalog order.
 * @returns the adapter-owned providers.
 */
export function localProviders(): readonly Provider[] {
  return [FIREWORKS_NEXUS_PROVIDER]
}

/**
 * One adapter-owned provider by route key.
 * @param id - provider route key.
 * @returns the matching provider, when this adapter owns it.
 */
export function localProvider(id: string): Provider | undefined {
  return id === FIREWORKS_NEXUS_ID ? FIREWORKS_NEXUS_PROVIDER : undefined
}
