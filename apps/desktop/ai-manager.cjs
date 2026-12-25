const { randomUUID } = require('node:crypto')
const { containsCredentialLikeContent } = require('./ai-context.cjs')

const MAX_CONVERSATION_HISTORY_ENTRIES = 200
const MAX_CONVERSATION_HISTORY_BYTES = 1024 * 1024
const MAX_CONCURRENT_AI_REQUESTS = 3
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000
const MAX_REQUEST_TIMEOUT_MS = 10 * 60_000
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const MAX_USER_MESSAGE_BYTES = 1024 * 1024
const PROVIDER_NAMES = new Set([
  'openai',
  'anthropic',
  'claude',
  'gemini',
  'local',
])
const AGENT_ROLES = new Set([
  'planner',
  'coder',
  'tester',
  'debugger',
  'devops',
  'documenter',
  'reviewer',
])
const FINISH_REASONS = new Set([
  'stop',
  'length',
  'cancelled',
  'tool',
  'content_filter',
  'unknown',
])
const ERROR_MESSAGES = Object.freeze({
  unauthenticated: 'The selected provider has no usable credential configured.',
  permission_denied: 'The provider denied this request.',
  rate_limited: 'The provider rate limit was reached.',
  invalid_request: 'The AI request is invalid or unsupported.',
  context_length_exceeded: 'The AI request exceeds the provider context limit.',
  timeout: 'The AI request timed out.',
  cancelled: 'The AI request was cancelled.',
  network: 'The provider could not be reached.',
  provider_unavailable: 'The AI provider is unavailable.',
  invalid_response: 'The AI provider returned an invalid response.',
})
const VALID_ERROR_CODES = new Set(Object.keys(ERROR_MESSAGES))

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateRendererRequest(request) {
  if (
    !isRecord(request) ||
    Object.keys(request).some(
      (key) =>
        !['projectId', 'provider', 'model', 'role', 'message', 'selectedFiles'].includes(
          key,
        ),
    )
  ) {
    throw new Error('The AI request contains unsupported fields.')
  }
  if (
    typeof request.projectId !== 'string' ||
    request.projectId.trim().length === 0 ||
    request.projectId.length > 128
  ) {
    throw new Error('The AI project ID is invalid.')
  }
  if (
    typeof request.provider !== 'string' ||
    !PROVIDER_NAMES.has(request.provider)
  ) {
    throw new Error('The AI provider is invalid.')
  }
  if (
    typeof request.model !== 'string' ||
    request.model.trim().length === 0 ||
    request.model.length > 128
  ) {
    throw new Error('The AI model is invalid.')
  }
  if (typeof request.role !== 'string' || !AGENT_ROLES.has(request.role)) {
    throw new Error('The AI agent role is invalid.')
  }
  if (
    typeof request.message !== 'string' ||
    request.message.trim().length === 0 ||
    Buffer.byteLength(request.message, 'utf8') > MAX_USER_MESSAGE_BYTES
  ) {
    throw new Error('The AI user message is invalid.')
  }
  if (containsCredentialLikeContent(request.message)) {
    throw new Error(
      'Remove credential-like content before sending an AI request.',
    )
  }
  if (
    request.selectedFiles !== undefined &&
    (!Array.isArray(request.selectedFiles) ||
      request.selectedFiles.length > 10 ||
      !request.selectedFiles.every(
        (selectedFile) => typeof selectedFile === 'string',
      ))
  ) {
    throw new Error('The AI selected file list is invalid.')
  }

  return Object.freeze({
    projectId: request.projectId,
    provider: request.provider,
    model: request.model,
    role: request.role,
    message: request.message,
    selectedFiles: Object.freeze([...(request.selectedFiles ?? [])]),
  })
}

function createSafeErrorEvent(requestId, code, options = {}) {
  const safeCode = VALID_ERROR_CODES.has(code)
    ? code
    : 'provider_unavailable'
  const statusCode =
    Number.isInteger(options.statusCode) &&
    options.statusCode >= 100 &&
    options.statusCode <= 599
      ? options.statusCode
      : undefined
  return {
    type: 'error',
    requestId,
    error: {
      code: safeCode,
      message: ERROR_MESSAGES[safeCode],
      retryable:
        typeof options.retryable === 'boolean'
          ? options.retryable
          : ['rate_limited', 'timeout', 'network', 'provider_unavailable'].includes(
              safeCode,
            ),
      ...(options.provider ? { provider: options.provider } : {}),
      ...(statusCode === undefined ? {} : { statusCode }),
    },
  }
}

function createAIManager(options = {}) {
  const store = options.store
  const conversationHistory = options.conversationHistory
  const secretStore = options.secretStore
  const contextService = options.contextService
  const verifySnapshot = options.verifyProjectContextSnapshot
  const onEvent = options.onEvent
  const maxConcurrentRequests =
    options.maxConcurrentRequests ?? MAX_CONCURRENT_AI_REQUESTS
  const requestTimeoutMs =
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES

  if (
    !store ||
    typeof store.projects?.getById !== 'function' ||
    typeof store.providers?.list !== 'function' ||
    typeof conversationHistory?.create !== 'function' ||
    typeof conversationHistory?.listByProject !== 'function' ||
    !secretStore ||
    typeof secretStore.hasSecret !== 'function' ||
    !contextService ||
    typeof contextService.assemble !== 'function' ||
    typeof verifySnapshot !== 'function' ||
    typeof onEvent !== 'function'
  ) {
    throw new Error('The AI request manager dependencies are unavailable.')
  }
  if (
    !Number.isInteger(maxConcurrentRequests) ||
    maxConcurrentRequests < 1 ||
    maxConcurrentRequests > 16 ||
    !Number.isInteger(requestTimeoutMs) ||
    requestTimeoutMs < 1 ||
    requestTimeoutMs > MAX_REQUEST_TIMEOUT_MS ||
    !Number.isInteger(maxOutputBytes) ||
    maxOutputBytes < 1 ||
    maxOutputBytes > MAX_OUTPUT_BYTES
  ) {
    throw new Error('The AI request manager limits are invalid.')
  }

  const adapters = new Map()
  const requests = new Map()

  for (const adapter of options.adapters ?? []) {
    if (
      !adapter ||
      typeof adapter.name !== 'string' ||
      !PROVIDER_NAMES.has(adapter.name) ||
      typeof adapter.validateConfiguration !== 'function' ||
      typeof adapter.validateRequest !== 'function' ||
      typeof adapter.stream !== 'function' ||
      typeof adapter.normalizeError !== 'function' ||
      (adapter.requiresSecret !== undefined &&
        typeof adapter.requiresSecret !== 'boolean') ||
      adapters.has(adapter.name)
    ) {
      throw new Error('An AI provider adapter is invalid.')
    }
    adapters.set(adapter.name, adapter)
  }

  function emit(record, event) {
    try {
      onEvent(event, record.owner)
    } catch {
      // Renderer teardown can race with delivery; it must not break request cleanup.
    }
  }

  function removeOwnerListeners(record) {
    const owner = record.owner
    if (typeof owner?.removeListener !== 'function') return
    if (record.onDestroyed) {
      owner.removeListener('destroyed', record.onDestroyed)
    }
    if (record.onNavigation) {
      owner.removeListener('did-start-navigation', record.onNavigation)
    }
  }

  function cleanup(record) {
    clearTimeout(record.timeout)
    removeOwnerListeners(record)
    requests.delete(record.requestId)
  }

  function emitStart(record) {
    if (record.started) return
    record.started = true
    emit(record, { type: 'start', requestId: record.requestId })
  }

  function terminate(record, event, abort = false) {
    if (record.terminal) return false
    emitStart(record)
    if (record.terminal) return false
    record.terminal = true
    if (abort && !record.controller.signal.aborted) {
      record.controller.abort()
    }
    emit(record, event)
    cleanup(record)
    return true
  }

  function attachOwnerLifecycle(record) {
    const owner = record.owner
    if (typeof owner?.on !== 'function') return

    record.onDestroyed = () => {
      terminate(
        record,
        {
          type: 'cancelled',
          requestId: record.requestId,
          reason: 'The renderer is no longer available.',
        },
        true,
      )
    }
    record.onNavigation = (_event, _url, _inPlace, isMainFrame) => {
      if (isMainFrame === false) return
      terminate(
        record,
        {
          type: 'cancelled',
          requestId: record.requestId,
          reason: 'The renderer navigated away.',
        },
        true,
      )
    }
    owner.on('destroyed', record.onDestroyed)
    owner.on('did-start-navigation', record.onNavigation)
    if (typeof owner.isDestroyed === 'function' && owner.isDestroyed()) {
      record.onDestroyed()
    }
  }

  function providerConfiguration(adapter, request) {
    return store.providers.list().then((configs) => {
      if (!Array.isArray(configs)) {
        throw new Error('Provider configuration is unavailable.')
      }
      const matchingConfigs = configs.filter(
        (candidate) =>
          candidate?.provider === request.provider &&
          candidate?.model === request.model,
      )
      if (matchingConfigs.length === 0) {
        return false
      }
      const config = matchingConfigs[0]
      try {
        if (adapter.name === 'local') {
          if (
            matchingConfigs.length !== 1 ||
            typeof config.baseUrl !== 'string'
          ) {
            return false
          }
          adapter.validateConfiguration({
            provider: request.provider,
            model: request.model,
            baseUrl: config.baseUrl,
          })
        } else {
          if (config.baseUrl !== undefined) return false
          adapter.validateConfiguration({
            provider: request.provider,
            model: request.model,
          })
        }
      } catch {
        return false
      }
      if (
        typeof adapter.listModels === 'function' &&
        !adapter.listModels().includes(request.model)
      ) {
        return false
      }
      return true
    })
  }

  function normalizedProviderError(adapter, error, requestId) {
    let normalized
    try {
      normalized = adapter.normalizeError(error, requestId)
    } catch {
      return createSafeErrorEvent(requestId, 'provider_unavailable', {
        provider: adapter.name,
      })
    }
    if (!isRecord(normalized) || normalized.type !== 'error') {
      return createSafeErrorEvent(requestId, 'provider_unavailable', {
        provider: adapter.name,
      })
    }
    return createSafeErrorEvent(
      requestId,
      normalized.error?.code,
      {
        provider: adapter.name,
        statusCode: normalized.error?.statusCode,
        retryable: normalized.error?.retryable,
      },
    )
  }

  function persistConversation(record, role, content) {
    const now = new Date().toISOString()
    conversationHistory.create({
      id: randomUUID(),
      projectId: record.input.projectId,
      role,
      content,
      provider: record.input.provider,
      model: record.input.model,
      source: 'workspace-chat',
      createdAt: now,
      updatedAt: now,
    })
  }

  function normalizeProviderEvent(record, adapter, event) {
    if (!isRecord(event) || typeof event.type !== 'string') {
      return {
        terminal: true,
        event: createSafeErrorEvent(
          record.requestId,
          'invalid_response',
          { provider: adapter.name },
        ),
      }
    }
    switch (event.type) {
      case 'start':
        return { ignore: true }
      case 'delta': {
        if (typeof event.text !== 'string') {
          return {
            terminal: true,
            event: createSafeErrorEvent(
              record.requestId,
              'invalid_response',
              { provider: adapter.name },
            ),
          }
        }
        const bytes = Buffer.byteLength(event.text, 'utf8')
        if (record.outputBytes + bytes > maxOutputBytes) {
          return {
            terminal: true,
            abort: true,
            event: createSafeErrorEvent(
              record.requestId,
              'invalid_response',
              { provider: adapter.name },
            ),
          }
        }
        record.outputBytes += bytes
        return {
          event: {
            type: 'delta',
            requestId: record.requestId,
            text: event.text,
          },
        }
      }
      case 'usage': {
        if (!isRecord(event.usage)) {
          return {
            terminal: true,
            event: createSafeErrorEvent(
              record.requestId,
              'invalid_response',
              { provider: adapter.name },
            ),
          }
        }
        const usage = {}
        for (const key of ['inputTokens', 'outputTokens', 'totalTokens']) {
          const count = event.usage[key]
          if (Number.isInteger(count) && count >= 0) usage[key] = count
        }
        return Object.keys(usage).length === 0
          ? { ignore: true }
          : { event: { type: 'usage', requestId: record.requestId, usage } }
      }
      case 'complete':
        return {
          terminal: true,
          event: {
            type: 'complete',
            requestId: record.requestId,
            finishReason: FINISH_REASONS.has(event.finishReason)
              ? event.finishReason
              : 'unknown',
          },
        }
      case 'cancelled':
        return {
          terminal: true,
          event: {
            type: 'cancelled',
            requestId: record.requestId,
            reason: 'The AI request was cancelled.',
          },
        }
      case 'error':
        return {
          terminal: true,
          event: createSafeErrorEvent(
            record.requestId,
            event.error?.code,
            {
              provider: adapter.name,
              statusCode: event.error?.statusCode,
              retryable: event.error?.retryable,
            },
          ),
        }
      default:
        return {
          terminal: true,
          event: createSafeErrorEvent(record.requestId, 'invalid_response', {
            provider: adapter.name,
          }),
        }
    }
  }

  async function run(record) {
    let adapter
    try {
      adapter = adapters.get(record.input.provider)
      if (!adapter) {
        terminate(
          record,
          createSafeErrorEvent(record.requestId, 'invalid_request'),
        )
        return
      }
      if (!(await providerConfiguration(adapter, record.input))) {
        terminate(
          record,
          createSafeErrorEvent(record.requestId, 'invalid_request', {
            provider: adapter.name,
          }),
        )
        return
      }
      if (record.terminal) return
      if (
        adapter.requiresSecret !== false &&
        !secretStore.hasSecret(record.input.provider)
      ) {
        terminate(
          record,
          createSafeErrorEvent(record.requestId, 'unauthenticated', {
            provider: adapter.name,
          }),
        )
        return
      }
      if (record.terminal) return

      const project = await store.projects.getById(record.input.projectId)
      if (!project || typeof project.rootPath !== 'string') {
        terminate(
          record,
          createSafeErrorEvent(record.requestId, 'invalid_request', {
            provider: adapter.name,
          }),
        )
        return
      }
      if (record.terminal) return

      const context = await contextService.assemble({
        projectId: record.input.projectId,
        role: record.input.role,
        selectedFiles: record.input.selectedFiles,
      })
      if (record.terminal) return
      if (verifySnapshot(context) !== true) {
        terminate(
          record,
          createSafeErrorEvent(record.requestId, 'invalid_request', {
            provider: adapter.name,
          }),
        )
        return
      }
      if (
        context.projectId !== record.input.projectId ||
        context.context?.projectId !== record.input.projectId
      ) {
        terminate(
          record,
          createSafeErrorEvent(record.requestId, 'invalid_request', {
            provider: adapter.name,
          }),
        )
        return
      }

      const providerRequest = Object.freeze({
        requestId: record.requestId,
        projectId: record.input.projectId,
        provider: record.input.provider,
        model: record.input.model,
        role: record.input.role,
        messages: Object.freeze([
          Object.freeze({ role: 'user', content: record.input.message }),
        ]),
        context,
        options: Object.freeze({ timeoutMs: requestTimeoutMs }),
      })
      adapter.validateRequest(providerRequest)
      persistConversation(record, 'user', record.input.message)
      for await (const providerEvent of adapter.stream(
        providerRequest,
        record.controller.signal,
      )) {
        if (record.terminal) break
        const normalized = normalizeProviderEvent(
          record,
          adapter,
          providerEvent,
        )
        if (normalized.ignore) continue
        if (normalized.terminal) {
          if (
            normalized.event.type === 'complete' &&
            record.assistantOutput.length > 0
          ) {
            persistConversation(
              record,
              'assistant',
              record.assistantOutput,
            )
          }
          terminate(record, normalized.event, normalized.abort === true)
          break
        }
        if (normalized.event.type === 'delta') {
          record.assistantOutput += normalized.event.text
        }
        emit(record, normalized.event)
      }
      if (!record.terminal) {
        terminate(
          record,
          createSafeErrorEvent(record.requestId, 'invalid_response', {
            provider: adapter.name,
          }),
        )
      }
    } catch (error) {
      if (record.terminal) return
      const normalized = adapter
        ? normalizedProviderError(adapter, error, record.requestId)
        : createSafeErrorEvent(record.requestId, 'provider_unavailable')
      terminate(record, normalized)
    }
  }

  function start(request, owner) {
    const input = validateRendererRequest(request)
    if (requests.size >= maxConcurrentRequests) {
      throw new Error('The AI request concurrency limit has been reached.')
    }
    if (
      owner &&
      typeof owner.isDestroyed === 'function' &&
      owner.isDestroyed()
    ) {
      throw new Error('The renderer is no longer available.')
    }

    const requestId = randomUUID()
    if (requests.has(requestId)) {
      throw new Error('The AI request ID could not be generated uniquely.')
    }
    const record = {
      requestId,
      input,
      owner,
      controller: new AbortController(),
      outputBytes: 0,
      assistantOutput: '',
      started: false,
      terminal: false,
      timeout: undefined,
      onDestroyed: undefined,
      onNavigation: undefined,
    }
    requests.set(requestId, record)
    attachOwnerLifecycle(record)
    if (record.terminal) return requestId
    record.timeout = setTimeout(() => {
      terminate(
        record,
        createSafeErrorEvent(requestId, 'timeout', {
          provider: input.provider,
          retryable: true,
        }),
        true,
      )
    }, requestTimeoutMs)
    setImmediate(() => {
      if (record.terminal) return
      emitStart(record)
      if (!record.terminal) void run(record)
    })
    return requestId
  }

  function cancel(requestId, owner) {
    const record = requests.get(requestId)
    if (!record || (owner !== undefined && record.owner !== owner)) {
      return false
    }
    return terminate(
      record,
      {
        type: 'cancelled',
        requestId,
        reason: 'The AI request was cancelled.',
      },
      true,
    )
  }

  function cancelProject(projectId, owner) {
    let cancelled = 0
    for (const record of requests.values()) {
      if (
        record.input.projectId === projectId &&
        (owner === undefined || record.owner === owner) &&
        cancel(record.requestId, owner)
      ) {
        cancelled += 1
      }
    }
    return cancelled
  }

  function cancelAll() {
    let cancelled = 0
    for (const record of requests.values()) {
      if (cancel(record.requestId)) cancelled += 1
    }
    return cancelled
  }

  async function listConversationHistory(projectId) {
    const project = await store.projects.getById(projectId)
    if (!project) {
      throw new Error('The project was not found.')
    }
    const entries = await conversationHistory.listByProject(projectId)
    if (!Array.isArray(entries)) {
      throw new Error('AI conversation history is invalid.')
    }
    const recentEntries = entries.slice(-MAX_CONVERSATION_HISTORY_ENTRIES)
    let totalBytes = 0
    const messages = []
    for (const entry of recentEntries) {
      if (
        !isRecord(entry) ||
        !['user', 'assistant'].includes(entry.role) ||
        typeof entry.content !== 'string' ||
        containsCredentialLikeContent(entry.content) ||
        typeof entry.createdAt !== 'string' ||
        entry.createdAt.length > 64
      ) {
        continue
      }
      const remainingBytes = MAX_CONVERSATION_HISTORY_BYTES - totalBytes
      if (remainingBytes <= 0) break
      let content = entry.content
      const contentBytes = Buffer.byteLength(content, 'utf8')
      if (contentBytes > remainingBytes) {
        const buffer = Buffer.from(content, 'utf8')
        let end = remainingBytes
        while (
          end > 0 &&
          end < buffer.length &&
          (buffer[end] & 0xc0) === 0x80
        ) {
          end -= 1
        }
        content = buffer.subarray(0, end).toString('utf8')
      }
      totalBytes += Buffer.byteLength(content, 'utf8')
      messages.push({
        role: entry.role,
        content,
        ...(typeof entry.provider === 'string'
          ? { provider: entry.provider.slice(0, 128) }
          : {}),
        ...(typeof entry.model === 'string'
          ? { model: entry.model.slice(0, 128) }
          : {}),
        createdAt: entry.createdAt,
      })
    }
    return { messages }
  }

  function dispose() {
    cancelAll()
    for (const adapter of adapters.values()) adapter.dispose?.()
  }

  return Object.freeze({
    activeCount: () => requests.size,
    cancel,
    cancelAll,
    cancelProject,
    dispose,
    listConversationHistory,
    start,
  })
}

function createAIIpcHandlers({ authorize, manager }) {
  if (typeof authorize !== 'function' || !manager) {
    throw new Error('AI IPC dependencies are unavailable.')
  }
  return Object.freeze({
    start: (event, request) => {
      authorize(event)
      return { requestId: manager.start(request, event.sender) }
    },
    cancel: (event, request) => {
      authorize(event)
      if (
        !isRecord(request) ||
        Object.keys(request).length !== 1 ||
        typeof request.requestId !== 'string'
      ) {
        throw new Error('The AI cancellation request is invalid.')
      }
      return {
        cancelled: manager.cancel(request.requestId, event.sender),
      }
    },
    cancelProject: (event, request) => {
      authorize(event)
      if (
        !isRecord(request) ||
        Object.keys(request).length !== 1 ||
        typeof request.projectId !== 'string' ||
        request.projectId.trim().length === 0 ||
        request.projectId.length > 128
      ) {
        throw new Error('The AI project cancellation request is invalid.')
      }
      return {
        cancelled: manager.cancelProject(request.projectId, event.sender),
      }
    },
    history: (event, request) => {
      authorize(event)
      if (
        !isRecord(request) ||
        Object.keys(request).length !== 1 ||
        typeof request.projectId !== 'string' ||
        request.projectId.trim().length === 0 ||
        request.projectId.length > 128
      ) {
        throw new Error('The AI conversation history request is invalid.')
      }
      return manager.listConversationHistory(request.projectId)
    },
  })
}

module.exports = {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_REQUEST_TIMEOUT_MS,
  MAX_CONCURRENT_AI_REQUESTS,
  createAIManager,
  createAIIpcHandlers,
  validateRendererAIRequest: validateRendererRequest,
}
