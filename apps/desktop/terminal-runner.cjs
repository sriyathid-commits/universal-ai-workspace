const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')

const { isWithinRoot } = require('./project-importer.cjs')

const MAX_OUTPUT_BYTES = 1024 * 1024
const DEFAULT_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 5 * 60_000

const ALLOWED_EXECUTABLES = {
  node: 'node',
  npm: 'npm',
  python: 'python',
  py: 'py',
  git: 'git',
}

const SAFE_NPM_SUBCOMMANDS = new Set([
  'run',
  'run-script',
  'test',
  'start',
  'install',
  'ci',
  'build',
  'version',
  '-v',
  '--version',
])

const SAFE_GIT_SUBCOMMANDS = new Set([
  'branch',
  'rev-parse',
])

const SAFE_GIT_ARGUMENTS = {
  branch: new Set([
    '--show-current',
    '--list',
    '--all',
    '--remotes',
    '--verbose',
    '--no-color',
    '--color',
    '--format',
    '--contains',
    '--merged',
    '--no-merged',
  ]),
  'rev-parse': new Set([
    '--show-toplevel',
    '--git-dir',
    '--is-inside-work-tree',
    '--show-prefix',
    '--show-cdup',
    '--abbrev-ref',
    '--show-object-format',
    '--is-shallow-repository',
    '--is-bare-repository',
    '--short',
    '--verify',
  ]),
}

const ALLOWED_ENVIRONMENT_KEYS = new Set([
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'HOME',
  'TERM',
  'COLORTERM',
  'TZ',
])

function parseCommand(command) {
  if (typeof command !== 'string' || command.trim().length === 0) {
    throw new Error('A command is required.')
  }

  const tokens = []
  let token = ''
  let quote = null
  let escaped = false

  for (const character of command.trim()) {
    if (escaped) {
      token += character
      escaped = false
      continue
    }

    if (character === '\\' && quote !== "'") {
      escaped = true
      continue
    }

    if (quote) {
      if (character === quote) {
        quote = null
      } else {
        token += character
      }
      continue
    }

    if (character === '"' || character === "'") {
      quote = character
      continue
    }

    if (/\s/.test(character)) {
      if (token) {
        tokens.push(token)
        token = ''
      }
      continue
    }

    token += character
  }

  if (escaped) token += '\\'
  if (quote) throw new Error('The command contains an unterminated quote.')
  if (token) tokens.push(token)

  if (tokens.length === 0) {
    throw new Error('A command is required.')
  }

  return tokens
}

function trustedExecutableCandidates(commandName) {
  const normalized = commandName.toLowerCase()

  if (process.platform === 'win32') {
    if (normalized === 'node' || normalized === 'npm') {
      return [
        'C:\\Program Files\\nodejs\\node.exe',
        'C:\\Program Files (x86)\\nodejs\\node.exe',
      ]
    }
    if (normalized === 'git') {
      return [
        'C:\\Program Files\\Git\\cmd\\git.exe',
        'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
      ]
    }
    if (normalized === 'python') {
      return [
        'C:\\Program Files\\Python311\\python.exe',
        'C:\\Program Files\\Python312\\python.exe',
        'C:\\Program Files\\Python313\\python.exe',
      ]
    }
    if (normalized === 'py') {
      return [
        'C:\\Windows\\py.exe',
      ]
    }
  }

  if (normalized === 'node' || normalized === 'npm') {
    return ['/usr/bin/node', '/usr/local/bin/node']
  }
  if (normalized === 'git') {
    return ['/usr/bin/git', '/usr/local/bin/git']
  }
  if (normalized === 'python') {
    return ['/usr/bin/python3', '/usr/local/bin/python3']
  }
  if (normalized === 'py') {
    return ['/usr/bin/python3', '/usr/local/bin/python3']
  }

  return []
}

function findTrustedExecutable(
  commandName,
  candidatesOverride,
  trustedRootOverride,
) {
  const normalized = commandName.toLowerCase()
  const expectedNames =
    normalized === 'node' || normalized === 'npm'
      ? new Set(['node.exe', 'node'])
      : normalized === 'git'
        ? new Set(['git.exe', 'git'])
        : normalized === 'py'
          ? new Set(['py.exe', 'py'])
          : new Set(['python.exe', 'python3', 'python'])
  const candidates =
    candidatesOverride ?? trustedExecutableCandidates(normalized)
  const trustedRoot =
    trustedRootOverride ??
    (process.platform === 'win32'
      ? normalized === 'node' || normalized === 'npm'
        ? 'C:\\Program Files\\nodejs'
        : normalized === 'git'
          ? 'C:\\Program Files\\Git'
          : normalized === 'py'
            ? 'C:\\Windows'
            : 'C:\\Program Files'
      : '/usr')

  for (const candidate of candidates) {
    try {
      const canonical = fs.realpathSync(candidate)
      if (
        fs.statSync(canonical).isFile() &&
        expectedNames.has(path.basename(canonical).toLowerCase()) &&
        isWithinRoot(trustedRoot, canonical)
      ) {
        return canonical
      }
    } catch {
      // Continue to the next trusted candidate.
    }
  }

  throw new Error(
    `A trusted ${commandName} executable could not be found.`,
  )
}

function findNpmCli(candidatesOverride) {
  const candidates =
    candidatesOverride ??
    (process.platform === 'win32'
      ? [
          'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
          'C:\\Program Files (x86)\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
        ]
      : [
          '/usr/local/lib/node_modules/npm/bin/npm-cli.js',
          '/usr/lib/node_modules/npm/bin/npm-cli.js',
        ])

  for (const candidate of candidates) {
    try {
      const canonical = fs.realpathSync(candidate)
      if (
        fs.statSync(canonical).isFile() &&
        isWithinRoot(
          process.platform === 'win32'
            ? 'C:\\Program Files\\nodejs'
            : '/usr',
          canonical,
        )
      ) {
        return canonical
      }
    } catch {
      // Continue to the next trusted candidate.
    }
  }

  throw new Error('A trusted npm CLI could not be found.')
}

function findTrustedScriptShell(candidatesOverride) {
  const candidates =
    candidatesOverride ??
    (process.platform === 'win32'
      ? [
          'C:\\Windows\\System32\\cmd.exe',
          'C:\\Windows\\Sysnative\\cmd.exe',
        ]
      : ['/bin/sh', '/usr/bin/sh', '/bin/bash', '/usr/bin/bash'])
  const expectedNames =
    process.platform === 'win32'
      ? new Set(['cmd.exe'])
      : new Set(['sh', 'bash', 'dash'])
  const trustedRoots =
    process.platform === 'win32'
      ? ['C:\\Windows']
      : ['/usr', '/bin']

  for (const candidate of candidates) {
    try {
      const canonical = fs.realpathSync(candidate)
      if (
        fs.statSync(canonical).isFile() &&
        expectedNames.has(path.basename(canonical).toLowerCase()) &&
        trustedRoots.some((root) => isWithinRoot(root, canonical))
      ) {
        return canonical
      }
    } catch {
      // Continue to the next trusted candidate.
    }
  }

  throw new Error('A trusted project-script shell could not be found.')
}

function requiresProjectApproval(command) {
  const tokens = parseCommand(command)
  const commandName = tokens[0].toLowerCase()
  const args = tokens.slice(1)

  if (
    commandName === 'node' ||
    commandName === 'python' ||
    commandName === 'py'
  ) {
    return !(
      args.length === 1 &&
      (args[0] === '--version' ||
        args[0] === '-v' ||
        args[0] === '-V')
    )
  }

  if (commandName === 'npm') {
    const subcommand = args[0]?.toLowerCase()
    return (
      subcommand === 'run' ||
      subcommand === 'run-script' ||
      subcommand === 'test' ||
      subcommand === 'build' ||
      subcommand === 'start'
    )
  }

  return false
}

function validateProjectRelativePath(projectRoot, candidatePath) {
  if (
    typeof candidatePath !== 'string' ||
    candidatePath.length === 0 ||
    path.isAbsolute(candidatePath) ||
    path.posix.isAbsolute(candidatePath) ||
    path.win32.isAbsolute(candidatePath)
  ) {
    throw new Error('A project script path must be relative.')
  }

  const normalized = candidatePath.replace(/\\/g, '/')
  const segments = normalized.split('/')
  if (
    segments.some(
      (segment) =>
        segment === '' ||
        segment === '.' ||
        segment === '..' ||
        segment.includes(':'),
    )
  ) {
    throw new Error('A project script path is invalid.')
  }

  const canonicalRoot = validateCwd(projectRoot, projectRoot)
  const fullPath = path.resolve(canonicalRoot, ...segments)
  if (!isWithinRoot(canonicalRoot, fullPath)) {
    throw new Error('A project script path escapes the project root.')
  }

  let stat
  try {
    stat = fs.lstatSync(fullPath)
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('The project script was not found.')
    }
    throw error
  }

  if (stat.isSymbolicLink()) {
    throw new Error('Symbolic links cannot be executed.')
  }
  if (!stat.isFile()) {
    throw new Error('The project script path is not a file.')
  }

  const canonicalPath = fs.realpathSync(fullPath)
  if (!isWithinRoot(canonicalRoot, canonicalPath)) {
    throw new Error('A project script path escapes the project root.')
  }

  return canonicalPath
}

function validateInterpreterArguments(commandName, args, projectRoot) {
  if (
    args.length === 1 &&
    (args[0] === '--version' ||
      args[0] === '-v' ||
      args[0] === '-V')
  ) {
    return
  }

  let index = 0
  if (args[index] === '--') index += 1

  const scriptPath = args[index]
  if (
    typeof scriptPath !== 'string' ||
    scriptPath.length === 0 ||
    scriptPath.startsWith('-')
  ) {
    throw new Error(
      `${commandName} only supports a project script file or version.`,
    )
  }

  validateProjectRelativePath(projectRoot, scriptPath)
}

function validateNpmArguments(args) {
  const subcommand = args[0]?.toLowerCase()
  if (!subcommand || !SAFE_NPM_SUBCOMMANDS.has(subcommand)) {
    throw new Error('This npm subcommand is not allowed.')
  }

  const dangerousArguments = [
    'exec',
    'x',
    '--call',
    '--shell',
    '--command',
    '--script-shell',
    '--node-options',
    '--prefix',
    '--cache',
    '--userconfig',
    '--globalconfig',
    '--workspace',
    '--workspaces',
    '--global',
    '-g',
    '-c',
  ]

  if (
    args.some((arg) =>
      dangerousArguments.some(
        (dangerous) =>
          arg === dangerous ||
          arg.startsWith(`${dangerous}=`) ||
          arg.startsWith(`${dangerous}:`),
      ),
    )
  ) {
    throw new Error('This npm argument is not allowed.')
  }
}

function prepareNpmArguments(
  args,
  approved,
  suppressLifecycleScripts = false,
  projectRoot,
) {
  const subcommand = args[0]?.toLowerCase()
  if (
    suppressLifecycleScripts &&
    (subcommand !== 'run' ||
      args.length !== 2 ||
      (args[1] !== 'build' && args[1] !== 'test'))
  ) {
    throw new Error(
      'Lifecycle suppression is only available for the fixed build and test operations.',
    )
  }

  if (subcommand === 'install' || subcommand === 'ci') {
    const normalized = args.map((arg) => arg.toLowerCase())
    if (
      normalized.includes('--ignore-scripts=false') ||
      normalized.includes('--foreground-scripts') ||
      normalized.includes('--script-shell') ||
      normalized.includes('--node-options')
    ) {
      throw new Error('This npm argument is not allowed.')
    }

    if (!normalized.includes('--ignore-scripts')) {
      return [...args, '--ignore-scripts']
    }
    return args
  }

  if (
    subcommand === 'run' ||
    subcommand === 'run-script' ||
    subcommand === 'test' ||
    subcommand === 'build' ||
    subcommand === 'start'
  ) {
    if (approved !== true) {
      throw new Error(
        'Project-defined scripts require explicit user approval.',
      )
    }
    if (suppressLifecycleScripts) {
      return [
        '--ignore-scripts',
        `--script-shell=${findTrustedScriptShell()}`,
        '--node-options=',
        '--onload-script=',
        `--prefix=${validateCwd('.', projectRoot)}`,
        '--workspaces=false',
        ...args,
      ]
    }
  }

  return args
}

function validateGitArguments(args) {
  const subcommand = args[0]?.toLowerCase()
  if (!subcommand || !SAFE_GIT_SUBCOMMANDS.has(subcommand)) {
    throw new Error('This git subcommand is not allowed.')
  }

  const allowedArguments = SAFE_GIT_ARGUMENTS[subcommand]
  for (const arg of args.slice(1)) {
    if (
      arg.startsWith('-') &&
      !allowedArguments.has(arg) &&
      !arg.startsWith('--format=') &&
      !arg.startsWith('--contains=') &&
      !arg.startsWith('--merged=') &&
      !arg.startsWith('--no-merged=') &&
      !arg.startsWith('--short=') &&
      !arg.startsWith('--abbrev-ref=')
    ) {
      throw new Error('This git argument is not allowed.')
    }
  }
}

function validateArguments(commandName, args, projectRoot, approved) {
  const normalized = commandName.toLowerCase()

  if (
    normalized === 'node' ||
    normalized === 'python' ||
    normalized === 'py'
  ) {
    if (approved !== true) {
      throw new Error(
        'Project-defined interpreter scripts require explicit user approval.',
      )
    }
    validateInterpreterArguments(normalized, args, projectRoot)
    return
  }

  if (normalized === 'npm') {
    validateNpmArguments(args)
    prepareNpmArguments(args, approved)
    return
  }

  if (normalized === 'git') {
    validateGitArguments(args)
    return
  }

  throw new Error(`Command "${commandName}" is not supported.`)
}

function prepareGitArguments(args) {
  const hooksPath = fs.mkdtempSync(
    path.join(os.tmpdir(), 'universal-ai-git-hooks-'),
  )
  const gitArgs = [
    '-c',
    `core.hooksPath=${hooksPath}`,
    '-c',
    'core.fsmonitor=false',
    '-c',
    'diff.external=',
    '-c',
    'core.pager=cat',
    '-c',
    'core.editor=true',
    '-c',
    'credential.helper=',
    '-c',
    'core.sshCommand=ssh',
    ...args,
  ]

  return {
    args: gitArgs,
    cleanup: () =>
      fs.rmSync(hooksPath, {
        recursive: true,
        force: true,
      }),
  }
}

function prepareCommandArguments(
  commandName,
  args,
  projectRoot,
  approved,
  suppressNpmLifecycleScripts = false,
) {
  const normalized = commandName.toLowerCase()
  if (suppressNpmLifecycleScripts && normalized !== 'npm') {
    throw new Error(
      'Lifecycle suppression is only supported for npm build and test operations.',
    )
  }
  validateArguments(normalized, args, projectRoot, approved)

  if (normalized === 'npm') {
    return {
      args: [
        findNpmCli(),
        ...prepareNpmArguments(
          args,
          approved,
          suppressNpmLifecycleScripts,
          projectRoot,
        ),
      ],
      cleanup: () => {},
    }
  }

  if (normalized === 'git') {
    return prepareGitArguments(args)
  }

  return {
    args,
    cleanup: () => {},
  }
}

function resolveExecutable(commandName) {
  const normalized = commandName.toLowerCase()
  if (!ALLOWED_EXECUTABLES[normalized]) {
    throw new Error(
      `Command "${commandName}" is not allowed. Allowed commands: ${Object.keys(
        ALLOWED_EXECUTABLES,
      ).join(', ')}`,
    )
  }
  return findTrustedExecutable(normalized)
}

function validateTimeout(timeoutMs) {
  if (timeoutMs === undefined) return DEFAULT_TIMEOUT_MS
  if (
    typeof timeoutMs !== 'number' ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > MAX_TIMEOUT_MS
  ) {
    throw new Error('The command timeout is invalid.')
  }
  return timeoutMs
}

function validateCwd(cwd, projectRoot) {
  if (typeof cwd !== 'string' || cwd.length === 0) {
    throw new Error('A project working directory is required.')
  }
  if (typeof projectRoot !== 'string' || projectRoot.length === 0) {
    throw new Error('A project root directory is required.')
  }

  const resolvedRoot = path.resolve(projectRoot)
  let rootStat
  try {
    rootStat = fs.lstatSync(resolvedRoot)
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('The project root directory was not found.')
    }
    throw error
  }

  if (rootStat.isSymbolicLink()) {
    throw new Error('The project root cannot be a symbolic link or junction.')
  }
  if (!rootStat.isDirectory()) {
    throw new Error('The project root is not a directory.')
  }

  const canonicalRoot = fs.realpathSync(resolvedRoot)
  const resolvedCwd = path.isAbsolute(cwd)
    ? path.resolve(cwd)
    : path.resolve(canonicalRoot, cwd)
  if (!isWithinRoot(canonicalRoot, resolvedCwd)) {
    throw new Error('The working directory escapes the project root.')
  }

  let cwdStat
  try {
    cwdStat = fs.lstatSync(resolvedCwd)
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('The working directory was not found.')
    }
    throw error
  }

  if (cwdStat.isSymbolicLink()) {
    throw new Error('The working directory cannot be a symbolic link or junction.')
  }
  if (!cwdStat.isDirectory()) {
    throw new Error('The working directory is not a directory.')
  }

  const canonicalCwd = fs.realpathSync(resolvedCwd)
  if (!isWithinRoot(canonicalRoot, canonicalCwd)) {
    throw new Error('The working directory escapes the project root.')
  }

  return canonicalCwd
}

function sanitizeEnvironment(environment = process.env, cwd) {
  const sanitized = {}

  for (const [key, value] of Object.entries(environment)) {
    if (
      typeof value === 'string' &&
      ALLOWED_ENVIRONMENT_KEYS.has(key.toUpperCase())
    ) {
      sanitized[key] = value
    }
  }

  sanitized.NO_COLOR = '1'
  sanitized.FORCE_COLOR = '0'
  sanitized.GIT_CONFIG_NOSYSTEM = '1'
  sanitized.GIT_CONFIG_GLOBAL =
    process.platform === 'win32' ? 'NUL' : '/dev/null'
  sanitized.GIT_TERMINAL_PROMPT = '0'
  sanitized.GIT_PAGER = 'cat'
  sanitized.GIT_EDITOR = 'true'
  sanitized.GIT_EXTERNAL = ''
  sanitized.GIT_OPTIONAL_LOCKS = '0'
  if (cwd) {
    sanitized.PWD = cwd
    sanitized.PATH =
      process.platform === 'win32'
        ? [
            'C:\\Program Files\\nodejs',
            'C:\\Windows\\System32',
            'C:\\Windows',
          ].join(path.delimiter)
        : [
            '/usr/bin',
            '/bin',
          ].join(path.delimiter)
  }
  return sanitized
}

function findTrustedTaskkillExecutable(candidatesOverride) {
  const candidates =
    candidatesOverride ?? [
      'C:\\Windows\\System32\\taskkill.exe',
      'C:\\Windows\\Sysnative\\taskkill.exe',
    ]

  for (const candidate of candidates) {
    try {
      const canonical = fs.realpathSync(candidate)
      if (
        fs.statSync(canonical).isFile() &&
        path.basename(canonical).toLowerCase() === 'taskkill.exe' &&
        isWithinRoot('C:\\Windows', canonical)
      ) {
        return canonical
      }
    } catch {
      // Continue to the next trusted candidate.
    }
  }

  throw new Error('A trusted taskkill executable could not be found.')
}

function terminateProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return
  }

  if (process.platform === 'win32') {
    const taskkillExecutable = findTrustedTaskkillExecutable()
    const taskkillProcess = spawn(
      taskkillExecutable,
      ['/PID', String(child.pid), '/T', '/F'],
      {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      },
    )
    taskkillProcess.on('error', () => {
      child.kill('SIGTERM')
    })
    return
  }

  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
}

function runCommand(options) {
  const tokens = parseCommand(options.command)
  const executable = resolveExecutable(tokens[0])
  const prepared = prepareCommandArguments(
    tokens[0],
    tokens.slice(1),
    options.projectRoot,
    options.approved,
    options.suppressNpmLifecycleScripts === true,
  )
  const args = prepared.args
  const cwd = validateCwd(options.cwd, options.projectRoot)
  const timeoutMs = validateTimeout(options.timeoutMs)
  const runId = options.runId ?? randomUUID()
  const outputLimit = options.outputLimit ?? MAX_OUTPUT_BYTES

  if (
    typeof outputLimit !== 'number' ||
    !Number.isFinite(outputLimit) ||
    outputLimit <= 0 ||
    outputLimit > MAX_OUTPUT_BYTES
  ) {
    throw new Error('The command output limit is invalid.')
  }

  let child
  try {
    child = spawn(executable, args, {
      cwd,
      env: sanitizeEnvironment(process.env, cwd),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
  } catch (error) {
    prepared.cleanup()
    throw error
  }

  let outputBytes = 0
  let timedOut = false
  let cancelled = false
  let settled = false

  const emit = (event) => {
    options.onEvent?.({ runId, ...event })
  }

  const appendOutput = (stream, chunk) => {
    if (outputBytes >= outputLimit) return

    const remaining = outputLimit - outputBytes
    const selected =
      chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
    outputBytes += selected.length
    emit({
      type: 'output',
      stream,
      text: selected.toString('utf8'),
      truncated: selected.length < chunk.length,
    })

    if (selected.length < chunk.length) {
      emit({
        type: 'output-limit',
        message: 'Command output limit reached.',
      })
    }
  }

  child.stdout.on('data', (chunk) => appendOutput('stdout', chunk))
  child.stderr.on('data', (chunk) => appendOutput('stderr', chunk))

  const timeout = setTimeout(() => {
    timedOut = true
    terminateProcess(child)
  }, timeoutMs)

  const settle = (event) => {
    if (settled) return
    settled = true
    clearTimeout(timeout)
    prepared.cleanup()
    emit(event)
  }

  child.once('error', (error) => {
    settle({
      type: 'error',
      message: error.message,
    })
  })

  child.once('close', (code, signal) => {
    if (cancelled) {
      settle({
        type: 'cancelled',
        message: 'Command cancelled.',
      })
      return
    }
    if (timedOut) {
      settle({
        type: 'timeout',
        message: 'Command timed out.',
      })
      return
    }
    settle({
      type: 'exit',
      code,
      signal,
    })
  })

  return {
    runId,
    child,
    cancel: () => {
      cancelled = true
      terminateProcess(child)
    },
  }
}

module.exports = {
  ALLOWED_EXECUTABLES,
  DEFAULT_TIMEOUT_MS,
  MAX_OUTPUT_BYTES,
  parseCommand,
  findTrustedExecutable,
  findNpmCli,
  findTrustedScriptShell,
  findTrustedTaskkillExecutable,
  requiresProjectApproval,
  prepareCommandArguments,
  resolveExecutable,
  runCommand,
  sanitizeEnvironment,
  terminateProcess,
  validateArguments,
  validateCwd,
}
