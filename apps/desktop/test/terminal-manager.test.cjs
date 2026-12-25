const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { TerminalRunManager } = require('../terminal-manager.cjs')

async function temporaryProject(t) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'universal-ai-manager-'),
  )
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return directory
}

async function write(root, relativePath, content) {
  const filePath = path.join(root, relativePath)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content, 'utf8')
}

function waitForEvent(events, type, runId) {
  return new Promise((resolve) => {
    const interval = setInterval(() => {
      const event = events.find(
        (candidate) =>
          candidate.type === type &&
          (!runId || candidate.runId === runId),
      )
      if (event) {
        clearInterval(interval)
        resolve(event)
      }

    }, 10)
  })
}

function waitForActiveCount(manager, count) {
  return new Promise((resolve) => {
    const interval = setInterval(() => {
      if (manager.activeCount === count) {
        clearInterval(interval)
        resolve()
      }
    }, 10)
  })
}

test('tracks active runs and removes completed runs', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'script.js', 'process.stdout.write("done")')
  const events = []
  const manager = new TerminalRunManager({
    onEvent: (event) => events.push(event),
  })

  const runId = manager.start({
    command: 'node script.js',
    projectRoot: root,
    cwd: '.',
    approved: true,
  })

  assert.equal(manager.activeCount, 1)
  await waitForEvent(events, 'exit', runId)
  assert.equal(manager.activeCount, 0)
})

test('cancels a tracked run', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'script.js', 'setTimeout(() => {}, 5000)')
  const events = []
  const manager = new TerminalRunManager({
    onEvent: (event) => events.push(event),
  })

  const runId = manager.start({
    command: 'node script.js',
    projectRoot: root,
    cwd: '.',
    approved: true,
  })

  assert.equal(manager.cancel(runId), true)
  await waitForEvent(events, 'cancelled', runId)
  assert.equal(manager.activeCount, 0)
})

test('enforces concurrent run limit', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'script.js', 'setTimeout(() => {}, 5000)')
  const manager = new TerminalRunManager({
    maxConcurrentRuns: 2,
  })

  manager.start({
    command: 'node script.js',
    projectRoot: root,
    cwd: '.',
    approved: true,
  })
  manager.start({
    command: 'node script.js',
    projectRoot: root,
    cwd: '.',
    approved: true,
  })

  assert.throws(
    () =>
      manager.start({
        command: 'node script.js',
        projectRoot: root,
        cwd: '.',
        approved: true,
      }),
    /run limit/,
  )

  manager.stopAll()
  await waitForActiveCount(manager, 0)
})

test('removes timed-out runs from the manager', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'script.js', 'setTimeout(() => {}, 5000)')
  const events = []
  const manager = new TerminalRunManager({
    onEvent: (event) => events.push(event),
  })

  const runId = manager.start({
    projectId: 'project-1',
    command: 'node script.js',
    projectRoot: root,
    cwd: '.',
    timeoutMs: 50,
    approved: true,
  })

  assert.equal(manager.activeCount, 1)
  await waitForEvent(events, 'timeout', runId)
  assert.equal(manager.activeCount, 0)
})

test('stopAll cancels active runs and removes their records', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'script.js', 'setTimeout(() => {}, 5000)')
  const events = []
  const manager = new TerminalRunManager({
    onEvent: (event) => events.push(event),
  })
  const runIds = [
    manager.start({
      projectId: 'project-1',
      command: 'node script.js',
      projectRoot: root,
      cwd: '.',
      approved: true,
    }),
    manager.start({
      projectId: 'project-2',
      command: 'node script.js',
      projectRoot: root,
      cwd: '.',
      approved: true,
    }),
  ]

  manager.stopAll()
  for (const runId of runIds) {
    await waitForEvent(events, 'cancelled', runId)
  }
  assert.equal(manager.activeCount, 0)
})

test('rejects duplicate run IDs', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'script.js', 'setTimeout(() => {}, 5000)')
  const manager = new TerminalRunManager()
  const runId = '123e4567-e89b-42d3-a456-426614174000'

  manager.start({
    runId,
    command: 'node script.js',
    projectRoot: root,
    cwd: '.',
    approved: true,
  })

  assert.throws(
    () =>
      manager.start({
        runId,
        command: 'node script.js',
        projectRoot: root,
        cwd: '.',
        approved: true,
      }),
    /already exists/,
  )

  manager.stopAll()
  await waitForActiveCount(manager, 0)
})

test('cancels all active runs for a project', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'script.js', 'setTimeout(() => {}, 5000)')
  const events = []
  const manager = new TerminalRunManager({
    onEvent: (event) => events.push(event),
  })

  const firstRunId = manager.start({
    projectId: 'project-1',
    command: 'node script.js',
    projectRoot: root,
    cwd: '.',
    approved: true,
  })
  const secondRunId = manager.start({
    projectId: 'project-1',
    command: 'node script.js',
    projectRoot: root,
    cwd: '.',
    approved: true,
  })

  assert.equal(manager.cancelProject('project-1'), 2)
  await waitForEvent(events, 'cancelled', firstRunId)
  await waitForEvent(events, 'cancelled', secondRunId)
  assert.equal(manager.activeCount, 0)
})
