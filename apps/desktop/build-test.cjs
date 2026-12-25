const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

const { isWithinRoot } = require('./project-importer.cjs')
const { validateCwd } = require('./terminal-runner.cjs')

const MAX_PACKAGE_JSON_BYTES = 256 * 1024
const MAX_SCRIPT_BYTES = 4 * 1024
const MAX_CACHED_DISCOVERIES = 64
const BUILD_TEST_TIMEOUT_MS = 5 * 60 * 1000
const OPERATIONS = new Set(['build', 'test'])
const OPERATION_LABELS = {
  build: 'Build',
  test: 'Test',
}

class BuildTestManifestError extends Error {}

function assertRequest(request, expectedKeys) {
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request)
  ) {
    throw new Error('Build and test request details are invalid.')
  }

  const keys = Object.keys(request)
  if (
    keys.length !== expectedKeys.length ||
    keys.some((key) => !expectedKeys.includes(key))
  ) {
    throw new Error('Build and test request contains unsupported fields.')
  }
}

function validateProjectId(projectId) {
  if (
    typeof projectId !== 'string' ||
    projectId.trim().length === 0 ||
    projectId.length > 128
  ) {
    throw new Error('A valid project ID is required.')
  }
}

function validateOperation(operation) {
  if (typeof operation !== 'string' || !OPERATIONS.has(operation)) {
    throw new Error('This build or test operation is not supported.')
  }
}

function fileIdentity(stat) {
  return `${stat.dev}:${stat.ino}`
}

function sameFileIdentity(left, right) {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size
  )
}

function readPackageJson(canonicalRoot) {
  const manifestPath = path.resolve(canonicalRoot, 'package.json')
  if (!isWithinRoot(canonicalRoot, manifestPath)) {
    throw new BuildTestManifestError(
      'The package manifest path is unsafe.',
    )
  }

  let initialStat
  try {
    initialStat = fs.lstatSync(manifestPath, { bigint: true })
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { found: false }
    }
    throw error
  }

  if (initialStat.isSymbolicLink()) {
    throw new BuildTestManifestError(
      'A symbolic-link package manifest is not supported.',
    )
  }
  if (!initialStat.isFile()) {
    throw new BuildTestManifestError(
      'The package manifest is not a regular file.',
    )
  }
  if (initialStat.size > BigInt(MAX_PACKAGE_JSON_BYTES)) {
    throw new BuildTestManifestError(
      'The package manifest exceeds the supported size limit.',
    )
  }

  let canonicalManifest
  try {
    canonicalManifest = fs.realpathSync(manifestPath)
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new BuildTestManifestError(
        'The package manifest changed while it was being inspected.',
      )
    }
    throw error
  }
  if (!isWithinRoot(canonicalRoot, canonicalManifest)) {
    throw new BuildTestManifestError(
      'The package manifest escapes the project root.',
    )
  }

  const flags =
    fs.constants.O_RDONLY |
    (typeof fs.constants.O_NOFOLLOW === 'number'
      ? fs.constants.O_NOFOLLOW
      : 0)
  const descriptor = fs.openSync(canonicalManifest, flags)

  try {
    const openedStat = fs.fstatSync(descriptor, { bigint: true })
    if (!openedStat.isFile()) {
      throw new BuildTestManifestError(
        'The package manifest is not a regular file.',
      )
    }
    if (openedStat.size > BigInt(MAX_PACKAGE_JSON_BYTES)) {
      throw new BuildTestManifestError(
        'The package manifest exceeds the supported size limit.',
      )
    }

    const buffer = Buffer.alloc(MAX_PACKAGE_JSON_BYTES + 1)
    let bytesRead = 0
    while (bytesRead < buffer.length) {
      const count = fs.readSync(
        descriptor,
        buffer,
        bytesRead,
        buffer.length - bytesRead,
        bytesRead,
      )
      if (count === 0) break
      bytesRead += count
    }
    if (bytesRead > MAX_PACKAGE_JSON_BYTES) {
      throw new BuildTestManifestError(
        'The package manifest exceeds the supported size limit.',
      )
    }

    const finalStat = fs.lstatSync(manifestPath, { bigint: true })
    if (
      finalStat.isSymbolicLink() ||
      !finalStat.isFile() ||
      !sameFileIdentity(openedStat, finalStat) ||
      fs.realpathSync(manifestPath) !== canonicalManifest
    ) {
      throw new BuildTestManifestError(
        'The package manifest changed while it was being inspected.',
      )
    }

    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(
        buffer.subarray(0, bytesRead),
      )
    } catch {
      throw new BuildTestManifestError(
        'The package manifest is not valid UTF-8.',
      )
    }

    let manifest
    try {
      manifest = JSON.parse(text)
    } catch {
      throw new BuildTestManifestError(
        'The package manifest contains invalid JSON.',
      )
    }

    if (
      typeof manifest !== 'object' ||
      manifest === null ||
      Array.isArray(manifest)
    ) {
      throw new BuildTestManifestError(
        'The package manifest must contain a JSON object.',
      )
    }

    return {
      found: true,
      manifest,
      hash: createHash('sha256')
        .update(buffer.subarray(0, bytesRead))
        .digest('hex'),
    }
  } finally {
    fs.closeSync(descriptor)
  }
}

function readProjectSnapshot(project) {
  if (!project || typeof project.rootPath !== 'string') {
    throw new Error('The project root was not found.')
  }

  const canonicalRoot = validateCwd('.', project.rootPath)
  const rootStat = fs.statSync(canonicalRoot, { bigint: true })
  if (!rootStat.isDirectory()) {
    throw new Error('The project root is not a directory.')
  }

  const packageJson = readPackageJson(canonicalRoot)
  const finalCanonicalRoot = validateCwd('.', project.rootPath)
  const finalRootStat = fs.statSync(finalCanonicalRoot, { bigint: true })
  if (
    finalCanonicalRoot !== canonicalRoot ||
    fileIdentity(finalRootStat) !== fileIdentity(rootStat)
  ) {
    throw new Error('The project root changed while it was being inspected.')
  }
  let scripts = {}
  const scriptReasons = {}
  if (packageJson.found) {
    const sourceScripts = packageJson.manifest.scripts
    if (
      sourceScripts !== undefined &&
      (typeof sourceScripts !== 'object' ||
        sourceScripts === null ||
        Array.isArray(sourceScripts))
    ) {
      throw new BuildTestManifestError(
        'The package scripts field must be a JSON object.',
      )
    }

    for (const operation of OPERATIONS) {
      const script = Object.hasOwn(sourceScripts ?? {}, operation)
        ? sourceScripts[operation]
        : undefined
      if (
        typeof script === 'string' &&
        script.trim().length > 0
      ) {
        if (Buffer.byteLength(script, 'utf8') > MAX_SCRIPT_BYTES) {
          scriptReasons[operation] =
            `The package.json scripts.${operation} definition exceeds the supported size limit.`
        } else {
          scripts = { ...scripts, [operation]: script }
        }
      }
    }
  }

  return {
    projectRoot: path.resolve(project.rootPath),
    canonicalRoot,
    rootIdentity: fileIdentity(rootStat),
    manifestHash: packageJson.found ? packageJson.hash : null,
    manifestFound: packageJson.found,
    scripts,
    scriptReasons,
  }
}

function sameSnapshot(left, right) {
  return (
    left.projectRoot === right.projectRoot &&
    left.canonicalRoot === right.canonicalRoot &&
    left.rootIdentity === right.rootIdentity &&
    left.manifestHash === right.manifestHash &&
    left.manifestFound === right.manifestFound
  )
}

function unavailableOperations(reason) {
  return {
    supported: false,
    reason,
    operations: {
      build: {
        available: false,
        reason,
      },
      test: {
        available: false,
        reason,
      },
    },
  }
}

function getAvailability(snapshot) {
  if (!snapshot.manifestFound) {
    return unavailableOperations(
      'A package.json manifest was not found; Node/npm build and test operations are unavailable.',
    )
  }

  const operations = {}
  for (const operation of OPERATIONS) {
    const available = typeof snapshot.scripts[operation] === 'string'
    operations[operation] = available
      ? { available: true, script: operation }
      : {
          available: false,
          reason:
            snapshot.scriptReasons[operation] ??
            `The package.json scripts.${operation} script is not defined.`,
        }
  }

  return {
    supported: true,
    operations,
  }
}

function safeDialogText(value, limit = 1200) {
  let cleaned = ''
  for (const character of String(value)) {
    const codePoint = character.codePointAt(0)
    cleaned +=
      codePoint <= 0x1f ||
      codePoint === 0x7f ||
      codePoint === 0x2028 ||
      codePoint === 0x2029
        ? ' '
        : character
  }
  const sanitized = cleaned
    .replace(/\s+/g, ' ')
    .trim()
  return sanitized.length > limit
    ? `${sanitized.slice(0, limit)}...`
    : sanitized
}

function sameRootPath(left, right) {
  return (
    typeof left === 'string' &&
    typeof right === 'string' &&
    path.resolve(left) === path.resolve(right)
  )
}

function createBuildTestService({
  projects,
  terminalManager,
  showApproval,
}) {
  const discoveries = new Map()
  const pendingApprovals = new Map()

  function cancelProject(projectId) {
    for (const approval of pendingApprovals.get(projectId) ?? []) {
      approval.cancelled = true
    }
  }

  function cancelAll() {
    for (const approvals of pendingApprovals.values()) {
      for (const approval of approvals) {
        approval.cancelled = true
      }
    }
  }

  function addPendingApproval(projectId) {
    const approval = { cancelled: false }
    const approvals = pendingApprovals.get(projectId) ?? new Set()
    approvals.add(approval)
    pendingApprovals.set(projectId, approvals)
    return approval
  }

  function removePendingApproval(projectId, approval) {
    const approvals = pendingApprovals.get(projectId)
    approvals?.delete(approval)
    if (approvals?.size === 0) {
      pendingApprovals.delete(projectId)
    }
  }

  function remember(projectId, snapshot) {
    discoveries.delete(projectId)
    discoveries.set(projectId, snapshot)
    while (discoveries.size > MAX_CACHED_DISCOVERIES) {
      discoveries.delete(discoveries.keys().next().value)
    }
  }

  function forget(projectId) {
    discoveries.delete(projectId)
  }

  async function discover(request) {
    assertRequest(request, ['projectId'])
    validateProjectId(request.projectId)

    const project = await projects.getById(request.projectId)
    if (!project) throw new Error('The project was not found.')

    let snapshot
    try {
      snapshot = readProjectSnapshot(project)
    } catch (error) {
      if (!(error instanceof BuildTestManifestError)) throw error
      forget(request.projectId)
      return unavailableOperations(error.message)
    }

    remember(request.projectId, snapshot)
    return getAvailability(snapshot)
  }

  async function run(request) {
    assertRequest(request, ['projectId', 'operation'])
    validateProjectId(request.projectId)
    validateOperation(request.operation)

    const approvedSnapshot = discoveries.get(request.projectId)
    if (!approvedSnapshot) {
      throw new Error(
        'Build and test options must be refreshed before execution.',
      )
    }

    const project = await projects.getById(request.projectId)
    if (!project) {
      forget(request.projectId)
      throw new Error('The project was not found.')
    }

    let initialSnapshot
    try {
      initialSnapshot = readProjectSnapshot(project)
    } catch (error) {
      forget(request.projectId)
      throw error
    }
    if (!sameSnapshot(approvedSnapshot, initialSnapshot)) {
      forget(request.projectId)
      throw new Error(
        'The project root or package.json changed after discovery. Refresh build and test options before continuing.',
      )
    }

    const script = approvedSnapshot.scripts[request.operation]
    if (typeof script !== 'string') {
      throw new Error(
        `The package.json scripts.${request.operation} script is unavailable.`,
      )
    }

    const approval = addPendingApproval(request.projectId)
    let response
    try {
      response = await showApproval({
        type: 'warning',
        buttons: ['Cancel', `Run approved ${request.operation}`],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: `Approve project ${request.operation}`,
        message: `Run the project ${request.operation} script?`,
        detail: [
          `Project: ${safeDialogText(project.name || request.projectId)}`,
          `Operation: ${OPERATION_LABELS[request.operation]}`,
          `Script: npm run ${request.operation}`,
          `Script definition: ${safeDialogText(script)}`,
          `Project root: ${safeDialogText(approvedSnapshot.canonicalRoot)}`,
          'This runs untrusted project code with your operating-system permissions. It is not a sandbox.',
        ].join('\n'),
      })
    } finally {
      removePendingApproval(request.projectId, approval)
    }

    if (approval.cancelled) {
      return { cancelled: true, reason: 'project-changed' }
    }
    if (response.response !== 1) {
      return { cancelled: true, reason: 'approval-declined' }
    }

    const currentProject = await projects.getById(request.projectId)
    if (
      !currentProject ||
      !sameRootPath(project.rootPath, currentProject.rootPath) ||
      path.resolve(project.rootPath) !== approvedSnapshot.projectRoot
    ) {
      forget(request.projectId)
      throw new Error(
        'The project root changed during approval. The operation was not started.',
      )
    }

    let finalSnapshot
    try {
      finalSnapshot = readProjectSnapshot(currentProject)
    } catch (error) {
      forget(request.projectId)
      throw error
    }
    if (!sameSnapshot(approvedSnapshot, finalSnapshot)) {
      forget(request.projectId)
      throw new Error(
        'The project root or package.json changed during approval. The operation was not started.',
      )
    }

    const runId = randomUUID()
    terminalManager.start({
      runId,
      projectId: request.projectId,
      command: `npm run ${request.operation}`,
      projectRoot: finalSnapshot.canonicalRoot,
      cwd: '.',
      timeoutMs: BUILD_TEST_TIMEOUT_MS,
      approved: true,
      suppressNpmLifecycleScripts: true,
    })

    return { runId, cancelled: false }
  }

  return { cancelAll, cancelProject, discover, run }
}

function createBuildTestIpcHandlers({ authorize, service }) {
  return {
    discover: async (event, request) => {
      authorize(event)
      return service.discover(request)
    },
    run: async (event, request) => {
      authorize(event)
      return service.run(request)
    },
  }
}

module.exports = {
  BUILD_TEST_TIMEOUT_MS,
  MAX_PACKAGE_JSON_BYTES,
  createBuildTestIpcHandlers,
  createBuildTestService,
}
