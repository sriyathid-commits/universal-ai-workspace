const assert = require('node:assert/strict')
const test = require('node:test')

const {
  parseCommand,
  resolveExecutable,
  runCommand,
} = require('../terminal-runner.cjs')

test('parses quoted command arguments', () => {
  assert.deepEqual(
    parseCommand('node -e "console.log(\'hello world\')"'),
    ['node', '-e', "console.log('hello world')"],
  )
})

test('rejects unterminated quotes', () => {
  assert.throws(
    () => parseCommand('node -e "console.log(1)'),
    /unterminated/,
  )
})

test('allows only configured executables', () => {
  assert.equal(resolveExecutable('node'), process.execPath)
  assert.throws(() => resolveExecutable('powershell'), /not allowed/)
})

test('runs a command and streams output', async () => {
  const events = []
  const run = runCommand({
    command: `node -e "process.stdout.write('hello')"` ,
    cwd: process.cwd(),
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

test('cancels a running command', async () => {
  const events = []
  const run = runCommand({
    command: `node -e "setTimeout(() => {}, 5000)"`,
    cwd: process.cwd(),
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
