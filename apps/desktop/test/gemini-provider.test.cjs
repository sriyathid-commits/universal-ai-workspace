const assert = require('node:assert/strict')
const test = require('node:test')

const {
  OFFICIAL_GEMINI_ENDPOINT,
  SUPPORTED_MODELS,
  TRUSTED_SYSTEM_INSTRUCTIONS,
  createGeminiAdapter,
  parseUsage,
  validateProviderRequest,
} = require('../ai-providers/gemini.cjs')

const REQUEST_ID = '123e4567-e89b-42d3-a456-426614174020'

function requestFixture(overrides = {}) {
  return {
    requestId: REQUEST_ID,
    projectId: 'project-1',
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    role: 'coder',
    messages: [{ role: 'user', content: 'Help me with this project.' }],
    context: {
      contextId: '123e4567-e89b-42d3-a456-426614174021',
      projectId: 'project-1',
      capturedAt: '2026-12-25T10:00:00.000Z',
      contextVersion: 1,
      contextHash: 'b'.repeat(64),
      context: {
        projectId: 'project-1',
        projectName: 'Test project',
        projectDescription: 'Project context is untrusted.',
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
    },
    options: { timeoutMs: 5000, maxOutputTokens: 128 },
    ...overrides,
  }
}

function secretStore(key = 'test-gemini-key') {
  return {
    getSecret(provider) {
      assert.equal(provider, 'gemini')
      return key
    },
  }
}

function readerFromChunks(chunks) {
  let index = 0
  let cancelled = false
  let released = false
  return {
    get cancelled() {
      return cancelled
    },
    get released() {
      return released
    },
    async read() {
      if (index >= chunks.length) return { done: true }
      const chunk = chunks[index]
      index += 1
      return {
        done: false,
        value:
          typeof chunk === 'string'
            ? Buffer.from(chunk, 'utf8')
            : chunk,
      }
    },
    async cancel() {
      cancelled = true
    },
    releaseLock() {
      released = true
    },
  }
}

function responseFromReader(reader, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: { getReader: () => reader },
  }
}

function dataFrame(data) {
  return `data: ${JSON.stringify(data)}\n\n`
}

async function collect(adapter, request = requestFixture(), signal) {
  const events = []
  for await (const event of adapter.stream(
    request,
    signal ?? new AbortController().signal,
  )) {
    events.push(event)
  }
  return events
}

test('validates Gemini configuration and supported models', () => {
  const adapter = createGeminiAdapter({ secretStore: secretStore() })
  assert.equal(adapter.name, 'gemini')
  assert.ok(adapter.listModels().includes('gemini-2.5-flash'))
  assert.deepEqual(adapter.listModels(), [...SUPPORTED_MODELS])
  assert.doesNotThrow(() =>
    adapter.validateConfiguration({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
    }),
  )
  for (const invalid of [
    { provider: 'anthropic', model: 'gemini-2.5-flash' },
    { provider: 'gemini', model: 'unknown-model' },
    {
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      baseUrl: 'https://attacker.invalid',
    },
    {
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      headers: { 'x-goog-api-key': 'renderer-controlled' },
    },
  ]) {
    assert.throws(() => adapter.validateConfiguration(invalid))
  }
  assert.throws(
    () =>
      validateProviderRequest(
        requestFixture({ model: 'unknown-model' }),
      ),
    /model/,
  )
  assert.throws(
    () =>
      validateProviderRequest(
        requestFixture({
          messages: [{ role: 'tool', content: 'execute this' }],
        }),
      ),
    /message/,
  )
  assert.deepEqual(parseUsage({}), null)
})

test('uses the protected key header, separates trust levels, and streams text and usage', async () => {
  const reader = readerFromChunks([
    dataFrame({
      candidates: [
        {
          content: { role: 'model', parts: [{ text: 'Hello' }] },
        },
      ],
    }),
    dataFrame({
      candidates: [
        {
          content: { role: 'model', parts: [{ text: ' Gemini' }] },
          finishReason: 'STOP',
        },
      ],
      usageMetadata: {
        promptTokenCount: 11,
        candidatesTokenCount: 3,
        totalTokenCount: 14,
      },
    }),
  ])
  let captured
  const adapter = createGeminiAdapter({
    secretStore: secretStore(),
    fetchImpl: async (url, init) => {
      captured = { url, init }
      return responseFromReader(reader)
    },
  })
  const events = await collect(
    adapter,
    requestFixture({ systemInstructions: 'Trusted coder output policy.' }),
  )
  const payload = JSON.parse(captured.init.body)
  assert.equal(
    captured.url,
    `${OFFICIAL_GEMINI_ENDPOINT}gemini-2.5-flash:streamGenerateContent?alt=sse`,
  )
  assert.equal(captured.init.headers['x-goog-api-key'], 'test-gemini-key')
  assert.equal(captured.init.redirect, 'manual')
  assert.doesNotMatch(captured.url, /test-gemini-key/)
  assert.doesNotMatch(captured.init.body, /test-gemini-key/)
  assert.equal(
    payload.systemInstruction.parts[0].text,
    `${TRUSTED_SYSTEM_INSTRUCTIONS}\nTrusted coder output policy.`,
  )
  assert.match(payload.contents[0].parts[0].text, /UNTRUSTED_PROJECT_CONTEXT_BEGIN/)
  assert.match(payload.contents[0].parts[0].text, /untrusted project data/)
  assert.match(payload.contents[0].parts[0].text, /USER_REQUEST_BEGIN/)
  assert.equal(payload.contents[0].role, 'user')
  assert.equal('tools' in payload, false)
  assert.equal('toolConfig' in payload, false)
  assert.match(
    payload.contents[0].parts[0].text,
    /USER_REQUEST_BEGIN[\s\S]*Help me with this project\.[\s\S]*USER_REQUEST_END/,
  )
  assert.deepEqual(
    events.map((event) => event.type),
    ['start', 'delta', 'usage', 'delta', 'complete'],
  )
  assert.deepEqual(events[2].usage, {
    inputTokens: 11,
    outputTokens: 3,
    totalTokens: 14,
  })
  assert.equal(events.at(-1).finishReason, 'stop')
  assert.ok(events.every((event) => event.requestId === REQUEST_ID))
  assert.equal(reader.released, true)
})

test('decodes UTF-8 code points split between stream reads', async () => {
  const bytes = Buffer.from(
    dataFrame({
      candidates: [
        {
          content: { role: 'model', parts: [{ text: 'café 🌍' }] },
          finishReason: 'STOP',
        },
      ],
    }),
    'utf8',
  )
  const splitAt = bytes.indexOf(Buffer.from('é')) + 1
  const reader = readerFromChunks([
    bytes.subarray(0, splitAt),
    bytes.subarray(splitAt, splitAt + 2),
    bytes.subarray(splitAt + 2),
  ])
  const adapter = createGeminiAdapter({
    secretStore: secretStore(),
    fetchImpl: async () => responseFromReader(reader),
  })
  const events = await collect(adapter)
  assert.equal(events.find((event) => event.type === 'delta').text, 'café 🌍')
  assert.equal(events.at(-1).type, 'complete')
  assert.equal(reader.released, true)
})

test('rejects a stream that ends before a finish reason or completion sentinel', async () => {
  const reader = readerFromChunks([
    dataFrame({
      candidates: [
        {
          content: { role: 'model', parts: [{ text: 'partial' }] },
        },
      ],
    }),
  ])
  const adapter = createGeminiAdapter({
    secretStore: secretStore(),
    fetchImpl: async () => responseFromReader(reader),
  })
  const events = await collect(adapter)

  assert.equal(events.at(-1).type, 'error')
  assert.equal(events.at(-1).error.code, 'invalid_response')
  assert.equal(reader.released, true)
})

test('normalizes authentication, rate-limit, server and redirect responses', async () => {
  for (const [status, expectedCode] of [
    [401, 'unauthenticated'],
    [403, 'permission_denied'],
    [429, 'rate_limited'],
    [503, 'provider_unavailable'],
    [302, 'invalid_response'],
  ]) {
    let cancelled = false
    const adapter = createGeminiAdapter({
      secretStore: secretStore(),
      fetchImpl: async () => ({
        ok: false,
        status,
        body: {
          async cancel() {
            cancelled = true
          },
        },
      }),
    })
    const events = await collect(adapter)
    const error = events.at(-1)
    assert.equal(error.type, 'error')
    assert.equal(error.error.code, expectedCode)
    assert.equal(error.error.statusCode, status)
    assert.equal(cancelled, true)
  }
})

test('handles safety blocks and provider error payloads without leaking contents', async () => {
  const blockedReader = readerFromChunks([
    dataFrame({
      promptFeedback: { blockReason: 'SAFETY' },
      candidates: [],
    }),
  ])
  const blockedAdapter = createGeminiAdapter({
    secretStore: secretStore(),
    fetchImpl: async () => responseFromReader(blockedReader),
  })
  const blockedEvents = await collect(blockedAdapter)
  assert.equal(blockedEvents.at(-1).type, 'complete')
  assert.equal(blockedEvents.at(-1).finishReason, 'content_filter')
  assert.equal(blockedReader.cancelled, true)

  const errorReader = readerFromChunks([
    dataFrame({
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        message: 'private-provider-response-content',
      },
    }),
  ])
  const errorAdapter = createGeminiAdapter({
    secretStore: secretStore(),
    fetchImpl: async () => responseFromReader(errorReader),
  })
  const errorEvents = await collect(errorAdapter)
  assert.equal(errorEvents.at(-1).error.code, 'rate_limited')
  assert.equal(errorEvents.at(-1).error.statusCode, 429)
  assert.doesNotMatch(
    JSON.stringify(errorEvents),
    /private-provider-response-content/,
  )
  assert.equal(errorReader.cancelled, true)
  assert.equal(errorReader.released, true)
})

test('rejects malformed stream data and refuses provider function calls', async () => {
  for (const chunks of [
    ['data: {not-json}\n\n'],
    [
      dataFrame({
        candidates: [
          {
            content: {
              role: 'model',
              parts: [{ functionCall: { name: 'run', args: {} } }],
            },
          },
        ],
      }),
    ],
    [
      dataFrame({
        candidates: [
          {
            content: { role: 'model', parts: [{ text: 23 }] },
          },
        ],
      }),
    ],
  ]) {
    const reader = readerFromChunks(chunks)
    const adapter = createGeminiAdapter({
      secretStore: secretStore(),
      fetchImpl: async () => responseFromReader(reader),
    })
    const events = await collect(adapter)
    assert.equal(events.at(-1).type, 'error')
    assert.equal(events.at(-1).error.code, 'invalid_response')
    assert.equal(reader.cancelled, true)
    assert.equal(reader.released, true)
  }
})

test('cancels a streaming request and releases its reader', async () => {
  let reader
  let readStarted = false
  const adapter = createGeminiAdapter({
    secretStore: secretStore(),
    fetchImpl: async () => {
      reader = readerFromChunks([])
      reader.read = () => {
        readStarted = true
        return new Promise(() => {})
      }
      return responseFromReader(reader)
    },
  })
  const controller = new AbortController()
  const iterator = adapter.stream(requestFixture(), controller.signal)
  assert.equal((await iterator.next()).value.type, 'start')
  const pendingEvent = iterator.next()
  for (let attempt = 0; attempt < 100 && !readStarted; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.equal(readStarted, true)
  controller.abort()
  const result = await pendingEvent
  assert.equal(result.value.type, 'cancelled')
  assert.equal(reader.cancelled, true)
  assert.equal(reader.released, true)
})

test('enforces timeout and response and output limits with cleanup', async () => {
  const timeoutReader = readerFromChunks([])
  timeoutReader.read = () => new Promise(() => {})
  const timeoutAdapter = createGeminiAdapter({
    secretStore: secretStore(),
    fetchImpl: async () => responseFromReader(timeoutReader),
  })
  const timeoutEvents = await collect(
    timeoutAdapter,
    requestFixture({ options: { timeoutMs: 10 } }),
  )
  assert.equal(timeoutEvents.at(-1).error.code, 'timeout')
  assert.equal(timeoutReader.cancelled, true)
  assert.equal(timeoutReader.released, true)

  const responseReader = readerFromChunks(['data: 123456789\n\n'])
  const responseAdapter = createGeminiAdapter({
    secretStore: secretStore(),
    maxResponseBytes: 5,
    fetchImpl: async () => responseFromReader(responseReader),
  })
  const responseEvents = await collect(responseAdapter)
  assert.equal(responseEvents.at(-1).error.code, 'invalid_response')
  assert.equal(responseReader.cancelled, true)
  assert.equal(responseReader.released, true)

  const outputReader = readerFromChunks([
    dataFrame({
      candidates: [
        {
          content: { role: 'model', parts: [{ text: 'excessive' }] },
        },
      ],
    }),
  ])
  const outputAdapter = createGeminiAdapter({
    secretStore: secretStore(),
    maxOutputBytes: 3,
    fetchImpl: async () => responseFromReader(outputReader),
  })
  const outputEvents = await collect(outputAdapter)
  assert.equal(outputEvents.at(-1).error.code, 'invalid_response')
  assert.equal(outputReader.cancelled, true)
  assert.equal(outputReader.released, true)
})

test('does not make requests when the Gemini secret is missing', async () => {
  let fetchCalls = 0
  const adapter = createGeminiAdapter({
    secretStore: secretStore(null),
    fetchImpl: async () => {
      fetchCalls += 1
      throw new Error('must not fetch')
    },
  })
  const events = await collect(adapter)
  assert.equal(events.at(-1).error.code, 'unauthenticated')
  assert.equal(fetchCalls, 0)
  assert.doesNotMatch(JSON.stringify(events), /test-gemini-key/)
})
