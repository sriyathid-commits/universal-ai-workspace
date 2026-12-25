const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')

const {
  calculateSnapshotHash,
  verifyProjectContextSnapshot,
} = require('../ai-context.cjs')
const {
  createAIManager,
  createAIIpcHandlers,
} = require('../ai-manager.cjs')
const { createAnthropicAdapter } = require('../ai-providers/anthropic.cjs')
const { createGeminiAdapter } = require('../ai-providers/gemini.cjs')
const { createLocalOpenAIAdapter } = require('../ai-providers/local-openai.cjs')

function contextFixture(projectId = 'project-1') {
  const snapshot = {
    contextId: '123e4567-e89b-42d3-a456-426614174011',
    projectId,
    capturedAt: '2026-12-25T10:00:00.000Z',
    contextVersion: 1,
    context: {
      projectId,
      projectName: 'Test project',
      projectDescription: 'Untrusted project description.',
      projectType: 'web',
      framework: 'react-typescript',
      languages: [],
      tasks: [],
      memory: [],
      messages: [],
      includedFiles: [],
      omissions: [],
    },
    warnings: [],
  }
  return Object.freeze({
    ...snapshot,
    contextHash: calculateSnapshotHash(snapshot),
  })
}

function request(overrides = {}) {
  return {
    projectId: 'project-1',
    provider: 'openai',
    model: 'gpt-4o-mini',
    role: 'coder',
    message: 'Help with this project.',
    ...overrides,
  }
}

function createHarness(options = {}) {
  const events = []
  const calls = []
  const conversationHistory = options.conversationHistory ?? {
    create: (entry) => entry,
    listByProject: () => [],
  }
  const snapshot = options.snapshot ?? contextFixture()
  const adapter = {
    name: 'openai',
    validateConfiguration(configuration) {
      assert.deepEqual(configuration, {
        provider: 'openai',
        model: 'gpt-4o-mini',
      })
    },
    listModels: () => ['gpt-4o-mini'],
    validateRequest(providerRequest) {
      calls.push(providerRequest)
    },
    async *stream(providerRequest, signal) {
      if (options.stream) {
        yield* options.stream(providerRequest, signal)
      } else {
        yield { type: 'start', requestId: providerRequest.requestId }
        yield {
          type: 'delta',
          requestId: providerRequest.requestId,
          text: 'response',
        }
        yield {
          type: 'complete',
          requestId: providerRequest.requestId,
          finishReason: 'stop',
        }
      }
    },
    normalizeError(error) {
      return {
        type: 'error',
        error: {
          code: error?.code ?? 'provider_unavailable',
          message: error?.message ?? 'raw secret text',
          retryable: false,
        },
      }
    },
    dispose() {},
  }
  const secretStore = {
    hasSecret: () => options.hasSecret !== false,
  }
  const store = {
    projects: {
      getById: async (projectId) =>
        options.projectMissing
          ? undefined
          : { id: projectId, rootPath: 'C:\\projects\\test' },
    },
    providers: {
      list: async () =>
        options.providerConfig === false
          ? []
          : [
              {
                id: 'config-1',
                provider: 'openai',
                model: 'gpt-4o-mini',
                ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
              },
            ],
    },
    conversationHistory,
  }
  const contextService = {
    assemble: async (input) => {
      options.onAssemble?.(input)
      return snapshot
    },
  }
  const manager = createAIManager({
    store,
    conversationHistory,
    secretStore,
    contextService,
    verifyProjectContextSnapshot:
      options.verifySnapshot ?? verifyProjectContextSnapshot,
    adapters: [adapter],
    maxConcurrentRequests: options.maxConcurrentRequests ?? 3,
    requestTimeoutMs: options.requestTimeoutMs ?? 5000,
    maxOutputBytes: options.maxOutputBytes ?? 1024,
    onEvent: (event, owner) => {
      events.push({ event, owner })
    },
  })
  return { adapter, calls, events, manager, snapshot }
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail('Timed out waiting for the expected AI manager state.')
}

function eventTypes(harness, requestId) {
  return harness.events
    .map(({ event }) => event)
    .filter((event) => event.requestId === requestId)
    .map((event) => event.type)
}

test('runs a valid request through context assembly and normalized streaming', async () => {
  let contextRequest
  const harness = createHarness({
    onAssemble: (input) => {
      contextRequest = input
    },
  })
  const owner = new EventEmitter()
  const { requestId } = { requestId: harness.manager.start(request(), owner) }
  await waitFor(() =>
    eventTypes(harness, requestId).includes('complete'),
  )

  assert.match(
    requestId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  )
  assert.deepEqual(contextRequest, {
    projectId: 'project-1',
    role: 'coder',
    selectedFiles: [],
  })
  assert.deepEqual(eventTypes(harness, requestId), [
    'start',
    'delta',
    'complete',
  ])
  assert.equal(harness.calls.length, 1)
  assert.equal(harness.calls[0].requestId, requestId)
  assert.deepEqual(harness.calls[0].messages, [
    { role: 'user', content: 'Help with this project.' },
  ])
  assert.equal(harness.calls[0].context, harness.snapshot)
  assert.equal(harness.manager.activeCount(), 0)
  assert.equal(owner.listenerCount('destroyed'), 0)
  assert.equal(owner.listenerCount('did-start-navigation'), 0)
})

test('rejects invalid renderer fields, roles, and request limits', () => {
  const entries = []
  const harness = createHarness({
    conversationHistory: {
      create(entry) {
        entries.push(entry)
        return entry
      },
      listByProject: () => entries,
    },
  })
  assert.throws(
    () => harness.manager.start(request({ apiKey: 'not-allowed' })),
    /unsupported fields/,
  )
  assert.throws(
    () => harness.manager.start(request({ role: 'administrator' })),
    /agent role/,
  )
  assert.throws(
    () => harness.manager.start(request({ message: '  ' })),
    /user message/,
  )
  assert.throws(
    () =>
      harness.manager.start(
        request({ message: 'OPENAI_API_KEY=sk-proj-12345678901234567890' }),
      ),
    /credential-like content/,
  )
  assert.equal(entries.length, 0)
  assert.equal(harness.calls.length, 0)
  assert.throws(
    () =>
      harness.manager.start(
        request({ selectedFiles: Array.from({ length: 11 }, () => 'a.ts') }),
      ),
    /selected file list/,
  )
})

test('normalizes missing secret and unsupported provider or model configuration', async () => {
  const missingSecret = createHarness({ hasSecret: false })
  const secretRequestId = missingSecret.manager.start(request())
  await waitFor(() =>
    eventTypes(missingSecret, secretRequestId).includes('error'),
  )
  const secretError = missingSecret.events.at(-1).event
  assert.equal(secretError.error.code, 'unauthenticated')
  assert.doesNotMatch(JSON.stringify(secretError), /test-api-key|private-value/i)

  const unsupportedProvider = createHarness()
  const providerRequestId = unsupportedProvider.manager.start(
    request({ provider: 'gemini' }),
  )
  await waitFor(() =>
    eventTypes(unsupportedProvider, providerRequestId).includes('error'),
  )
  assert.equal(
    unsupportedProvider.events.at(-1).event.error.code,
    'invalid_request',
  )
  assert.equal(unsupportedProvider.calls.length, 0)

  const unsupportedModel = createHarness({ providerConfig: false })
  const modelRequestId = unsupportedModel.manager.start(request())
  await waitFor(() =>
    eventTypes(unsupportedModel, modelRequestId).includes('error'),
  )
  assert.equal(
    unsupportedModel.events.at(-1).event.error.code,
    'invalid_request',
  )
  assert.equal(unsupportedModel.calls.length, 0)

  const customEndpoint = createHarness({
    baseUrl: 'https://attacker.invalid/v1',
  })
  const endpointRequestId = customEndpoint.manager.start(request())
  await waitFor(() =>
    eventTypes(customEndpoint, endpointRequestId).includes('error'),
  )
  assert.equal(customEndpoint.calls.length, 0)
})

test('rejects missing projects and verifies context snapshots before use', async () => {
  const missingProject = createHarness({ projectMissing: true })
  const missingId = missingProject.manager.start(request())
  await waitFor(() => eventTypes(missingProject, missingId).includes('error'))
  assert.equal(missingProject.calls.length, 0)

  const tampered = contextFixture()
  tampered.context.projectName = 'Changed after hashing'
  const tamperedHarness = createHarness({ snapshot: tampered })
  const tamperedId = tamperedHarness.manager.start(request())
  await waitFor(() =>
    eventTypes(tamperedHarness, tamperedId).includes('error'),
  )
  assert.equal(tamperedHarness.calls.length, 0)
})

test('associates events with the manager ID and strips provider-specific fields', async () => {
  const harness = createHarness({
    stream: async function* () {
      yield { type: 'start', requestId: 'provider-controlled-id', raw: 'secret' }
      yield {
        type: 'delta',
        requestId: 'provider-controlled-id',
        text: 'safe output',
        providerPayload: { token: 'never forward' },
      }
      yield {
        type: 'usage',
        requestId: 'provider-controlled-id',
        usage: { inputTokens: 4, outputTokens: 2, raw: 'ignored' },
      }
      yield {
        type: 'complete',
        requestId: 'provider-controlled-id',
        finishReason: 'stop',
        raw: 'ignored',
      }
      yield {
        type: 'error',
        requestId: 'provider-controlled-id',
        error: { code: 'network', message: 'secret=not-for-renderer' },
      }
    },
  })
  const requestId = harness.manager.start(request())
  await waitFor(() => eventTypes(harness, requestId).includes('complete'))
  const delivered = harness.events.map(({ event }) => event)
  assert.deepEqual(eventTypes(harness, requestId), [
    'start',
    'delta',
    'usage',
    'complete',
  ])
  assert.ok(delivered.every((event) => event.requestId === requestId))
  assert.deepEqual(delivered[2].usage, { inputTokens: 4, outputTokens: 2 })
  assert.doesNotMatch(JSON.stringify(delivered), /providerPayload|never forward|secret=/)
})

test('enforces manager output limits even when the provider emits oversized deltas', async () => {
  const harness = createHarness({
    maxOutputBytes: 3,
    stream: async function* () {
      yield { type: 'delta', text: 'four' }
      yield { type: 'complete', finishReason: 'stop' }
    },
  })
  const requestId = harness.manager.start(request())
  await waitFor(() => eventTypes(harness, requestId).includes('error'))
  const events = harness.events.map(({ event }) => event)
  assert.equal(events.at(-1).error.code, 'invalid_response')
  assert.equal(events.filter((event) => event.type === 'delta').length, 0)
  assert.equal(harness.manager.activeCount(), 0)
})

test('cancels by request ID once and prevents late stream events', async () => {
  let releaseStream
  const streamGate = new Promise((resolve) => {
    releaseStream = resolve
  })
  const harness = createHarness({
    stream: async function* () {
      await streamGate
      yield { type: 'delta', text: 'late output' }
      yield { type: 'complete', finishReason: 'stop' }
    },
  })
  const owner = new EventEmitter()
  const requestId = harness.manager.start(request(), owner)
  await waitFor(() => harness.calls.length === 1)
  assert.equal(harness.manager.cancel(requestId, owner), true)
  assert.equal(harness.manager.cancel(requestId, owner), false)
  releaseStream()
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(eventTypes(harness, requestId), ['start', 'cancelled'])
  assert.equal(harness.manager.activeCount(), 0)
})

test('handles cancellation before provider setup begins', () => {
  const harness = createHarness()
  const requestId = harness.manager.start(request())
  assert.equal(harness.manager.cancel(requestId), true)
  assert.equal(harness.calls.length, 0)
  assert.deepEqual(eventTypes(harness, requestId), ['start', 'cancelled'])
  assert.equal(harness.manager.activeCount(), 0)
})

test('prevents cancellation by another renderer and cancels on project switch or shutdown', async () => {
  const harness = createHarness({
    stream: async function* (_providerRequest, signal) {
      await new Promise((resolve) => {
        signal.addEventListener('abort', resolve, { once: true })
      })
      yield { type: 'cancelled' }
    },
  })
  const firstOwner = new EventEmitter()
  const otherOwner = new EventEmitter()
  const firstId = harness.manager.start(request(), firstOwner)
  await waitFor(() => harness.calls.length === 1)
  assert.equal(harness.manager.cancel(firstId, otherOwner), false)
  assert.equal(harness.manager.cancelProject('project-1', otherOwner), 0)
  assert.equal(harness.manager.cancelProject('project-1', firstOwner), 1)

  const shutdownHarness = createHarness({
    stream: async function* (_providerRequest, signal) {
      await new Promise((resolve) => {
        signal.addEventListener('abort', resolve, { once: true })
      })
      yield { type: 'cancelled' }
    },
  })
  shutdownHarness.manager.start(request(), firstOwner)
  await waitFor(() => shutdownHarness.calls.length === 1)
  assert.equal(shutdownHarness.manager.cancelAll(), 1)
  assert.equal(shutdownHarness.manager.activeCount(), 0)
  await waitFor(() =>
    shutdownHarness.events.some(({ event }) => event.type === 'cancelled'),
  )
})

test('enforces concurrency and request timeout', async () => {
  const concurrent = createHarness({
    maxConcurrentRequests: 1,
    stream: async function* (_providerRequest, signal) {
      await new Promise((resolve) => {
        signal.addEventListener('abort', resolve, { once: true })
      })
      yield { type: 'cancelled' }
    },
  })
  const firstId = concurrent.manager.start(request())
  assert.throws(
    () => concurrent.manager.start(request()),
    /concurrency limit/,
  )
  assert.equal(concurrent.manager.cancel(firstId), true)

  const timed = createHarness({
    requestTimeoutMs: 20,
    stream: async function* (_providerRequest, signal) {
      await new Promise((resolve) => {
        signal.addEventListener('abort', resolve, { once: true })
      })
      yield { type: 'cancelled' }
    },
  })
  const timeoutId = timed.manager.start(request())
  await waitFor(() => eventTypes(timed, timeoutId).includes('error'))
  assert.equal(timed.events.at(-1).event.error.code, 'timeout')
  assert.equal(timed.manager.activeCount(), 0)
})

test('cleans up renderer listeners on navigation and destruction', async () => {
  const harness = createHarness({
    stream: async function* (_providerRequest, signal) {
      await new Promise((resolve) => {
        signal.addEventListener('abort', resolve, { once: true })
      })
      yield { type: 'cancelled' }
    },
  })
  const owner = new EventEmitter()
  owner.isDestroyed = () => false
  const requestId = harness.manager.start(request(), owner)
  await waitFor(() => harness.calls.length === 1)
  owner.emit('did-start-navigation', {}, 'https://untrusted.invalid', false, true)
  assert.equal(harness.manager.activeCount(), 0)
  assert.deepEqual(eventTypes(harness, requestId), ['start', 'cancelled'])
  assert.equal(owner.listenerCount('destroyed'), 0)
  assert.equal(owner.listenerCount('did-start-navigation'), 0)

  const destroyedOwner = new EventEmitter()
  const destroyedId = harness.manager.start(request(), destroyedOwner)
  destroyedOwner.emit('destroyed')
  assert.equal(harness.manager.activeCount(), 0)
  assert.deepEqual(eventTypes(harness, destroyedId), ['start', 'cancelled'])
  assert.equal(destroyedOwner.listenerCount('destroyed'), 0)
  assert.equal(destroyedOwner.listenerCount('did-start-navigation'), 0)
})

test('validates IPC sender before request operations and rejects unauthorized cancellation', () => {
  const harness = createHarness()
  const authorized = new EventEmitter()
  const unauthorized = new EventEmitter()
  const handlers = createAIIpcHandlers({
    authorize(event) {
      if (!event.authorized) throw new Error('untrusted renderer')
    },
    manager: harness.manager,
  })
  assert.throws(
    () => handlers.start({ authorized: false, sender: unauthorized }, request()),
    /untrusted renderer/,
  )
  const started = handlers.start(
    { authorized: true, sender: authorized },
    request(),
  )
  assert.throws(
    () =>
      handlers.cancel(
        { authorized: false, sender: unauthorized },
        { requestId: started.requestId },
      ),
    /untrusted renderer/,
  )
  assert.deepEqual(
    handlers.cancel(
      { authorized: true, sender: unauthorized },
      { requestId: started.requestId },
    ),
    { cancelled: false },
  )
})

test('converts provider exceptions to redacted normalized errors', async () => {
  const harness = createHarness({
    stream: async function* () {
      yield await Promise.reject(
        new Error('secret-token=private-value'),
      )
    },
  })
  const requestId = harness.manager.start(request())
  await waitFor(() => eventTypes(harness, requestId).includes('error'))
  const errorEvent = harness.events.at(-1).event
  assert.equal(errorEvent.error.code, 'provider_unavailable')
  assert.doesNotMatch(JSON.stringify(errorEvent), /private-value|secret-token/)
})

test('registers Anthropic and Gemini adapters and selects the stored provider model', async () => {
  const context = contextFixture()
  const configurations = []
  const fetchRequests = []
  const secretStore = {
    hasSecret: (provider) =>
      provider === 'anthropic' || provider === 'gemini',
    getSecret: (provider) => `test-${provider}-credential`,
  }
  const responseFromText = (text) => {
    const bytes = Buffer.from(text, 'utf8')
    let delivered = false
    const reader = {
      async read() {
        if (delivered) return { done: true }
        delivered = true
        return { done: false, value: bytes }
      },
      async cancel() {},
      releaseLock() {},
    }
    return {
      ok: true,
      status: 200,
      body: { getReader: () => reader },
    }
  }
  const anthropicModel = 'claude-sonnet-4-5'
  const geminiModel = 'gemini-2.5-flash'
  const anthropic = createAnthropicAdapter({
    secretStore,
    fetchImpl: async (url, init) => {
      fetchRequests.push({ provider: 'anthropic', url, init })
      return responseFromText(
        [
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{}}}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Claude response"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ].join(''),
      )
    },
  })
  const gemini = createGeminiAdapter({
    secretStore,
    fetchImpl: async (url, init) => {
      fetchRequests.push({ provider: 'gemini', url, init })
      return responseFromText(
        'data: ' +
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'Gemini response' }],
                },
                finishReason: 'STOP',
              },
            ],
          }) +
          '\n\n',
      )
    },
  })
  const adapters = [anthropic, gemini]
  const store = {
    projects: {
      getById: async (projectId) => ({
        id: projectId,
        rootPath: 'C:\\projects\\test',
      }),
    },
    providers: {
      list: async () => configurations,
    },
    conversationHistory: {
      create: (entry) => entry,
      listByProject: () => [],
    },
  }
  const managerEvents = []
  const manager = createAIManager({
    store,
    conversationHistory: store.conversationHistory,
    secretStore,
    contextService: { assemble: async () => context },
    verifyProjectContextSnapshot,
    adapters,
    onEvent: (event) => managerEvents.push(event),
  })

  for (const [provider, model] of [
    ['anthropic', anthropicModel],
    ['gemini', geminiModel],
  ]) {
    configurations.push({
      id: `${provider}-config`,
      provider,
      model,
    })
    const requestId = manager.start({
      projectId: 'project-1',
      provider,
      model,
      role: 'coder',
      message: 'Answer using this context.',
    })
    await waitFor(() =>
      managerEvents.some(
        (event) =>
          event.requestId === requestId && event.type === 'complete',
      ),
    )
    const events = managerEvents.filter(
      (event) => event.requestId === requestId,
    )
    assert.ok(events.some((event) => event.type === 'delta'))
    assert.equal(events.at(-1).type, 'complete')
  }

  assert.deepEqual(
    fetchRequests.map((entry) => entry.provider),
    ['anthropic', 'gemini'],
  )
  assert.equal(manager.activeCount(), 0)
  manager.dispose()
})

test('persists chat turns in shared project history and returns bounded safe history', async () => {
  const entries = []
  const conversationHistory = {
    create(entry) {
      entries.push(entry)
      return entry
    },
    listByProject(projectId) {
      return entries.filter((entry) => entry.projectId === projectId)
    },
  }
  const harness = createHarness({ conversationHistory })
  const requestId = harness.manager.start(request())
  await waitFor(() => eventTypes(harness, requestId).includes('complete'))

  assert.deepEqual(
    entries.map((entry) => [entry.role, entry.content]),
    [
      ['user', 'Help with this project.'],
      ['assistant', 'response'],
    ],
  )
  assert.ok(entries.every((entry) => entry.source === 'workspace-chat'))
  entries.push({
    role: 'user',
    content: 'password = "legacy-secret-value"',
    createdAt: new Date().toISOString(),
  })
  const handlers = createAIIpcHandlers({
    authorize: () => {},
    manager: harness.manager,
  })
  assert.deepEqual(
    await handlers.history({}, { projectId: 'project-1' }),
    {
      messages: [
        {
          role: 'user',
          content: 'Help with this project.',
          provider: 'openai',
          model: 'gpt-4o-mini',
          createdAt: entries[0].createdAt,
        },
        {
          role: 'assistant',
          content: 'response',
          provider: 'openai',
          model: 'gpt-4o-mini',
          createdAt: entries[1].createdAt,
        },
      ],
    },
  )
  assert.throws(
    () =>
      handlers.history({}, {
        projectId: 'project-1',
        arbitraryPath: 'C:\\secret',
      }),
    /invalid/,
  )
  assert.doesNotMatch(
    JSON.stringify(await handlers.history({}, { projectId: 'project-1' })),
    /legacy-secret-value/,
  )
})

test('does not persist incomplete assistant responses after errors or cancellation', async () => {
  for (const terminalEvent of [
    { type: 'error', error: { code: 'invalid_response' } },
    { type: 'cancelled' },
  ]) {
    const entries = []
    const harness = createHarness({
      conversationHistory: {
        create(entry) {
          entries.push(entry)
          return entry
        },
        listByProject: () => entries,
      },
      stream: async function* () {
        yield { type: 'delta', text: 'partial response' }
        yield terminalEvent
      },
    })
    const requestId = harness.manager.start(request())
    await waitFor(() =>
      eventTypes(harness, requestId).includes(terminalEvent.type),
    )

    assert.deepEqual(
      entries.map((entry) => [entry.role, entry.content]),
      [['user', 'Help with this project.']],
    )
  }
})

test('registers the local OpenAI-compatible adapter without requiring a secret', async () => {
  const context = contextFixture()
  const model = 'qwen2.5-coder:7b'
  const configuration = {
    id: 'local-config',
    provider: 'local',
    model,
    baseUrl: 'http://127.0.0.1:11434/v1',
  }
  let secretChecks = 0
  const secretStore = {
    hasSecret() {
      secretChecks += 1
      return false
    },
  }
  const events = []
  let fetchUrl
  const adapter = createLocalOpenAIAdapter({
    getConfigurations: async () => [configuration],
    fetchImpl: async (url, init) => {
      fetchUrl = url
      assert.equal(init.headers.Authorization, undefined)
      const bytes = Buffer.from(
        [
          'data: {"choices":[{"delta":{"content":"Local response"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n',
        ].join(''),
      )
      let sent = false
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            async read() {
              if (sent) return { done: true }
              sent = true
              return { done: false, value: bytes }
            },
            async cancel() {},
            releaseLock() {},
          }),
        },
      }
    },
  })
  const manager = createAIManager({
    store: {
      projects: {
        getById: async (projectId) => ({
          id: projectId,
          rootPath: 'C:\\projects\\test',
        }),
      },
      providers: {
        list: async () => [configuration],
      },
      conversationHistory: {
        create: (entry) => entry,
        listByProject: () => [],
      },
    },
    conversationHistory: {
      create: (entry) => entry,
      listByProject: () => [],
    },
    secretStore,
    contextService: { assemble: async () => context },
    verifyProjectContextSnapshot,
    adapters: [adapter],
    onEvent: (event) => events.push(event),
  })

  const requestId = manager.start({
    projectId: 'project-1',
    provider: 'local',
    model,
    role: 'coder',
    message: 'Use the local model.',
  })
  await waitFor(() =>
    events.some(
      (event) => event.requestId === requestId && event.type === 'complete',
    ),
  )

  assert.equal(fetchUrl, 'http://127.0.0.1:11434/v1/chat/completions')
  assert.equal(secretChecks, 0)
  assert.deepEqual(
    events.filter((event) => event.requestId === requestId).map((event) => event.type),
    ['start', 'delta', 'complete'],
  )
  assert.equal(manager.activeCount(), 0)
  manager.dispose()
})
