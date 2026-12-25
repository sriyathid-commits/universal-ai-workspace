const { randomUUID } = require('node:crypto')
const { calculateSnapshotHash } = require('./ai-context.cjs')

const SETTINGS_PROVIDERS = new Set([
  'openai',
  'anthropic',
  'gemini',
  'local',
])
const CLOUD_PROVIDERS = new Set(['openai', 'anthropic', 'gemini'])
const CONNECTION_TIMEOUT_MS = 15_000
const CONNECTION_OUTPUT_BYTES = 4096
const TEST_PROJECT_ID = '00000000-0000-4000-8000-000000000001'
const SAFE_CONNECTION_MESSAGES = Object.freeze({
  unauthenticated: 'Authentication failed. Check the saved API key.',
  permission_denied: 'The provider denied this connection test.',
  rate_limited: 'The provider rate limit was reached.',
  invalid_request: 'The provider rejected the connection test.',
  context_length_exceeded: 'The configured model cannot accept this test request.',
  timeout: 'The connection test timed out.',
  cancelled: 'The connection test was cancelled.',
  network: 'The provider could not be reached.',
  provider_unavailable: 'The provider is unavailable.',
  invalid_response: 'The provider returned an invalid response.',
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertExactPayload(payload, allowedKeys) {
  if (
    !isRecord(payload) ||
    Object.keys(payload).some((key) => !allowedKeys.includes(key))
  ) {
    throw new Error('The provider settings request contains unsupported fields.')
  }
}

function validateProvider(provider) {
  if (typeof provider !== 'string' || !SETTINGS_PROVIDERS.has(provider)) {
    throw new Error('The provider name is invalid.')
  }
  return provider
}

function validateModel(adapter, provider, model, baseUrl) {
  if (
    typeof model !== 'string' ||
    model.length === 0 ||
    model.length > 128
  ) {
    throw new Error('The provider model is invalid.')
  }
  const configuration = { provider, model }
  if (provider === 'local') configuration.baseUrl = baseUrl
  adapter.validateConfiguration(configuration)
}

function createAISettingsService(options = {}) {
  const store = options.store
  const secretStore = options.secretStore
  const verifyLocalEndpoint = options.verifyLocalEndpoint
  const connectionTimeoutMs =
    options.connectionTimeoutMs ?? CONNECTION_TIMEOUT_MS
  const adapters = new Map()

  if (
    !store ||
    typeof store.providers?.list !== 'function' ||
    typeof store.providers?.create !== 'function' ||
    typeof store.providers?.update !== 'function' ||
    !secretStore ||
    typeof secretStore.hasSecret !== 'function' ||
    typeof secretStore.saveSecret !== 'function' ||
    typeof secretStore.removeSecret !== 'function' ||
    !Number.isInteger(connectionTimeoutMs) ||
    connectionTimeoutMs < 1 ||
    connectionTimeoutMs > CONNECTION_TIMEOUT_MS
  ) {
    throw new Error('AI provider settings dependencies are unavailable.')
  }

  for (const adapter of options.adapters ?? []) {
    if (
      !adapter ||
      !SETTINGS_PROVIDERS.has(adapter.name) ||
      typeof adapter.validateConfiguration !== 'function' ||
      typeof adapter.validateRequest !== 'function' ||
      typeof adapter.normalizeError !== 'function' ||
      typeof adapter.stream !== 'function' ||
      adapters.has(adapter.name)
    ) {
      throw new Error('An AI provider settings adapter is invalid.')
    }
    adapters.set(adapter.name, adapter)
  }
  if (adapters.size !== SETTINGS_PROVIDERS.size) {
    throw new Error('AI provider settings adapters are incomplete.')
  }

  function getAdapter(provider) {
    const adapter = adapters.get(validateProvider(provider))
    if (!adapter) throw new Error('The selected provider is unavailable.')
    return adapter
  }

  async function readConfigurations() {
    const configs = await store.providers.list()
    if (!Array.isArray(configs)) {
      throw new Error('Provider configuration is unavailable.')
    }
    return configs.filter((config) =>
      SETTINGS_PROVIDERS.has(config?.provider),
    )
  }

  function modelList(adapter, config) {
    if (typeof adapter.listModels === 'function') {
      const models = adapter.listModels()
      return Array.isArray(models)
        ? models.filter(
            (model) =>
              typeof model === 'string' && model.length <= 128,
          )
        : []
    }
    return config ? [config.model] : []
  }

  async function getStatus() {
    const configs = await readConfigurations()
    return {
      providers: await Promise.all(
        [...SETTINGS_PROVIDERS].map(async (provider) => {
          const adapter = getAdapter(provider)
          const matches = configs.filter(
            (config) => config.provider === provider,
          )
          const config = matches.length === 1 ? matches[0] : undefined
          let configured = false
          if (config) {
            try {
              validateModel(
                adapter,
                provider,
                config.model,
                config.baseUrl,
              )
              configured = true
            } catch {
              configured = false
            }
          }
          let credentialSaved = false
          let credentialStatus = 'not-required'
          if (CLOUD_PROVIDERS.has(provider)) {
            credentialStatus = 'not-saved'
            try {
              credentialSaved = secretStore.hasSecret(provider) === true
              if (credentialSaved) credentialStatus = 'saved'
            } catch {
              credentialStatus = 'unavailable'
            }
          }
          return {
            provider,
            configured,
            configurationError:
              matches.length > 1
                ? 'Multiple configurations exist. Remove duplicate entries before using this provider.'
                : undefined,
            credentialRequired: CLOUD_PROVIDERS.has(provider),
            credentialSaved,
            credentialStatus,
            models: modelList(adapter, config),
            model: configured ? config.model : undefined,
            ...(provider === 'local' && configured
              ? { endpoint: config.baseUrl }
              : {}),
          }
        }),
      ),
    }
  }

  async function saveModel(provider, model) {
    const adapter = getAdapter(provider)
    if (provider === 'local') {
      throw new Error('Use local endpoint settings to configure a local model.')
    }
    assertExactPayload({ provider, model }, ['provider', 'model'])
    validateModel(adapter, provider, model)
    const configs = await readConfigurations()
    const matches = configs.filter((config) => config.provider === provider)
    if (matches.length > 1) {
      throw new Error('Multiple provider configurations exist.')
    }
    const now = new Date().toISOString()
    const existing = matches[0]
    const next = {
      id: existing?.id ?? randomUUID(),
      provider,
      model,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    if (existing) await store.providers.update(next)
    else await store.providers.create(next)
    return { saved: true }
  }

  async function saveLocalConfiguration(model, baseUrl) {
    const adapter = getAdapter('local')
    validateModel(adapter, 'local', model, baseUrl)
    if (typeof verifyLocalEndpoint === 'function') {
      verifyLocalEndpoint(baseUrl)
    }
    const configs = await readConfigurations()
    const matches = configs.filter((config) => config.provider === 'local')
    if (matches.length > 1) {
      throw new Error('Multiple local provider configurations exist.')
    }
    const now = new Date().toISOString()
    const existing = matches[0]
    const next = {
      id: existing?.id ?? randomUUID(),
      provider: 'local',
      model,
      baseUrl,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    if (existing) await store.providers.update(next)
    else await store.providers.create(next)
    return { saved: true }
  }

  function saveCredential(provider, apiKey) {
    validateProvider(provider)
    if (!CLOUD_PROVIDERS.has(provider)) {
      throw new Error('The local provider does not use an API key.')
    }
    if (typeof apiKey !== 'string' || apiKey.length > 4096) {
      throw new Error('The provider API key is invalid.')
    }
    secretStore.saveSecret(provider, apiKey)
    return { saved: true }
  }

  function removeCredential(provider) {
    validateProvider(provider)
    if (!CLOUD_PROVIDERS.has(provider)) {
      throw new Error('The local provider does not use an API key.')
    }
    return { removed: secretStore.removeSecret(provider) }
  }

  function createConnectionRequest(provider, model) {
    const capturedAt = new Date().toISOString()
    const snapshot = {
      contextId: randomUUID(),
      projectId: TEST_PROJECT_ID,
      capturedAt,
      contextVersion: 1,
      context: {
        projectId: TEST_PROJECT_ID,
        projectName: 'Connection test',
        projectDescription: '',
        projectType: 'unknown',
        framework: 'unknown',
        languages: [],
        tasks: [],
        memory: [],
        messages: [],
        includedFiles: [],
        omissions: [],
      },
      warnings: [],
    }
    snapshot.contextHash = calculateSnapshotHash(snapshot)
    return {
      requestId: randomUUID(),
      projectId: TEST_PROJECT_ID,
      provider,
      model,
      role: 'planner',
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      context: snapshot,
      options: {
        timeoutMs: connectionTimeoutMs,
        maxOutputTokens: 1,
      },
    }
  }

  async function testConnection(provider) {
    validateProvider(provider)
    const adapter = getAdapter(provider)
    const result = {
      success: false,
      message: 'The connection test could not be completed.',
    }
    let controller
    let connectionTimer
    try {
      const configs = await readConfigurations()
      const matches = configs.filter(
        (config) => config.provider === provider,
      )
      if (matches.length !== 1) {
        return {
          ...result,
          code: 'invalid_request',
          message: 'Configure exactly one provider model before testing.',
        }
      }
      const config = matches[0]
      try {
        validateModel(adapter, provider, config.model, config.baseUrl)
      } catch {
        return {
          ...result,
          code: 'invalid_request',
          message: SAFE_CONNECTION_MESSAGES.invalid_request,
        }
      }
      if (
        CLOUD_PROVIDERS.has(provider) &&
        secretStore.hasSecret(provider) !== true
      ) {
        return {
          ...result,
          code: 'unauthenticated',
          message: SAFE_CONNECTION_MESSAGES.unauthenticated,
        }
      }

      const request = createConnectionRequest(provider, config.model)
      adapter.validateRequest(request)
      controller = new AbortController()
      let outputBytes = 0
      const streamPromise = (async () => {
        let terminal
        for await (const event of adapter.stream(request, controller.signal)) {
          if (!isRecord(event)) continue
          if (event.type === 'delta') {
            if (typeof event.text !== 'string') {
              terminal = {
                type: 'error',
                error: { code: 'invalid_response' },
              }
              controller.abort()
              break
            }
            outputBytes += Buffer.byteLength(event.text, 'utf8')
            if (outputBytes > CONNECTION_OUTPUT_BYTES) {
              terminal = {
                type: 'error',
                error: { code: 'invalid_response' },
              }
              controller.abort()
              break
            }
          }
          if (event.type === 'complete' || event.type === 'cancelled') {
            terminal = event
            break
          }
          if (event.type === 'error') {
            terminal = event
            break
          }
        }
        return terminal
      })()
      const timedOut = new Promise((resolve) => {
        connectionTimer = setTimeout(
          () => resolve({ type: 'timeout' }),
          connectionTimeoutMs,
        )
      })
      const terminal = await Promise.race([streamPromise, timedOut])
      clearTimeout(connectionTimer)
      connectionTimer = undefined
      if (terminal?.type === 'complete') {
        return { success: true, message: 'Connection test succeeded.' }
      }
      if (terminal?.type === 'timeout') {
        controller.abort()
        return {
          success: false,
          code: 'timeout',
          message: SAFE_CONNECTION_MESSAGES.timeout,
        }
      }
      if (terminal?.type === 'cancelled') {
        return {
          success: false,
          code: 'cancelled',
          message: SAFE_CONNECTION_MESSAGES.cancelled,
        }
      }

      const emittedCode = terminal?.error?.code
      if (
        typeof emittedCode === 'string' &&
        SAFE_CONNECTION_MESSAGES[emittedCode]
      ) {
        return {
          success: false,
          code: emittedCode,
          message: SAFE_CONNECTION_MESSAGES[emittedCode],
        }
      }
      let normalized
      try {
        normalized = adapter.normalizeError(
          terminal?.error ?? { code: 'invalid_response' },
          request.requestId,
        )
      } catch {
        normalized = undefined
      }
      const code =
        typeof normalized?.error?.code === 'string' &&
        SAFE_CONNECTION_MESSAGES[normalized.error.code]
          ? normalized.error.code
          : 'provider_unavailable'
      return {
        success: false,
        code,
        message: SAFE_CONNECTION_MESSAGES[code],
      }
    } catch (error) {
      let normalized
      try {
        normalized = adapter.normalizeError(error, randomUUID())
      } catch {
        normalized = undefined
      }
      const code =
        typeof normalized?.error?.code === 'string' &&
        SAFE_CONNECTION_MESSAGES[normalized.error.code]
          ? normalized.error.code
          : 'provider_unavailable'
      return {
        success: false,
        code,
        message: SAFE_CONNECTION_MESSAGES[code],
      }
    } finally {
      clearTimeout(connectionTimer)
      controller?.abort()
    }
  }

  return Object.freeze({
    getStatus,
    removeCredential,
    saveCredential,
    saveLocalConfiguration,
    saveModel,
    testConnection,
  })
}

function createAISettingsIpcHandlers(options = {}) {
  const authorize = options.authorize
  const service = options.service
  if (typeof authorize !== 'function' || !service) {
    throw new Error('AI provider settings IPC dependencies are unavailable.')
  }

  function invoke(event, callback) {
    authorize(event)
    return callback()
  }

  return Object.freeze({
    getStatus: (event) => invoke(event, () => service.getStatus()),
    saveCredential: (event, payload) =>
      invoke(event, () => {
        assertExactPayload(payload, ['provider', 'apiKey'])
        return service.saveCredential(payload.provider, payload.apiKey)
      }),
    removeCredential: (event, payload) =>
      invoke(event, () => {
        assertExactPayload(payload, ['provider'])
        return service.removeCredential(payload.provider)
      }),
    saveModel: (event, payload) =>
      invoke(event, () => {
        assertExactPayload(payload, ['provider', 'model'])
        return service.saveModel(payload.provider, payload.model)
      }),
    saveLocalConfiguration: (event, payload) =>
      invoke(event, () => {
        assertExactPayload(payload, ['model', 'baseUrl'])
        return service.saveLocalConfiguration(
          payload.model,
          payload.baseUrl,
        )
      }),
    testConnection: (event, payload) =>
      invoke(event, () => {
        assertExactPayload(payload, ['provider'])
        return service.testConnection(payload.provider)
      }),
  })
}

module.exports = {
  CONNECTION_OUTPUT_BYTES,
  CONNECTION_TIMEOUT_MS,
  SAFE_CONNECTION_MESSAGES,
  createAISettingsIpcHandlers,
  createAISettingsService,
}
