const assert = require('node:assert/strict')
const fsSync = require('node:fs')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  parseCommand,
  prepareCommandArguments,
  resolveExecutable,
  findTrustedExecutable,
  findNpmCli,
  findTrustedScriptShell,
  findTrustedTaskkillExecutable,
  requiresProjectApproval,
  runCommand,
  sanitizeEnvironment,
  validateArguments,
  validateCwd,
} = require('../terminal-runner.cjs')

async function temporaryProject(t) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'universal-ai-terminal-'),
  )
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return directory
}

async function write(root, relativePath, content) {
  const filePath = path.join(root, relativePath)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content, 'utf8')
}

function waitForTerminalEvent(events, runId, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const interval = setInterval(() => {
      const event = events.find(
        (candidate) =>
          candidate.runId === runId &&
          ['exit', 'error', 'cancelled', 'timeout'].includes(
            candidate.type,
          ),
      )
      if (event) {
        clearInterval(interval)
        clearTimeout(timeout)
        resolve(event)
      }
    }, 10)
    const timeout = setTimeout(() => {
      clearInterval(interval)
      reject(new Error('The terminal process did not complete in time.'))
    }, timeoutMs)
  })
}

test('parses quoted command arguments', () => {
  assert.deepEqual(
    parseCommand('node script.js "hello world"'),
    ['node', 'script.js', 'hello world'],
  )
})

test('rejects unterminated quotes', () => {
  assert.throws(
    () => parseCommand('node -e "console.log(1)'),
    /unterminated/,
  )
})

test('allows only configured executables', () => {
  assert.equal(path.isAbsolute(resolveExecutable('node')), true)
  assert.equal(path.isAbsolute(resolveExecutable('npm')), true)
  assert.equal(path.isAbsolute(resolveExecutable('python')), true)
  assert.equal(path.isAbsolute(resolveExecutable('py')), true)
  assert.equal(path.isAbsolute(resolveExecutable('git')), true)
  assert.throws(() => resolveExecutable('powershell'), /not allowed/)
  assert.throws(() => resolveExecutable('npx'), /not allowed/)
})

test('fails closed for missing trusted executables', () => {
  assert.throws(
    () => findTrustedExecutable('git', []),
    /could not be found/,
  )
  assert.throws(
    () => findNpmCli([]),
    /could not be found/,
  )
  assert.throws(
    () => findTrustedTaskkillExecutable([]),
    /could not be found/,
  )
})

test('does not resolve executables from project or PATH precedence', async (t) => {
  const root = await temporaryProject(t)
  const originalPath = process.env.PATH
  const marker = path.join(root, 'malicious-executable-ran.txt')

  await write(
    root,
    'git.exe',
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`,
  )
  await write(
    root,
    'npm.cmd',
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`,
  )
  await write(
    root,
    'python.exe',
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`,
  )
  await write(
    root,
    'taskkill.exe',
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`,
  )

  process.env.PATH = root
  try {
    assert.equal(path.isAbsolute(resolveExecutable('git')), true)
    assert.equal(path.isAbsolute(resolveExecutable('npm')), true)
    assert.equal(path.isAbsolute(resolveExecutable('python')), true)
    assert.equal(
      path.isAbsolute(findTrustedTaskkillExecutable()),
      true,
    )
    assert.equal(
      path.dirname(resolveExecutable('git')) === root,
      false,
    )
    assert.equal(
      path.dirname(resolveExecutable('npm')) === root,
      false,
    )
    assert.equal(
      path.dirname(resolveExecutable('python')) === root,
      false,
    )
  } finally {
    process.env.PATH = originalPath
  }

  assert.equal(fsSync.existsSync(marker), false)
})

test('does not execute project or PATH precedence executables', async (t) => {
  const root = await temporaryProject(t)
  const marker = path.join(root, 'malicious-executable-ran.txt')
  const originalPath = process.env.PATH

  await fs.copyFile(
    process.execPath,
    path.join(root, 'git.exe'),
  )
  await write(
    root,
    'branch',
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`,
  )
  await fs.copyFile(
    process.execPath,
    path.join(root, 'npm.cmd'),
  )
  await write(
    root,
    'install',
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`,
  )
  await fs.copyFile(
    process.execPath,
    path.join(root, 'python.exe'),
  )
  await write(
    root,
    'script.py',
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`,
  )

  process.env.PATH = root
  try {
    const commands = [
      'git branch --show-current',
      'npm install --ignore-scripts',
      'python script.py',
    ]

    for (const command of commands) {
      const events = []
      runCommand({
        command,
        projectRoot: root,
        cwd: '.',
        approved: command.startsWith('python'),
        onEvent: (event) => events.push(event),
      })

      await new Promise((resolve) => {
        const interval = setInterval(() => {
          if (
            events.some(
              (event) =>
                event.type === 'exit' ||
                event.type === 'error' ||
                event.type === 'cancelled' ||
                event.type === 'timeout',
            )
          ) {
            clearInterval(interval)
            resolve()
          }
        }, 10)
      })
    }
  } finally {
    process.env.PATH = originalPath
  }

  assert.equal(fsSync.existsSync(marker), false)
})

test('requires explicit approval only for project-defined execution', () => {
  assert.equal(requiresProjectApproval('node script.js'), true)
  assert.equal(requiresProjectApproval('python script.py'), true)
  assert.equal(requiresProjectApproval('node --version'), false)
  assert.equal(requiresProjectApproval('npm install'), false)
  assert.equal(requiresProjectApproval('npm ci'), false)
  assert.equal(requiresProjectApproval('npm run build'), true)
  assert.equal(requiresProjectApproval('npm test'), true)
  assert.equal(requiresProjectApproval('git status --porcelain'), false)
})

test('rejects interpreter code execution and npm exec', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'script.js', 'console.log("safe")')

  assert.throws(
    () => validateArguments('node', ['-e', 'console.log(1)'], root, true),
    /only supports/,
  )
  assert.throws(
    () => validateArguments('python', ['-c', 'print(1)'], root, true),
    /only supports/,
  )
  assert.throws(
    () => validateArguments('npm', ['exec', 'package'], root, false),
    /not allowed/,
  )
  assert.throws(
    () =>
      validateArguments(
        'git',
        ['-c', 'alias.x=!calc', 'status'],
        root,
        false,
      ),
    /not allowed/,
  )
  assert.throws(
    () =>
      validateArguments('git', ['reset', '--hard'], root, false),
    /not allowed/,
  )
  assert.throws(
    () =>
      validateArguments('git', ['push', '--force'], root, false),
    /not allowed/,
  )
  assert.doesNotThrow(() =>
    validateArguments('node', ['script.js'], root, true),
  )
})

test('suppresses npm lifecycle scripts and requires approval', async (t) => {
  const root = await temporaryProject(t)

  const install = prepareCommandArguments(
    'npm',
    ['install'],
    root,
    false,
  )
  assert.equal(install.args.at(-2), 'install')
  assert.equal(install.args.at(-1), '--ignore-scripts')

  const ci = prepareCommandArguments('npm', ['ci'], root, false)
  assert.equal(ci.args.at(-2), 'ci')
  assert.equal(ci.args.at(-1), '--ignore-scripts')
  assert.throws(
    () =>
      prepareCommandArguments('npm', ['run', 'build'], root, false),
    /explicit user approval/,
  )
  const approvedRun = prepareCommandArguments(
    'npm',
    ['run', 'build'],
    root,
    true,
  )
  assert.deepEqual(approvedRun.args.slice(-2), ['run', 'build'])
  assert.throws(
    () =>
      prepareCommandArguments(
        'npm',
        ['install', '--ignore-scripts=false'],
        root,
        false,
      ),
    /not allowed/,
  )
})

test('build and test use fixed npm arguments and trusted executable paths', async (t) => {
  const root = await temporaryProject(t)
  const prepared = prepareCommandArguments(
    'npm',
    ['run', 'build'],
    root,
    true,
    true,
  )

  assert.equal(path.isAbsolute(resolveExecutable('npm')), true)
  assert.equal(prepared.args[0], findNpmCli())
  assert.equal(path.isAbsolute(prepared.args[0]), true)
  assert.deepEqual(prepared.args.slice(-8), [
    '--ignore-scripts',
    `--script-shell=${findTrustedScriptShell()}`,
    '--node-options=',
    '--onload-script=',
    `--prefix=${root}`,
    '--workspaces=false',
    'run',
    'build',
  ])
  assert.throws(
    () =>
      prepareCommandArguments(
        'npm',
        ['run', 'lint'],
        root,
        true,
        true,
      ),
    /fixed build and test operations/,
  )
  assert.throws(
    () =>
      prepareCommandArguments(
        'npm',
        ['install'],
        root,
        true,
        true,
      ),
    /fixed build and test operations/,
  )

  const source = await fs.readFile(
    path.join(__dirname, '..', 'terminal-runner.cjs'),
    'utf8',
  )
  assert.match(source, /spawn\(executable,\s*args,\s*\{[\s\S]*?shell:\s*false/)
})

test('approved npm build and test suppress hooks and project npm config', async (t) => {
  const root = await temporaryProject(t)
  await write(
    root,
    'package.json',
    JSON.stringify({
      scripts: {
        prebuild:
          `node -e "require('fs').writeFileSync('prebuild-marker','ran')"`,
        build:
          `node -e "require('fs').writeFileSync('build-marker','ran')"`,
        pretest:
          `node -e "require('fs').writeFileSync('pretest-marker','ran')"`,
        test:
          `node -e "require('fs').writeFileSync('test-marker','ran')"`,
      },
    }),
  )
  await write(
    root,
    '.npmrc',
    [
      'script-shell=__untrusted_project_shell__',
      'node-options=--require=missing-preload.cjs',
      'onload-script=./npm-onload.cjs',
      'prefix=missing-project',
      'workspaces=true',
    ].join('\n'),
  )
  await write(
    root,
    'npm-onload.cjs',
    `require('fs').writeFileSync('onload-marker', 'ran')`,
  )

  for (const operation of ['build', 'test']) {
    const events = []
    const run = runCommand({
      command: `npm run ${operation}`,
      projectRoot: root,
      cwd: '.',
      approved: true,
      suppressNpmLifecycleScripts: true,
      timeoutMs: 15_000,
      onEvent: (event) => events.push(event),
    })

    const finalEvent = await waitForTerminalEvent(events, run.runId)
    assert.equal(finalEvent.type, 'exit')
    assert.equal(finalEvent.code, 0)
    assert.equal(
      await fs.readFile(path.join(root, `${operation}-marker`), 'utf8'),
      'ran',
    )
    await assert.rejects(
      fs.access(path.join(root, `pre${operation}-marker`)),
      { code: 'ENOENT' },
    )
  }
  await assert.rejects(
    fs.access(path.join(root, 'onload-marker')),
    { code: 'ENOENT' },
  )
})

test('reports timeouts and non-zero process exits', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'hang.js', 'setTimeout(() => {}, 5000)')
  await write(root, 'fail.js', 'process.exitCode = 7')

  const timeoutEvents = []
  const timedRun = runCommand({
    command: 'node hang.js',
    projectRoot: root,
    cwd: '.',
    approved: true,
    timeoutMs: 50,
    onEvent: (event) => timeoutEvents.push(event),
  })
  const timeoutEvent = await waitForTerminalEvent(
    timeoutEvents,
    timedRun.runId,
  )
  assert.equal(timeoutEvent.type, 'timeout')

  const failureEvents = []
  const failedRun = runCommand({
    command: 'node fail.js',
    projectRoot: root,
    cwd: '.',
    approved: true,
    onEvent: (event) => failureEvents.push(event),
  })
  const failureEvent = await waitForTerminalEvent(
    failureEvents,
    failedRun.runId,
  )
  assert.equal(failureEvent.type, 'exit')
  assert.equal(failureEvent.code, 7)
})

test('injects controlled Git hooks and config', async (t) => {
  const root = await temporaryProject(t)
  const prepared = prepareCommandArguments(
    'git',
    ['branch', '--show-current'],
    root,
    false,
  )

  assert.ok(
    prepared.args.some(
      (arg) => arg.startsWith('core.hooksPath='),
    ),
  )
  assert.ok(prepared.args.includes('core.fsmonitor=false'))
  assert.ok(prepared.args.includes('diff.external='))
  assert.ok(prepared.args.includes('credential.helper='))
  prepared.cleanup()
})

test('rejects repository filter and remote helper execution', async (t) => {
  const root = await temporaryProject(t)
  const marker = path.join(root, 'external-process-ran.txt')
  const helper = path.join(root, 'helper.cjs')
  const config = path.join(root, '.git', 'config')
  const attributes = path.join(root, '.gitattributes')

  await fs.mkdir(path.join(root, '.git'))
  await write(
    root,
    'helper.cjs',
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`,
  )
  await write(
    root,
    '.git/config',
    [
      '[filter "test"]',
      `clean = node ${JSON.stringify(helper)} clean`,
      `smudge = node ${JSON.stringify(helper)} smudge`,
      `process = node ${JSON.stringify(helper)} process`,
      '[remote "origin"]',
      `uploadpack = node ${JSON.stringify(helper)} uploadpack`,
      `receivepack = node ${JSON.stringify(helper)} receivepack`,
      '[protocol "ext"]',
      'allow = always',
    ].join('\n'),
  )
  await write(root, '.gitattributes', '*.txt filter=test')
  await write(root, 'file.txt', 'project content')

  for (const command of [
    'git status --porcelain',
    'git add file.txt',
    'git checkout -- file.txt',
    'git restore --worktree file.txt',
    'git fetch origin',
    'git fetch ext::node helper.cjs',
    'git pull origin',
    'git push origin HEAD:refs/heads/test',
  ]) {
    assert.throws(
      () =>
        runCommand({
          command,
          projectRoot: root,
          cwd: root,
          approved: false,
        }),
      /not allowed/,
    )
  }

  assert.equal(fsSync.existsSync(marker), false)
  assert.equal(fsSync.existsSync(config), true)
  assert.equal(fsSync.existsSync(attributes), true)
})

test('allows only safe read-only Git commands', async (t) => {
  const root = await temporaryProject(t)

  assert.throws(
    () =>
      prepareCommandArguments(
        'git',
        ['status', '--porcelain'],
        root,
        false,
      ),
    /not allowed/,
  )

  const branch = prepareCommandArguments(
    'git',
    ['branch', '--show-current'],
    root,
    false,
  )
  branch.cleanup()

  const revParse = prepareCommandArguments(
    'git',
    ['rev-parse', '--show-toplevel'],
    root,
    false,
  )
  revParse.cleanup()
  assert.throws(
    () =>
      prepareCommandArguments(
        'git',
        ['log', '--oneline'],
        root,
        false,
      ),
    /not allowed/,
  )
  assert.throws(
    () =>
      prepareCommandArguments(
        'git',
        ['diff', '--stat'],
        root,
        false,
      ),
    /not allowed/,
  )
})

test('rejects script path traversal', async (t) => {
  const root = await temporaryProject(t)
  assert.throws(
    () => validateArguments('node', ['../outside.js'], root, true),
    /invalid/,
  )

  const outside = await temporaryProject(t)
  await write(outside, 'outside.js', 'console.log("outside")')
  await fs.symlink(
    outside,
    path.join(root, 'outside-link'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  assert.throws(
    () =>
      validateArguments(
        'node',
        ['outside-link/outside.js'],
        root,
        true,
      ),
    /escapes/,
  )
})

test('allows only a minimal environment', () => {
  const environment = {
    PATH: 'C:\\Windows',
    HOME: 'C:\\Users\\test',
    AWS_ACCESS_KEY_ID: 'secret',
    AUTHORIZATION: 'secret',
    SECRET_VALUE: 'secret',
  }
  const sanitized = sanitizeEnvironment(environment, 'C:\\project')

  assert.deepEqual(sanitized, {
    HOME: 'C:\\Users\\test',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    PWD: 'C:\\project',
    PATH: process.platform === 'win32'
      ? [
          'C:\\Program Files\\nodejs',
          'C:\\Windows\\System32',
          'C:\\Windows',
        ].join(path.delimiter)
      : ['/usr/bin', '/bin'].join(path.delimiter),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL:
      process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: 'cat',
    GIT_EDITOR: 'true',
    GIT_EXTERNAL: '',
    GIT_OPTIONAL_LOCKS: '0',
  })
})

test('requires cwd to stay inside the canonical project root', async (t) => {
  const root = await temporaryProject(t)
  const outside = await temporaryProject(t)
  await fs.mkdir(path.join(root, 'subdir'))

  assert.equal(
    validateCwd(path.join(root, 'subdir'), root),
    path.join(root, 'subdir'),
  )
  assert.equal(validateCwd('subdir', root), path.join(root, 'subdir'))
  assert.throws(
    () => validateCwd(outside, root),
    /escapes/,
  )

  const link = path.join(root, 'outside-link')
  await fs.symlink(
    outside,
    link,
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  assert.throws(
    () => validateCwd(link, root),
    /symbolic link/,
  )

  const rootLink = path.join(
    path.dirname(root),
    `project-root-link-${path.basename(root)}`,
  )
  await fs.symlink(
    root,
    rootLink,
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  t.after(() => fs.rm(rootLink, { recursive: true, force: true }))
  assert.throws(
    () => validateCwd(rootLink, rootLink),
    /symbolic link/,
  )
})

test('runs a command and streams output', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'script.js', 'process.stdout.write("hello")')
  const events = []
  const run = runCommand({
    command: 'node script.js',
    projectRoot: root,
    cwd: root,
    approved: true,
    onEvent: (event) => events.push(event),
  })

  await new Promise((resolve) => {
    const interval = setInterval(() => {
      if (events.some((event) => event.type === 'exit')) {
        clearInterval(interval)
        resolve()
      }
    }, 10)
  })

  assert.equal(run.runId.length > 0, true)
  assert.ok(
    events.some(
      (event) =>
        event.type === 'output' &&
        event.stream === 'stdout' &&
        event.text === 'hello',
    ),
  )
  assert.equal(
    events.find((event) => event.type === 'exit').code,
    0,
  )
})

test('cancels a running command', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'script.js', 'setTimeout(() => {}, 5000)')
  const events = []
  const run = runCommand({
    command: 'node script.js',
    projectRoot: root,
    cwd: root,
    approved: true,
    onEvent: (event) => events.push(event),
  })

  run.cancel()

  await new Promise((resolve) => {
    const interval = setInterval(() => {
      if (
        events.some(
          (event) =>
            event.type === 'cancelled' || event.type === 'exit',
        )
      ) {
        clearInterval(interval)
        resolve()
      }
    }, 10)
  })

  assert.ok(
    events.some(
      (event) =>
        event.type === 'cancelled' || event.type === 'exit',
    ),
  )
})
