const assert = require('node:assert/strict')
const test = require('node:test')

const {
  createAISettingsIpcHandlers,
  createAISettingsService,
} = require('../ai-settings.cjs')
const { normalizeLocalEndpoint } = require('../ai-providers/local-openai.cjs')

const models = {
  openai: ['gpt-4o-mini', 'gpt-4.1-mini'],
  anthropic: ['claude-sonnet-4-5'],
  gemini: ['gemini-2.5-flash'],
  local: [],
}

function createHarness(options = {}) {
  const configs = options.configs ?? []
  const secrets = new Map()
  const calls = []
  const adapters = Object.keys(models).map((name) => ({
    name,
    listModels: () => models[name],
    validateConfiguration(config) {
      if (config.provider !== name) throw new Error('wrong provider')
      if (
        name !== 'local' &&
        !models[name].includes(config.model)
      ) {
        throw new Error('unsupported model')
      }
      if (name === 'local') {
        if (!config.model || config.model.length > 128) {
          throw new Error('invalid local model')
        }
        normalizeLocalEndpoint(config.baseUrl)
      }
    },
    validateRequest(request) {
      assert.equal(request.options.maxOutputTokens, 1)
      assert.equal(request.options.timeoutMs, options.timeoutMs ?? 15_000)
    },
    normalizeError(error) {
      return {
        type: 'error',
        error: {
          code: error.code ?? 'provider_unavailable',
          message: 'raw secret details should not escape',
        },
      }
    },
    async *stream(_request, signal) {
      calls.push({ provider: name, signal })
      if (options.stream) {
        yield* options.stream(name, signal)
      } else {
        yield { type: 'start' }
        yield { type: 'delta', text: 'OK' }
        yield { type: 'complete', finishReason: 'stop' }
      }
    },
  }))
  const store = {
    providers: {
      list: async () => configs,
      async create(config) {
        configs.push(config)
        return config
      },
      async update(config) {
        const index = configs.findIndex((entry) => entry.id === config.id)
        if (index === -1) throw new Error('not found')
        configs[index] = config
        return config
      },
    },
  }
  const secretStore = {
    hasSecret: (provider) => {
      if (options.secretUnavailable) {
        throw new Error('sensitive storage detail')
      }
      return secrets.has(provider)
    },
    saveSecret(provider, key) {
      secrets.set(provider, key)
    },
    removeSecret(provider) {
      return secrets.delete(provider)
    },
  }
  const service = createAISettingsService({
    store,
    secretStore,
    adapters,
    verifyLocalEndpoint: normalizeLocalEndpoint,
    connectionTimeoutMs: options.timeoutMs ?? 15_000,
  })
  return { adapters, calls, configs, secrets, service }
}

test('returns safe status and model lists without exposing stored credentials', async () => {
  const harness = createHarness({
    configs: [
      {
        id: 'openai-config',
        provider: 'openai',
        model: 'gpt-4o-mini',
        createdAt: '2026-12-25T10:00:00.000Z',
        updatedAt: '2026-12-25T10:00:00.000Z',
      },
      {
        id: 'local-config',
        provider: 'local',
        model: 'qwen2.5-coder:7b',
        baseUrl: 'http://127.0.0.1:11434/v1',
        createdAt: '2026-12-25T10:00:00.000Z',
        updatedAt: '2026-12-25T10:00:00.000Z',
      },
    ],
  })
  harness.secrets.set('openai', 'never-return-this-secret')

  const result = await harness.service.getStatus()
  const openai = result.providers.find((entry) => entry.provider === 'openai')
  const local = result.providers.find((entry) => entry.provider === 'local')
  assert.equal(openai.configured, true)
  assert.equal(openai.credentialSaved, true)
  assert.equal(openai.model, 'gpt-4o-mini')
  assert.deepEqual(openai.models, models.openai)
  assert.equal(local.configured, true)
  assert.equal(local.endpoint, 'http://127.0.0.1:11434/v1')
  assert.doesNotMatch(JSON.stringify(result), /never-return-this-secret/)
})

test('reports unavailable credential status without treating it as a missing key', async () => {
  const harness = createHarness({ secretUnavailable: true })
  const result = await harness.service.getStatus()
  const openai = result.providers.find((entry) => entry.provider === 'openai')
  assert.equal(openai.credentialStatus, 'unavailable')
  assert.equal(openai.credentialSaved, false)
  assert.doesNotMatch(JSON.stringify(result), /sensitive storage detail/)
})

test('saves and removes cloud credentials without returning key material', async () => {
  const harness = createHarness()
  const handlers = createAISettingsIpcHandlers({
    authorize: () => {},
    service: harness.service,
  })
  const key = 'synthetic-provider-key'
  assert.deepEqual(
    handlers.saveCredential({}, { provider: 'anthropic', apiKey: key }),
    { saved: true },
  )
  assert.deepEqual(await handlers.getStatus({}), {
    providers: [
      {
        provider: 'openai',
        configured: false,
        configurationError: undefined,
        credentialRequired: true,
        credentialSaved: false,
        credentialStatus: 'not-saved',
        models: models.openai,
        model: undefined,
      },
      {
        provider: 'anthropic',
        configured: false,
        configurationError: undefined,
        credentialRequired: true,
        credentialSaved: true,
        credentialStatus: 'saved',
        models: models.anthropic,
        model: undefined,
      },
      {
        provider: 'gemini',
        configured: false,
        configurationError: undefined,
        credentialRequired: true,
        credentialSaved: false,
        credentialStatus: 'not-saved',
        models: models.gemini,
        model: undefined,
      },
      {
        provider: 'local',
        configured: false,
        configurationError: undefined,
        credentialRequired: false,
        credentialSaved: false,
        credentialStatus: 'not-required',
        models: [],
        model: undefined,
      },
    ],
  })
  assert.deepEqual(
    handlers.removeCredential({}, { provider: 'anthropic' }),
    { removed: true },
  )
  assert.equal(harness.secrets.has('anthropic'), false)
  assert.throws(
    () =>
      handlers.saveCredential(
        {},
        { provider: 'local', apiKey: 'not-allowed' },
      ),
    /does not use an API key/,
  )
  assert.throws(
    () =>
      handlers.saveCredential(
        {},
        { provider: 'openai', apiKey: key, endpoint: 'https://attacker.invalid' },
      ),
    /unsupported fields/,
  )
  assert.doesNotMatch(JSON.stringify(await handlers.getStatus({})), /synthetic-provider-key/)
})

test('validates provider models and loopback endpoints before persistence', async () => {
  const harness = createHarness()
  assert.deepEqual(
    await harness.service.saveModel('openai', 'gpt-4o-mini'),
    { saved: true },
  )
  await assert.rejects(
    harness.service.saveModel('openai', 'unsupported-model'),
    /model/,
  )
  await assert.rejects(
    harness.service.saveLocalConfiguration(
      'qwen2.5-coder:7b',
      'http://10.0.0.2:11434/v1',
    ),
    /loopback|endpoint/,
  )
  assert.deepEqual(
    await harness.service.saveLocalConfiguration(
      'qwen2.5-coder:7b',
      'http://127.0.0.1:11434/v1',
    ),
    { saved: true },
  )
  assert.equal(harness.configs.length, 2)
})

test('rejects unauthorized settings IPC and unexpected payload fields', () => {
  const harness = createHarness()
  const handlers = createAISettingsIpcHandlers({
    authorize: (event) => {
      if (!event.authorized) throw new Error('untrusted renderer')
    },
    service: harness.service,
  })
  assert.throws(
    () =>
      handlers.saveModel(
        { authorized: false },
        { provider: 'openai', model: 'gpt-4o-mini' },
      ),
    /untrusted renderer/,
  )
  assert.throws(
    () =>
      handlers.saveModel(
        { authorized: true },
        { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'key' },
      ),
    /unsupported fields/,
  )
})

test('performs bounded provider connectivity tests without project code or secrets in results', async () => {
  const harness = createHarness({
    configs: [
      {
        id: 'config',
        provider: 'openai',
        model: 'gpt-4o-mini',
        createdAt: 'now',
        updatedAt: 'now',
      },
      {
        id: 'local-config',
        provider: 'local',
        model: 'local-model',
        baseUrl: 'http://127.0.0.1:11434/v1',
        createdAt: 'now',
        updatedAt: 'now',
      },
    ],
  })
  harness.secrets.set('openai', 'test-secret')
  const cloud = await harness.service.testConnection('openai')
  const local = await harness.service.testConnection('local')
  assert.deepEqual(cloud, {
    success: true,
    message: 'Connection test succeeded.',
  })
  assert.deepEqual(local, cloud)
  assert.deepEqual(
    harness.calls.map((call) => call.provider),
    ['openai', 'local'],
  )
  assert.doesNotMatch(JSON.stringify([cloud, local]), /test-secret|raw secret/)
})

test('normalizes provider errors and enforces connection-test timeout', async () => {
  const failed = createHarness({
    configs: [
      {
        id: 'config',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        createdAt: 'now',
        updatedAt: 'now',
      },
    ],
    stream: async function* () {
      yield {
        type: 'error',
        error: {
          code: 'unauthenticated',
          message: 'secret=private-value',
          response: { body: 'sensitive' },
        },
      }
    },
  })
  failed.secrets.set('gemini', 'credential')
  const failure = await failed.service.testConnection('gemini')
  assert.deepEqual(failure, {
    success: false,
    code: 'unauthenticated',
    message: 'Authentication failed. Check the saved API key.',
  })
  assert.doesNotMatch(JSON.stringify(failure), /private-value|sensitive|credential/)

  const invalidConfiguration = createHarness({
    configs: [
      {
        id: 'unsafe-local-config',
        provider: 'local',
        model: 'local-model',
        baseUrl: 'http://192.168.1.10:11434/v1',
        createdAt: 'now',
        updatedAt: 'now',
      },
    ],
  })
  const invalidResult =
    await invalidConfiguration.service.testConnection('local')
  assert.deepEqual(invalidResult, {
    success: false,
    code: 'invalid_request',
    message: 'The provider rejected the connection test.',
  })
  assert.equal(invalidConfiguration.calls.length, 0)

  const timed = createHarness({
    timeoutMs: 5,
    configs: [
      {
        id: 'config',
        provider: 'local',
        model: 'local-model',
        baseUrl: 'http://127.0.0.1:11434/v1',
        createdAt: 'now',
        updatedAt: 'now',
      },
    ],
    stream: async function* () {
      await new Promise(() => {})
      yield { type: 'complete', finishReason: 'stop' }
    },
  })
  const timeout = await timed.service.testConnection('local')
  assert.deepEqual(timeout, {
    success: false,
    code: 'timeout',
    message: 'The connection test timed out.',
  })
  assert.equal(timed.calls[0].signal.aborted, true)
})
