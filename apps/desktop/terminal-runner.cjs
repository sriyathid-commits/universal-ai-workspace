const path = require('node:path')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')

const MAX_OUTPUT_BYTES = 1024 * 1024
const DEFAULT_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 5 * 60_000

const ALLOWED_EXECUTABLES = {
  node: process.execPath,
  npm: process.platform === 'win32' ? 'npm.cmd' : 'npm',
  npx: process.platform === 'win32' ? 'npx.cmd' : 'npx',
  python: process.platform === 'win32' ? 'python.exe' : 'python3',
  py: process.platform === 'win32' ? 'py.exe' : 'python3',
  git: process.platform === 'win32' ? 'git.exe' : 'git',
}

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

function resolveExecutable(commandName) {
  const normalized = commandName.toLowerCase()
  const executable = ALLOWED_EXECUTABLES[normalized]
  if (!executable) {
    throw new Error(
      `Command "${commandName}" is not allowed. Allowed commands: ${Object.keys(
        ALLOWED_EXECUTABLES,
      ).join(', ')}`,
    )
  }
  return executable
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

function validateCwd(cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) {
    throw new Error('A project working directory is required.')
  }
  return path.resolve(cwd)
}

function sanitizeEnvironment(environment = process.env) {
  const sanitized = {}

  for (const [key, value] of Object.entries(environment)) {
    if (
      typeof value === 'string' &&
      !key.toUpperCase().includes('SECRET') &&
      !key.toUpperCase().includes('TOKEN') &&
      !key.toUpperCase().includes('PASSWORD') &&
      !key.toUpperCase().includes('API_KEY')
    ) {
      sanitized[key] = value
    }
  }

  sanitized.NO_COLOR = '1'
  sanitized.FORCE_COLOR = '0'
  return sanitized
}

function terminateProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return
  }

  if (process.platform === 'win32') {
    const taskkill = spawn(
      'taskkill.exe',
      ['/PID', String(child.pid), '/T', '/F'],
      {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      },
    )
    taskkill.on('error', () => {
      child.kill('SIGTERM')
    })
    return
  }

  child.kill('SIGTERM')
}

function runCommand(options) {
  const tokens = parseCommand(options.command)
  const executable = resolveExecutable(tokens[0])
  const args = tokens.slice(1)
  const cwd = validateCwd(options.cwd)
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

  const child = spawn(executable, args, {
    cwd,
    env: sanitizeEnvironment(),
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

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
  resolveExecutable,
  runCommand,
  sanitizeEnvironment,
  terminateProcess,
}
