const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const {
  isSensitivePath,
  isWithinRoot,
} = require('./project-importer.cjs')

const CONTEXT_VERSION = 1
const DEFAULT_LIMITS = Object.freeze({
  maxTasks: 20,
  maxMemories: 50,
  maxConversationMessages: 100,
  maxSelectedFiles: 10,
  maxBytesPerFile: 64 * 1024,
  maxTotalContextBytes: 1024 * 1024,
  maxMetadataBytes: 1024,
})
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256_PATTERN = /^[0-9a-f]{64}$/i
const CREDENTIAL_REDACTION = '[credential-like content omitted]'
const CREDENTIAL_WARNING =
  'Credential-like content was omitted from project context.'
const CREDENTIAL_TOKEN_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/i,
  /\bsk-[a-z0-9_-]{20,}\b/i,
  /\b(?:sk|rk)_(?:live|test)_[a-z0-9]{16,}\b/i,
  /\bAIza[a-z0-9_-]{30,}\b/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[a-z0-9]{20,}\b/i,
  /\bglpat-[a-z0-9_-]{20,}\b/i,
  /\bxox[baprs]-[a-z0-9-]{20,}\b/i,
  /\beyJ[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}\b/i,
  /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]{8,}@/i,
]
const CREDENTIAL_ASSIGNMENT_PATTERN =
  /\b[a-z0-9_]*(?:api[_-]?key|access[_-]?key|secret(?:[_-]?key)?|token|password|passwd|private[_-]?key|client[_-]?secret|auth[_-]?token)[a-z0-9_]*\b\s*[:=]\s*(?:"([^"\r\n]{8,})"|'([^'\r\n]{8,})'|([^\s"'`,;#}]{8,}))/i
const NON_SECRET_ASSIGNMENT_VALUES =
  /^(?:\$\{|process\.env(?:\.|$)|import\.meta\.env(?:\.|$)|env\.|os\.environ(?:\[|\.|$)|your[_-]|replace[_-]|example[_-]|sample[_-]|placeholder$|changeme$)/i
const AGENT_ROLES = new Set([
  'planner',
  'coder',
  'tester',
  'debugger',
  'devops',
  'documenter',
  'reviewer',
])

const EXCLUDED_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  'out',
  'target',
  '.cache',
  '.next',
  '.turbo',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
])

function utf8ByteLength(value) {
  return Buffer.byteLength(String(value), 'utf8')
}

function truncateUtf8(value, byteLimit) {
  const text = String(value)
  if (utf8ByteLength(text) <= byteLimit) {
    return { text, truncated: false }
  }

  const buffer = Buffer.from(text, 'utf8')
  let end = Math.min(buffer.length, byteLimit)
  if (end < buffer.length) {
    while (end > 0 && (buffer[end] & 0xc0) === 0x80) {
      end -= 1
    }
  }
  return {
    text: buffer.subarray(0, end).toString('utf8'),
    truncated: true,
  }
}

function containsCredentialLikeContent(value) {
  if (typeof value !== 'string' || value.length === 0) return false
  if (CREDENTIAL_TOKEN_PATTERNS.some((pattern) => pattern.test(value))) {
    return true
  }
  const assignment = CREDENTIAL_ASSIGNMENT_PATTERN.exec(value)
  if (!assignment) return false
  const secretValue = assignment.slice(1).find(Boolean)
  return (
    typeof secretValue === 'string' &&
    !NON_SECRET_ASSIGNMENT_VALUES.test(secretValue)
  )
}

function sanitizeMetadata(value, limit, warnings) {
  if (typeof value !== 'string') return ''
  if (containsCredentialLikeContent(value)) {
    if (Array.isArray(warnings) && !warnings.includes(CREDENTIAL_WARNING)) {
      warnings.push(CREDENTIAL_WARNING)
    }
    return CREDENTIAL_REDACTION
  }
  const result = truncateUtf8(value, limit)
  if (!result.truncated) return result.text
  if (limit <= 3) return result.text
  return `${truncateUtf8(result.text, limit - 3).text}...`
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) {
    return value
  }
  for (const child of Object.values(value)) {
    deepFreeze(child)
  }
  return Object.freeze(value)
}

function validateRequest(request) {
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request)
  ) {
    throw new Error('The project context request is invalid.')
  }
  if (
    Object.keys(request).some(
      (key) => !['projectId', 'role', 'selectedFiles'].includes(key),
    )
  ) {
    throw new Error(
      'The project context request contains unsupported fields.',
    )
  }
  if (
    typeof request.projectId !== 'string' ||
    request.projectId.trim().length === 0 ||
    request.projectId.length > 128
  ) {
    throw new Error('The project ID is invalid.')
  }
  if (
    typeof request.role !== 'string' ||
    !AGENT_ROLES.has(request.role)
  ) {
    throw new Error('The agent role is invalid.')
  }
  if (
    request.selectedFiles !== undefined &&
    (!Array.isArray(request.selectedFiles) ||
      !request.selectedFiles.every(
        (file) => typeof file === 'string',
      ))
  ) {
    throw new Error('The selected file list is invalid.')
  }
  for (const selectedFile of request.selectedFiles ?? []) {
    validateRelativeFilePath(selectedFile)
  }
  return {
    projectId: request.projectId,
    role: request.role,
    selectedFiles: request.selectedFiles ?? [],
  }
}

function validateRelativeFilePath(relativePath) {
  if (
    typeof relativePath !== 'string' ||
    relativePath.length === 0 ||
    relativePath.length > 1024 ||
    relativePath.includes('\0')
  ) {
    throw new Error('The selected file path is invalid.')
  }
  if (
    path.isAbsolute(relativePath) ||
    path.posix.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath)
  ) {
    throw new Error('Absolute selected file paths are not allowed.')
  }

  const normalized = relativePath.replace(/\\/g, '/')
  const segments = normalized.split('/')
  if (
    segments.some(
      (segment) =>
        segment === '' ||
        segment === '.' ||
        segment === '..',
    )
  ) {
    throw new Error(
      'The selected file path contains an unsafe segment.',
    )
  }
  return {
    normalized,
    segments,
  }
}

function hashRootIdentity(canonicalRoot) {
  return crypto
    .createHash('sha256')
    .update(`workspace-project-root-v1\0${canonicalRoot}`, 'utf8')
    .digest('hex')
}

function deterministicSnapshotPayload(snapshot) {
  return JSON.stringify({
    contextId: snapshot.contextId,
    projectId: snapshot.projectId,
    capturedAt: snapshot.capturedAt,
    contextVersion: snapshot.contextVersion,
    projectRootIdentity:
      typeof snapshot.context?.projectRootIdentity === 'string'
        ? snapshot.context.projectRootIdentity
        : null,
    context: snapshot.context,
    warnings: snapshot.warnings,
  })
}

function calculateSnapshotHash(snapshot) {
  return crypto
    .createHash('sha256')
    .update(deterministicSnapshotPayload(snapshot), 'utf8')
    .digest('hex')
}

function verifyProjectContextSnapshot(snapshot) {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    typeof snapshot.contextId !== 'string' ||
    !UUID_PATTERN.test(snapshot.contextId) ||
    typeof snapshot.projectId !== 'string' ||
    snapshot.contextVersion !== CONTEXT_VERSION ||
    typeof snapshot.capturedAt !== 'string' ||
    typeof snapshot.contextHash !== 'string' ||
    !SHA256_PATTERN.test(snapshot.contextHash)
  ) {
    throw new Error('The project context snapshot is invalid.')
  }

  const expected = calculateSnapshotHash(snapshot)
  if (
    !crypto.timingSafeEqual(
      Buffer.from(expected, 'hex'),
      Buffer.from(snapshot.contextHash, 'hex'),
    )
  ) {
    throw new Error(
      'The project context snapshot hash verification failed.',
    )
  }
  return true
}

function readRecentRepositoryItems(
  repository,
  projectId,
  limit,
  label,
) {
  if (!repository || typeof repository.listByProject !== 'function') {
    throw new Error(`${label} repository is unavailable.`)
  }

  const result = repository.listByProject(projectId)
  if (result && typeof result.then === 'function') {
    return result.then((items) => {
      if (!Array.isArray(items)) {
        throw new Error(`${label} repository returned invalid data.`)
      }
      return {
        items: items.slice(-limit),
        total: items.length,
      }
    })
  }
  if (!Array.isArray(result)) {
    throw new Error(`${label} repository returned invalid data.`)
  }
  return Promise.resolve({
    items: result.slice(-limit),
    total: result.length,
  })
}

async function readSelectedFile(
  canonicalRoot,
  normalizedPath,
  limits,
  fsImpl,
) {
  const { normalized, segments } = validateRelativeFilePath(normalizedPath)
  if (containsCredentialLikeContent(normalized)) {
    return {
      skipped: true,
      warning: 'Skipped selected file with credential-like content in its path.',
    }
  }
  if (isSensitivePath(normalized)) {
    return {
      skipped: true,
      warning: `Skipped secret-bearing or sensitive file: ${normalized}`,
    }
  }
  if (
    segments.some((segment) =>
      EXCLUDED_DIRECTORIES.has(segment.toLowerCase()),
    )
  ) {
    return {
      skipped: true,
      warning: `Skipped excluded project directory: ${normalized}`,
    }
  }

  let parentPath = canonicalRoot
  for (const segment of segments.slice(0, -1)) {
    parentPath = path.join(parentPath, segment)
    let parentStat
    try {
      parentStat = await fsImpl.promises.lstat(parentPath)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return {
          skipped: true,
          warning: `Skipped missing selected file: ${normalized}`,
        }
      }
      throw new Error('The selected file path could not be inspected safely.')
    }
    if (parentStat.isSymbolicLink()) {
      return {
        skipped: true,
        warning: `Skipped selected file through a symbolic link or junction: ${normalized}`,
      }
    }
    if (!parentStat.isDirectory()) {
      return {
        skipped: true,
        warning: `Skipped selected file with a non-directory parent: ${normalized}`,
      }
    }
  }

  const fullPath = path.resolve(canonicalRoot, ...segments)
  if (!isWithinRoot(canonicalRoot, fullPath)) {
    throw new Error(
      'The selected file escapes the project root.',
    )
  }

  let lstat
  try {
    lstat = await fsImpl.promises.lstat(fullPath)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return {
        skipped: true,
        warning: `Skipped missing selected file: ${normalized}`,
      }
    }
    throw new Error('The selected file could not be inspected.')
  }
  if (lstat.isSymbolicLink()) {
    return {
      skipped: true,
      warning: `Skipped symbolic link or junction: ${normalized}`,
    }
  }
  if (!lstat.isFile()) {
    return {
      skipped: true,
      warning: `Skipped non-regular selected file: ${normalized}`,
    }
  }
  if (lstat.size > limits.maxBytesPerFile) {
    return {
      skipped: true,
      warning: `Skipped oversized selected file: ${normalized}`,
    }
  }

  let canonicalFile
  try {
    canonicalFile = await fsImpl.promises.realpath(fullPath)
  } catch {
    throw new Error('The selected file could not be resolved safely.')
  }
  if (!isWithinRoot(canonicalRoot, canonicalFile)) {
    return {
      skipped: true,
      warning: `Skipped selected file outside the canonical project root: ${normalized}`,
    }
  }

  let descriptor
  let buffer
  try {
    const flags =
      fs.constants.O_RDONLY |
      (typeof fs.constants.O_NOFOLLOW === 'number'
        ? fs.constants.O_NOFOLLOW
        : 0)
    descriptor = await fsImpl.promises.open(canonicalFile, flags)
    const openedStat = await descriptor.stat()
    if (
      !openedStat.isFile() ||
      openedStat.size > limits.maxBytesPerFile
    ) {
      await descriptor.close()
      descriptor = undefined
      return {
        skipped: true,
        warning: `Skipped oversized or invalid selected file: ${normalized}`,
      }
    }
    buffer = await descriptor.readFile()
  } catch {
    throw new Error('The selected file could not be read safely.')
  } finally {
    if (descriptor) {
      try {
        await descriptor.close()
      } catch {}
    }
  }

  if (buffer.includes(0)) {
    return {
      skipped: true,
      warning: `Skipped binary selected file: ${normalized}`,
    }
  }
  let content
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(
      buffer,
    )
  } catch {
    return {
      skipped: true,
      warning: `Skipped non-UTF-8 selected file: ${normalized}`,
    }
  }

  if (containsCredentialLikeContent(content)) {
    return {
      skipped: true,
      warning: `Skipped selected file containing credential-like content: ${normalized}`,
    }
  }

  const result = truncateUtf8(content, limits.maxBytesPerFile)
  let sha256
  try {
    sha256 = crypto
      .createHash('sha256')
      .update(buffer)
      .digest('hex')
  } catch {
    sha256 = undefined
  }
  return {
    skipped: false,
    file: {
      path: normalized,
      content: result.text,
      ...(sha256 === undefined ? {} : { sha256 }),
      ...(result.truncated ? { truncated: true } : {}),
    },
  }
}

function serializeContextByteLength(context) {
  return utf8ByteLength(JSON.stringify(context))
}

function enforceTotalContextLimit(context, maxBytes, warnings) {
  let next = context
  if (serializeContextByteLength(next) <= maxBytes) {
    return next
  }

  const priorities = ['messages', 'memory', 'includedFiles', 'tasks']
  for (const key of priorities) {
    while (
      serializeContextByteLength(next) > maxBytes &&
      next[key].length > 0
    ) {
      next = { ...next, [key]: next[key].slice(0, -1) }
      warnings.push(
        `Truncated ${key} to stay within the total context byte limit.`,
      )
    }
    if (serializeContextByteLength(next) <= maxBytes) break
  }

  if (serializeContextByteLength(next) > maxBytes) {
    next = {
      ...next,
      messages: [],
      includedFiles: [],
      memory: [],
      tasks: [],
    }
    warnings.push(
      'Omitted project content to stay within the total context byte limit.',
    )
  }
  return next
}

function createAIContextService(options = {}) {
  const store = options.store
  const fsImpl = options.fs ?? fs
  if (!store || typeof store.projects?.getById !== 'function') {
    throw new Error('The shared project context store is unavailable.')
  }

  const limits = {
    ...DEFAULT_LIMITS,
    ...options.limits,
  }
  for (const value of Object.values(limits)) {
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value <= 0
    ) {
      throw new Error('The shared project context limit is invalid.')
    }
  }
  if (limits.maxTotalContextBytes > 16 * 1024 * 1024) {
    throw new Error(
      'The shared project context limit exceeds the project contract.',
    )
  }

  async function assemble(request) {
    const validated = validateRequest(request)
    const project =
      await store.projects.getById(validated.projectId)
    if (!project) {
      throw new Error('The project was not found.')
    }

    const warnings = []
    const metadataLimit = limits.maxMetadataBytes
    const projectName =
      sanitizeMetadata(project.name, metadataLimit, warnings)
    const projectDescription =
      sanitizeMetadata(project.description, metadataLimit, warnings)
    if (
      (projectName !== project.name &&
        !containsCredentialLikeContent(project.name)) ||
      (projectDescription !== project.description &&
        !containsCredentialLikeContent(project.description))
    ) {
      warnings.push('Truncated project metadata for context limits.')
    }

    if (
      typeof project.rootPath !== 'string' ||
      project.rootPath.length === 0
    ) {
      throw new Error(
        'The project root folder is unavailable.',
      )
    }

    const selectedRoot = path.resolve(project.rootPath)
    let rootStat
    try {
      rootStat = await fsImpl.promises.lstat(selectedRoot)
    } catch {
      throw new Error(
        'The project root folder could not be inspected.',
      )
    }
    if (rootStat.isSymbolicLink()) {
      throw new Error(
        'The project root cannot be a symbolic link or junction.',
      )
    }
    if (!rootStat.isDirectory()) {
      throw new Error(
        'The project root is not a directory.',
      )
    }

    let canonicalRoot
    try {
      canonicalRoot = await fsImpl.promises.realpath(selectedRoot)
    } catch {
      throw new Error(
        'The project root could not be resolved safely.',
      )
    }
    const projectRootIdentity =
      hashRootIdentity(canonicalRoot)

    const taskResult = await readRecentRepositoryItems(
      store.tasks,
      validated.projectId,
      limits.maxTasks,
      'Project task',
    )
    const taskItems = taskResult.items
    const tasks = taskItems.map((task) => ({
      id: sanitizeMetadata(task.id, 128, warnings),
      projectId: sanitizeMetadata(task.projectId, 128, warnings),
      title: sanitizeMetadata(task.title, metadataLimit, warnings),
      status: task.status,
      createdAt: sanitizeMetadata(task.createdAt, 64, warnings),
      updatedAt: sanitizeMetadata(task.updatedAt, 64, warnings),
    }))
    if (taskResult.total > limits.maxTasks) {
      warnings.push(
        'Project tasks may have been truncated to the task limit.',
      )
    }

    const memoryResult = await readRecentRepositoryItems(
      store.memory,
      validated.projectId,
      limits.maxMemories,
      'Project memory',
    )
    const memoryItems = memoryResult.items
    const memory = memoryItems.map((entry) => {
      const content = sanitizeMetadata(
        typeof entry.content === 'string' ? entry.content : '',
        limits.maxMetadataBytes,
        warnings,
      )
      return {
        id: sanitizeMetadata(entry.id, 128, warnings),
        projectId: sanitizeMetadata(entry.projectId, 128, warnings),
        type: sanitizeMetadata(
          typeof entry.type === 'string' ? entry.type : '',
          64,
          warnings,
        ),
        content,
        ...(typeof entry.source === 'string'
          ? { source: sanitizeMetadata(entry.source, 128, warnings) }
          : {}),
        createdAt: sanitizeMetadata(entry.createdAt, 64, warnings),
        updatedAt: sanitizeMetadata(entry.updatedAt, 64, warnings),
      }
    })
    if (memoryResult.total > limits.maxMemories) {
      warnings.push(
        'Project memory may have been truncated to the memory limit.',
      )
    }

    let conversation = []
    if (
      store.conversationHistory &&
      typeof store.conversationHistory.listByProject === 'function'
    ) {
      const conversationResult =
        store.conversationHistory.listByProject(validated.projectId)
      const resolvedConversation =
        conversationResult && typeof conversationResult.then === 'function'
          ? await conversationResult
          : conversationResult
      if (!Array.isArray(resolvedConversation)) {
        throw new Error(
          'Conversation history repository returned invalid data.',
        )
      }
      conversation = resolvedConversation
        .slice(-limits.maxConversationMessages)
      if (
        resolvedConversation.length >
        limits.maxConversationMessages
      ) {
        warnings.push(
          'Conversation history was truncated to the recent-message limit.',
        )
      }
    } else {
      warnings.push(
        'Conversation history was unavailable and omitted.',
      )
    }

    const messages = conversation.map((entry) => {
      const content = sanitizeMetadata(
        typeof entry.content === 'string' ? entry.content : '',
        limits.maxMetadataBytes,
        warnings,
      )
      if (
        !containsCredentialLikeContent(entry.content) &&
        utf8ByteLength(entry.content ?? '') > limits.maxMetadataBytes
      ) {
        warnings.push(
          'A conversation message was truncated for context limits.',
        )
      }
      return {
        role:
          entry.role === 'tool'
            ? 'tool'
            : entry.role === 'system'
              ? 'system'
              : entry.role === 'assistant'
                ? 'assistant'
                : 'user',
        content,
        name: sanitizeMetadata(
          [
            'conversation',
            entry.id,
            entry.provider,
            entry.model,
            entry.source,
          ]
            .filter((part) => typeof part === 'string')
            .join(':'),
          128,
          warnings,
        ),
      }
    })

    const includedFiles = []
    const uniqueFiles = [
      ...new Set(validated.selectedFiles),
    ].slice(0, limits.maxSelectedFiles)
    if (
      validated.selectedFiles.length >
      limits.maxSelectedFiles
    ) {
      warnings.push(
        'Selected files were truncated to the file-count limit.',
      )
    }
    for (const selectedFile of uniqueFiles) {
      const result = await readSelectedFile(
        canonicalRoot,
        selectedFile,
        limits,
        fsImpl,
      )
      if (result.skipped) {
        warnings.push(result.warning)
      } else {
        includedFiles.push(result.file)
      }
    }

    const languages = Array.isArray(project.languages)
      ? project.languages
          .filter((language) => typeof language === 'string')
          .slice(0, 32)
          .map((language) =>
            sanitizeMetadata(language, 64, warnings),
          )
      : []
    if (
      Array.isArray(project.languages) &&
      project.languages.length > languages.length
    ) {
      warnings.push(
        'Project language metadata was truncated.',
      )
    }

    let context = {
      projectId: validated.projectId,
      projectRootIdentity,
      projectName,
      projectDescription,
      projectType: sanitizeMetadata(
        typeof project.projectType === 'string'
          ? project.projectType
          : 'unknown',
        64,
        warnings,
      ),
      framework: sanitizeMetadata(
        typeof project.framework === 'string'
          ? project.framework
          : 'unknown',
        64,
        warnings,
      ),
      languages,
      tasks,
      memory,
      messages,
      includedFiles,
      omissions: [],
    }
    context = enforceTotalContextLimit(
      context,
      limits.maxTotalContextBytes,
      warnings,
    )

    const capturedAt = new Date().toISOString()
    const contextId = crypto.randomUUID()
    const snapshot = {
      contextId,
      projectId: validated.projectId,
      capturedAt,
      contextVersion: CONTEXT_VERSION,
      context,
      warnings: [...new Set(warnings)],
    }
    const contextHash = calculateSnapshotHash(snapshot)
    const completeSnapshot = deepFreeze({
      ...snapshot,
      contextHash,
    })
    verifyProjectContextSnapshot(completeSnapshot)
    return completeSnapshot
  }

  return Object.freeze({
    assemble,
  })
}

module.exports = {
  CONTEXT_VERSION,
  DEFAULT_LIMITS,
  calculateSnapshotHash,
  containsCredentialLikeContent,
  createAIContextService,
  deepFreeze,
  deterministicSnapshotPayload,
  truncateUtf8,
  validateProjectContextRequest: validateRequest,
  verifyProjectContextSnapshot,
}
