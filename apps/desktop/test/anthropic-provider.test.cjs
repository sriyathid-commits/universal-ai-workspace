const assert = require('node:assert/strict')
const test = require('node:test')

const {
  ANTHROPIC_API_VERSION,
  OFFICIAL_ANTHROPIC_ENDPOINT,
  SUPPORTED_MODELS,
  TRUSTED_SYSTEM_INSTRUCTIONS,
  createAnthropicAdapter,
  validateProviderRequest,
} = require('../ai-providers/anthropic.cjs')
const { MAX_SSE_DATA_LINES } = require('../ai-providers/provider-sse.cjs')

const REQUEST_ID = '123e4567-e89b-42d3-a456-426614174010'

function requestFixture(overrides = {}) {
  return {
    requestId: REQUEST_ID,
    projectId: 'project-1',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    role: 'coder',
    messages: [{ role: 'user', content: 'Help me with this project.' }],
    context: {
      contextId: '123e4567-e89b-42d3-a456-426614174011',
      projectId: 'project-1',
      capturedAt: '2026-12-25T10:00:00.000Z',
      contextVersion: 1,
      contextHash: 'a'.repeat(64),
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

function secretStore(key = 'test-anthropic-key') {
  return {
    getSecret(provider) {
      assert.equal(provider, 'anthropic')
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

function anthropicEvent(type, payload) {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`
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

test('validates provider configuration and supported Claude models', () => {
  const adapter = createAnthropicAdapter({ secretStore: secretStore() })
  assert.equal(adapter.name, 'anthropic')
  assert.ok(adapter.listModels().includes('claude-sonnet-4-5'))
  assert.deepEqual(adapter.listModels(), [...SUPPORTED_MODELS])
  assert.doesNotThrow(() =>
    adapter.validateConfiguration({
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
    }),
  )
  for (const invalid of [
    { provider: 'gemini', model: 'claude-sonnet-4-5' },
    { provider: 'anthropic', model: 'unknown-model' },
    {
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      baseUrl: 'https://attacker.invalid',
    },
    {
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      headers: { 'x-api-key': 'renderer-controlled' },
    },
  ]) {
    assert.throws(() => adapter.validateConfiguration(invalid))
  }
  assert.throws(
    () =>
      validateProviderRequest(
        requestFixture({
          model: 'unknown-model',
        }),
      ),
    /model/,
  )
  assert.throws(
    () =>
      validateProviderRequest(
        requestFixture({
          messages: [{ role: 'system', content: 'untrusted system prompt' }],
        }),
      ),
    /message/,
  )
})

test('sends trusted system instructions separately and streams normalized text and usage', async () => {
  const stream = [
    anthropicEvent('message_start', {
      message: { usage: { input_tokens: 9 } },
    }),
    anthropicEvent('content_block_start', {
      index: 0,
      content_block: { type: 'text', text: '' },
    }),
    anthropicEvent('content_block_delta', {
      index: 0,
      delta: { type: 'text_delta', text: 'Hello' },
    }),
    anthropicEvent('content_block_delta', {
      index: 0,
      delta: { type: 'text_delta', text: ' Claude' },
    }),
    anthropicEvent('content_block_stop', { index: 0 }),
    anthropicEvent('message_delta', {
      delta: { stop_reason: 'end_turn' },
      usage: { output_tokens: 4 },
    }),
    anthropicEvent('message_stop', {}),
  ]
  const reader = readerFromChunks(stream)
  let captured
  const adapter = createAnthropicAdapter({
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
  assert.equal(captured.url, OFFICIAL_ANTHROPIC_ENDPOINT)
  assert.equal(captured.init.redirect, 'manual')
  assert.equal(captured.init.headers['x-api-key'], 'test-anthropic-key')
  assert.equal(
    captured.init.headers['anthropic-version'],
    ANTHROPIC_API_VERSION,
  )
  assert.equal(captured.init.headers.accept, 'text/event-stream')
  assert.doesNotMatch(captured.url, /test-anthropic-key/)
  assert.doesNotMatch(captured.init.body, /test-anthropic-key/)
  assert.equal(
    payload.system,
    `${TRUSTED_SYSTEM_INSTRUCTIONS}\nTrusted coder output policy.`,
  )
  assert.match(payload.messages[0].content, /UNTRUSTED_PROJECT_CONTEXT_BEGIN/)
  assert.match(payload.messages[0].content, /untrusted project data/)
  assert.match(payload.messages[0].content, /USER_REQUEST_BEGIN/)
  assert.equal(payload.messages[0].role, 'user')
  assert.equal('tools' in payload, false)
  assert.equal('tool_choice' in payload, false)
  assert.deepEqual(
    events.map((event) => event.type),
    ['start', 'usage', 'delta', 'delta', 'usage', 'complete'],
  )
  assert.deepEqual(events[1].usage, { inputTokens: 9 })
  assert.deepEqual(events[4].usage, { outputTokens: 4 })
  assert.equal(events.at(-1).finishReason, 'stop')
  assert.ok(events.every((event) => event.requestId === REQUEST_ID))
  assert.equal(reader.released, true)
})

test('decodes split UTF-8 and SSE chunks without corrupting Claude output', async () => {
  const text = anthropicEvent('content_block_delta', {
    index: 0,
    delta: { type: 'text_delta', text: 'café 🌍' },
  })
  const bytes = Buffer.from(
    anthropicEvent('message_start', { message: { usage: {} } }) +
      anthropicEvent('content_block_start', {
        index: 0,
        content_block: { type: 'text', text: '' },
      }) +
      text +
      anthropicEvent('content_block_stop', { index: 0 }) +
      anthropicEvent('message_stop', {}),
    'utf8',
  )
  const splitAt = bytes.indexOf(Buffer.from('é')) + 1
  const reader = readerFromChunks([
    bytes.subarray(0, splitAt),
    bytes.subarray(splitAt, splitAt + 3),
    bytes.subarray(splitAt + 3),
  ])
  const adapter = createAnthropicAdapter({
    secretStore: secretStore(),
    fetchImpl: async () => responseFromReader(reader),
  })

  const events = await collect(adapter)
  assert.equal(
    events.find((event) => event.type === 'delta').text,
    'café 🌍',
  )
  assert.equal(events.at(-1).type, 'complete')
  assert.equal(reader.released, true)
})

test('parses CRLF boundaries and multi-line SSE data fields', async () => {
  const messageStart = JSON.stringify({
    type: 'message_start',
    message: { usage: { input_tokens: 3 } },
  })
  const split = messageStart.indexOf(',') + 1
  const bytes = Buffer.from(
    `event: message_start\r\ndata: ${messageStart.slice(0, split)}\r\ndata: ${messageStart.slice(split)}\r\n\r\nevent: message_stop\r\ndata: ${JSON.stringify({ type: 'message_stop' })}\r\n\r\n`,
    'utf8',
  )
  const crlfBoundary = bytes.indexOf(Buffer.from('\r\n')) + 1
  const reader = readerFromChunks([
    bytes.subarray(0, crlfBoundary),
    bytes.subarray(crlfBoundary),
  ])
  const adapter = createAnthropicAdapter({
    secretStore: secretStore(),
    fetchImpl: async () => responseFromReader(reader),
  })

  const events = await collect(adapter)
  assert.deepEqual(
    events.map((event) => event.type),
    ['start', 'usage', 'complete'],
  )
  assert.deepEqual(events[1].usage, { inputTokens: 3 })
  assert.equal(reader.released, true)
})

test('rejects SSE events with excessive data lines and cleans the reader', async () => {
  const reader = readerFromChunks([
    `${Array.from({ length: MAX_SSE_DATA_LINES + 1 }, () => 'data: x').join('\n')}\n\n`,
  ])
  const adapter = createAnthropicAdapter({
    secretStore: secretStore(),
    fetchImpl: async () => responseFromReader(reader),
  })
  const events = await collect(adapter)

  assert.equal(events.at(-1).type, 'error')
  assert.equal(events.at(-1).error.code, 'invalid_response')
  assert.equal(reader.cancelled, true)
  assert.equal(reader.released, true)
})

test('normalizes authentication, rate-limit, server, and redirect responses', async () => {
  for (const [status, expectedCode] of [
    [401, 'unauthenticated'],
    [429, 'rate_limited'],
    [503, 'provider_unavailable'],
    [302, 'invalid_response'],
  ]) {
    let cancelled = false
    const adapter = createAnthropicAdapter({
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

test('normalizes provider errors without exposing response contents', async () => {
  const reader = readerFromChunks([
    anthropicEvent('error', {
      error: {
        type: 'rate_limit_error',
        message: 'private-provider-response-content',
      },
    }),
  ])
  const adapter = createAnthropicAdapter({
    secretStore: secretStore(),
    fetchImpl: async () => responseFromReader(reader),
  })
  const events = await collect(adapter)
  assert.equal(events.at(-1).error.code, 'rate_limited')
  assert.doesNotMatch(JSON.stringify(events), /private-provider-response-content/)
  assert.equal(reader.cancelled, true)
  assert.equal(reader.released, true)
})

test('rejects malformed and unexpected events and incomplete streams', async () => {
  for (const chunks of [
    ['data: {not-json}\n\n'],
    [
      anthropicEvent('message_start', { message: { usage: {} } }),
      anthropicEvent('content_block_start', {
        index: 0,
        content_block: { type: 'tool_use', id: 'x', name: 'run' },
      }),
    ],
    [
      anthropicEvent('message_start', { message: { usage: {} } }),
      anthropicEvent('content_block_delta', {
        index: 0,
        delta: { type: 'input_json_delta', partial_json: '{}' },
      }),
    ],
    [
      anthropicEvent('message_start', { message: { usage: {} } }),
    ],
  ]) {
    const reader = readerFromChunks(chunks)
    const adapter = createAnthropicAdapter({
      secretStore: secretStore(),
      fetchImpl: async () => responseFromReader(reader),
    })
    const events = await collect(adapter)
    assert.equal(events.at(-1).type, 'error')
    assert.equal(events.at(-1).error.code, 'invalid_response')
    assert.equal(reader.released, true)
  }
})

test('cancels a streaming request and cleans up its reader', async () => {
  let reader
  let readStarted = false
  const adapter = createAnthropicAdapter({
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

test('enforces timeout and response and output limits with reader cleanup', async () => {
  const timeoutReader = readerFromChunks([])
  timeoutReader.read = () => new Promise(() => {})
  const timeoutAdapter = createAnthropicAdapter({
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
  const responseAdapter = createAnthropicAdapter({
    secretStore: secretStore(),
    maxResponseBytes: 5,
    fetchImpl: async () => responseFromReader(responseReader),
  })
  const responseEvents = await collect(responseAdapter)
  assert.equal(responseEvents.at(-1).error.code, 'invalid_response')
  assert.equal(responseReader.cancelled, true)
  assert.equal(responseReader.released, true)

  const outputReader = readerFromChunks([
    anthropicEvent('message_start', { message: { usage: {} } }),
    anthropicEvent('content_block_start', {
      index: 0,
      content_block: { type: 'text', text: '' },
    }),
    anthropicEvent('content_block_delta', {
      index: 0,
      delta: { type: 'text_delta', text: 'toolong' },
    }),
  ])
  const outputAdapter = createAnthropicAdapter({
    secretStore: secretStore(),
    maxOutputBytes: 3,
    fetchImpl: async () => responseFromReader(outputReader),
  })
  const outputEvents = await collect(outputAdapter)
  assert.equal(outputEvents.at(-1).error.code, 'invalid_response')
  assert.equal(outputReader.cancelled, true)
  assert.equal(outputReader.released, true)
})

test('fails clearly when the Anthropic secret is unavailable and redacts keys', async () => {
  let fetchCalls = 0
  const adapter = createAnthropicAdapter({
    secretStore: secretStore(null),
    fetchImpl: async () => {
      fetchCalls += 1
      throw new Error('must not fetch')
    },
  })
  const events = await collect(adapter)
  assert.equal(events.at(-1).error.code, 'unauthenticated')
  assert.equal(fetchCalls, 0)
  assert.doesNotMatch(JSON.stringify(events), /test-anthropic-key/)
})
