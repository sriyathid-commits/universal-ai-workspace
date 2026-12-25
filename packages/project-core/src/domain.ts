export const SUPPORTED_FRAMEWORKS = [
  'react-typescript',
  'python-fastapi',
  'node-express',
] as const

export type SupportedFramework = (typeof SUPPORTED_FRAMEWORKS)[number]

export function normalizeProjectName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, 80)
}

export function isSupportedFramework(
  framework: string,
): framework is SupportedFramework {
  return SUPPORTED_FRAMEWORKS.some((supported) => supported === framework)
}

export function createProjectId(): string {
  return globalThis.crypto.randomUUID()
}

export const AI_REQUEST_LIMITS = {
  maxMessages: 200,
  maxMessageBytes: 1024 * 1024,
  maxTotalMessageBytes: 8 * 1024 * 1024,
  maxContextBytes: 16 * 1024 * 1024,
  maxTimeoutMs: 10 * 60 * 1000,
  maxOutputTokens: 64 * 1024,
} as const

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/
const SHA256_PATTERN = /^[0-9a-f]{64}$/i
const utf8ByteLength = (value: string): number =>
  new TextEncoder().encode(value).byteLength

const AI_PROVIDER_NAMES = new Set([
  'openai',
  'anthropic',
  'claude',
  'gemini',
  'local',
])
const AI_MESSAGE_ROLES = new Set([
  'system',
  'user',
  'assistant',
  'tool',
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
const PROJECT_TYPES = new Set([
  'web',
  'mobile',
  'desktop',
  'full-stack',
  'ai',
  'unknown',
])
const AI_ERROR_CODES = new Set([
  'unauthenticated',
  'permission_denied',
  'rate_limited',
  'invalid_request',
  'context_length_exceeded',
  'timeout',
  'cancelled',
  'network',
  'provider_unavailable',
  'invalid_response',
])
const AI_FINISH_REASONS = new Set([
  'stop',
  'length',
  'cancelled',
  'tool',
  'content_filter',
  'unknown',
])

export function isAIProviderName(
  value: unknown,
): value is import('./types.js').AIProviderName {
  return typeof value === 'string' && AI_PROVIDER_NAMES.has(value)
}

export function isAIMessage(
  value: unknown,
): value is import('./types.js').AIMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const message = value as Record<string, unknown>
  if (!hasOnlyKeys(message, ['role', 'content', 'name'])) {
    return false
  }
  if (
    typeof message.role !== 'string' ||
    !AI_MESSAGE_ROLES.has(message.role) ||
    typeof message.content !== 'string'
  ) {
    return false
  }
  if (
    message.name !== undefined &&
    (typeof message.name !== 'string' || message.name.length > 128)
  ) {
    return false
  }
  return (
    utf8ByteLength(message.content) <=
    AI_REQUEST_LIMITS.maxMessageBytes
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  )
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  allowedKeys: readonly string[],
): boolean {
  return Object.keys(value).every((key) => allowedKeys.includes(key))
}

function isIsoTimestamp(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !ISO_TIMESTAMP_PATTERN.test(value)
  ) {
    return false
  }
  return !Number.isNaN(Date.parse(value))
}

function isSafeRelativeContextPath(value: string): boolean {
  if (
    value.length === 0 ||
    value.includes('\0') ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    /^[/\\]{1,2}/.test(value)
  ) {
    return false
  }
  return !value
    .split(/[\\/]/)
    .some(
      (segment) =>
        segment === '' ||
        segment === '.' ||
        segment === '..',
    )
}

export function validateProjectContextSnapshot(
  value: unknown,
): import('./types.js').ProjectContextSnapshot {
  if (!isRecord(value)) {
    throw new Error('The project context snapshot must be an object.')
  }
  if (
    !hasOnlyKeys(value, [
      'contextId',
      'projectId',
      'capturedAt',
      'contextVersion',
      'contextHash',
      'context',
      'warnings',
    ])
  ) {
    throw new Error(
      'The project context snapshot contains unsupported fields.',
    )
  }
  if (
    typeof value.contextId !== 'string' ||
    !UUID_PATTERN.test(value.contextId)
  ) {
    throw new Error('The project context ID is invalid.')
  }
  if (
    typeof value.projectId !== 'string' ||
    value.projectId.length === 0 ||
    value.projectId.length > 128
  ) {
    throw new Error('The project context project ID is invalid.')
  }
  if (!isIsoTimestamp(value.capturedAt)) {
    throw new Error('The project context timestamp is invalid.')
  }
  if (value.contextVersion !== 1) {
    throw new Error('The project context snapshot version is unsupported.')
  }
  if (
    typeof value.contextHash !== 'string' ||
    !SHA256_PATTERN.test(value.contextHash)
  ) {
    throw new Error('The project context hash is invalid.')
  }
  if (!isRecord(value.context)) {
    throw new Error('The project context must be an object.')
  }
  if (
    !hasOnlyKeys(value.context, [
      'projectId',
      'projectRootIdentity',
      'projectName',
      'projectDescription',
      'projectType',
      'framework',
      'languages',
      'tasks',
      'memory',
      'messages',
      'includedFiles',
      'omissions',
    ])
  ) {
    throw new Error(
      'The project context contains unsupported fields.',
    )
  }
  if (
    typeof value.context.projectId !== 'string' ||
    value.context.projectId !== value.projectId
  ) {
    throw new Error(
      'The project context does not match the snapshot project ID.',
    )
  }
  if (
    value.context.projectRootIdentity !== undefined &&
    (
      typeof value.context.projectRootIdentity !== 'string' ||
      !SHA256_PATTERN.test(value.context.projectRootIdentity)
    )
  ) {
    throw new Error(
      'The project root identity is invalid.',
    )
  }
  if (
    typeof value.context.projectName !== 'string' ||
    typeof value.context.projectDescription !== 'string' ||
    typeof value.context.projectType !== 'string' ||
    !PROJECT_TYPES.has(value.context.projectType) ||
    typeof value.context.framework !== 'string' ||
    (
      !SUPPORTED_FRAMEWORKS.some(
        (framework) =>
          framework === (value.context as Record<string, unknown>).framework,
      ) &&
      value.context.framework !== 'unknown'
    ) ||
    !Array.isArray(value.context.languages) ||
    !value.context.languages.every(
      (language) => typeof language === 'string',
    ) ||
    !Array.isArray(value.context.tasks) ||
    !Array.isArray(value.context.memory) ||
    !Array.isArray(value.context.messages) ||
    !value.context.messages.every(isAIMessage) ||
    !Array.isArray(value.context.includedFiles) ||
    !Array.isArray(value.context.omissions)
  ) {
    throw new Error('The project context fields are invalid.')
  }
  if (
    !Array.isArray(value.warnings) ||
    !value.warnings.every((warning) => typeof warning === 'string')
  ) {
    throw new Error('The project context warnings are invalid.')
  }

  for (const file of value.context.includedFiles) {
    if (
      !isRecord(file) ||
      !hasOnlyKeys(file, ['path', 'content', 'sha256', 'truncated']) ||
      typeof file.path !== 'string' ||
      !isSafeRelativeContextPath(file.path) ||
      (file.content !== undefined &&
        (typeof file.content !== 'string' ||
          utf8ByteLength(file.content) > AI_REQUEST_LIMITS.maxMessageBytes)) ||
      (file.sha256 !== undefined &&
        (typeof file.sha256 !== 'string' ||
          !SHA256_PATTERN.test(file.sha256))) ||
      (file.truncated !== undefined &&
        typeof file.truncated !== 'boolean')
    ) {
      throw new Error('The project context included files are invalid.')
    }
  }

  if (
    !value.context.omissions.every(
      (omission) => typeof omission === 'string',
    )
  ) {
    throw new Error('The project context omissions are invalid.')
  }

  const serializedContext = JSON.stringify(value.context)
  if (
    typeof serializedContext !== 'string' ||
    utf8ByteLength(serializedContext) >
      AI_REQUEST_LIMITS.maxContextBytes
  ) {
    throw new Error('The project context exceeds the size limit.')
  }

  return value as unknown as import('./types.js').ProjectContextSnapshot
}

export function validateAIProviderRequest(
  value: unknown,
): import('./types.js').AIProviderRequest {
  if (!isRecord(value)) {
    throw new Error('The AI provider request must be an object.')
  }
  if (
    !hasOnlyKeys(value, [
      'requestId',
      'projectId',
      'provider',
      'model',
      'role',
      'messages',
      'context',
      'options',
    ])
  ) {
    throw new Error('The AI provider request contains unsupported fields.')
  }
  if (
    typeof value.requestId !== 'string' ||
    !UUID_PATTERN.test(value.requestId)
  ) {
    throw new Error('The AI request ID is invalid.')
  }
  if (
    typeof value.projectId !== 'string' ||
    value.projectId.length === 0 ||
    value.projectId.length > 128
  ) {
    throw new Error('The AI request project ID is invalid.')
  }
  if (!isAIProviderName(value.provider)) {
    throw new Error('The AI provider name is invalid.')
  }
  if (
    typeof value.model !== 'string' ||
    value.model.trim().length === 0 ||
    value.model.length > 128
  ) {
    throw new Error('The AI model name is invalid.')
  }
  if (
    typeof value.role !== 'string' ||
    !AGENT_ROLES.has(value.role)
  ) {
    throw new Error('The AI agent role is invalid.')
  }
  if (
    !Array.isArray(value.messages) ||
    value.messages.length === 0 ||
    value.messages.length > AI_REQUEST_LIMITS.maxMessages ||
    !value.messages.every(isAIMessage)
  ) {
    throw new Error('The AI messages are invalid.')
  }

  const messageBytes = value.messages.reduce(
    (total, message) =>
      total +
      utf8ByteLength(
        (message as import('./types.js').AIMessage).content,
      ),
    0,
  )
  if (messageBytes > AI_REQUEST_LIMITS.maxTotalMessageBytes) {
    throw new Error('The AI messages exceed the size limit.')
  }

  const context = validateProjectContextSnapshot(value.context)
  if (context.projectId !== value.projectId) {
    throw new Error(
      'The AI context snapshot does not match the request project.',
    )
  }
  let options: Record<string, unknown> = {}
  if (value.options !== undefined) {
    if (!isRecord(value.options)) {
      throw new Error('The AI provider options must be an object.')
    }
    options = value.options
  }
  if (
    !hasOnlyKeys(options, [
      'temperature',
      'maxOutputTokens',
      'timeoutMs',
      'stopSequences',
    ])
  ) {
    throw new Error(
      'The AI provider options contain unsupported fields.',
    )
  }
  if (
    options.temperature !== undefined &&
    (typeof options.temperature !== 'number' ||
      !Number.isFinite(options.temperature) ||
      options.temperature < 0 ||
      options.temperature > 2)
  ) {
    throw new Error('The AI temperature is invalid.')
  }
  if (
    options.maxOutputTokens !== undefined &&
    (typeof options.maxOutputTokens !== 'number' ||
      !Number.isInteger(options.maxOutputTokens) ||
      options.maxOutputTokens <= 0 ||
      options.maxOutputTokens >
        AI_REQUEST_LIMITS.maxOutputTokens)
  ) {
    throw new Error('The AI output-token limit is invalid.')
  }
  if (
    options.timeoutMs !== undefined &&
    (typeof options.timeoutMs !== 'number' ||
      !Number.isInteger(options.timeoutMs) ||
      options.timeoutMs <= 0 ||
      options.timeoutMs > AI_REQUEST_LIMITS.maxTimeoutMs)
  ) {
    throw new Error('The AI timeout is invalid.')
  }
  if (
    options.stopSequences !== undefined &&
    (!Array.isArray(options.stopSequences) ||
      options.stopSequences.length > 8 ||
      !options.stopSequences.every(
        (sequence) =>
          typeof sequence === 'string' &&
          sequence.length > 0 &&
          sequence.length <= 128,
      ))
  ) {
    throw new Error('The AI stop sequences are invalid.')
  }

  return {
    ...(value as unknown as import('./types.js').AIProviderRequest),
    options:
      value.options === undefined
        ? {}
        : (options as import('./types.js').AIProviderRequestOptions),
  }
}

export function validateAIStreamEvent(
  value: unknown,
): import('./types.js').AIStreamEvent {
  if (!isRecord(value) || typeof value.requestId !== 'string') {
    throw new Error('The AI stream event is invalid.')
  }
  if (!UUID_PATTERN.test(value.requestId)) {
    throw new Error('The AI stream event request ID is invalid.')
  }

  switch (value.type) {
    case 'start':
      if (!hasOnlyKeys(value, ['type', 'requestId'])) {
        throw new Error('The AI start event contains unsupported fields.')
      }
      break
    case 'delta':
      if (
        !hasOnlyKeys(value, ['type', 'requestId', 'text']) ||
        typeof value.text !== 'string'
      ) {
        throw new Error('The AI delta event is invalid.')
      }
      break
    case 'usage': {
      if (
        !hasOnlyKeys(value, ['type', 'requestId', 'usage']) ||
        !isRecord(value.usage)
      ) {
        throw new Error('The AI usage event is invalid.')
      }
      for (const [key, count] of Object.entries(value.usage)) {
        if (
          !['inputTokens', 'outputTokens', 'totalTokens'].includes(key) ||
          typeof count !== 'number' ||
          !Number.isInteger(count) ||
          count < 0
        ) {
          throw new Error('The AI usage counts are invalid.')
        }
      }
      break
    }
    case 'complete':
      if (
        !hasOnlyKeys(value, ['type', 'requestId', 'finishReason']) ||
        typeof value.finishReason !== 'string' ||
        !AI_FINISH_REASONS.has(value.finishReason)
      ) {
        throw new Error('The AI complete event is invalid.')
      }
      break
    case 'cancelled':
      if (
        !hasOnlyKeys(value, ['type', 'requestId', 'reason']) ||
        (value.reason !== undefined && typeof value.reason !== 'string')
      ) {
        throw new Error('The AI cancelled event is invalid.')
      }
      break
    case 'error':
      if (
        !hasOnlyKeys(value, ['type', 'requestId', 'error']) ||
        !isRecord(value.error)
      ) {
        throw new Error('The AI error event is invalid.')
      }
      if (
        !hasOnlyKeys(value.error, [
          'code',
          'message',
          'retryable',
          'provider',
          'statusCode',
          'requestId',
        ])
      ) {
        throw new Error(
          'The normalized AI provider error contains unsupported fields.',
        )
      }
      if (
        typeof value.error.code !== 'string' ||
        !AI_ERROR_CODES.has(value.error.code) ||
        typeof value.error.message !== 'string' ||
        value.error.message.length > 4096 ||
        typeof value.error.retryable !== 'boolean'
      ) {
        throw new Error('The normalized AI provider error is invalid.')
      }
      if (
        value.error.provider !== undefined &&
        !isAIProviderName(value.error.provider)
      ) {
        throw new Error('The normalized AI provider error provider is invalid.')
      }
      if (
        value.error.statusCode !== undefined &&
        (typeof value.error.statusCode !== 'number' ||
          !Number.isInteger(value.error.statusCode) ||
          value.error.statusCode < 100 ||
          value.error.statusCode > 599)
      ) {
        throw new Error(
          'The normalized AI provider error status code is invalid.',
        )
      }
      if (
        value.error.requestId !== undefined &&
        (typeof value.error.requestId !== 'string' ||
          !UUID_PATTERN.test(value.error.requestId))
      ) {
        throw new Error(
          'The normalized AI provider error request ID is invalid.',
        )
      }
      break
    default:
      throw new Error('The AI stream event type is unsupported.')
  }

  return value as unknown as import('./types.js').AIStreamEvent
}

export function createAICancellationError(
  requestId: string,
  reason = 'The AI request was cancelled.',
): import('./types.js').AIStreamEvent {
  if (!UUID_PATTERN.test(requestId)) {
    throw new Error('The AI cancellation request ID is invalid.')
  }
  return {
    type: 'cancelled',
    requestId,
    reason,
  }
}
