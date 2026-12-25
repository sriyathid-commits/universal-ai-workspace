const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  MAX_PACKAGE_JSON_BYTES,
  createBuildTestIpcHandlers,
  createBuildTestService,
} = require('../build-test.cjs')

async function temporaryProject(t) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'universal-ai-build-test-'),
  )
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return directory
}

async function writeManifest(root, manifest) {
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify(manifest),
    'utf8',
  )
}

function createHarness(root, options = {}) {
  const project = {
    id: 'project-1',
    name: 'Example project',
    rootPath: root,
  }
  const starts = []
  let approvalCalls = 0
  const projects = {
    getById: options.getById ?? (async () => project),
  }
  const terminalManager = {
    start: (request) => {
      starts.push(request)
      return request.runId
    },
  }
  const service = createBuildTestService({
    projects,
    terminalManager,
    showApproval: async (dialogOptions) => {
      approvalCalls += 1
      options.onApproval?.(dialogOptions)
      return options.showApproval
        ? options.showApproval(dialogOptions)
        : { response: 1 }
    },
  })

  return {
    project,
    service,
    starts,
    approvalCalls: () => approvalCalls,
  }
}

test('discovers only explicit build and test scripts', async (t) => {
  const root = await temporaryProject(t)
  await writeManifest(root, {
    scripts: {
      build: 'node build.js',
      test: 'node test.js',
      lint: 'node lint.js',
    },
  })
  const harness = createHarness(root)

  const result = await harness.service.discover({
    projectId: 'project-1',
  })

  assert.equal(result.supported, true)
  assert.deepEqual(result.operations, {
    build: { available: true, script: 'build' },
    test: { available: true, script: 'test' },
  })
  assert.deepEqual(Object.keys(result.operations), ['build', 'test'])
  assert.equal(harness.starts.length, 0)
})

test('reports missing and unsupported project scripts as unavailable', async (t) => {
  const root = await temporaryProject(t)
  await writeManifest(root, { scripts: { test: 'node test.js' } })
  const { service } = createHarness(root)

  const result = await service.discover({ projectId: 'project-1' })
  assert.equal(result.operations.build.available, false)
  assert.match(result.operations.build.reason, /scripts\.build/)
  assert.equal(result.operations.test.available, true)

  await fs.rm(path.join(root, 'package.json'))
  const unsupported = await service.discover({ projectId: 'project-1' })
  assert.equal(unsupported.supported, false)
  assert.equal(unsupported.operations.test.available, false)
})

test('reports malformed and oversized package manifests unavailable', async (t) => {
  const root = await temporaryProject(t)
  const { service } = createHarness(root)

  await fs.writeFile(path.join(root, 'package.json'), '{"scripts":', 'utf8')
  const malformed = await service.discover({ projectId: 'project-1' })
  assert.equal(malformed.supported, false)
  assert.match(malformed.reason, /invalid JSON/)

  await fs.writeFile(
    path.join(root, 'package.json'),
    `{"scripts":{"build":"${'x'.repeat(MAX_PACKAGE_JSON_BYTES)}"}}`,
    'utf8',
  )
  const oversized = await service.discover({ projectId: 'project-1' })
  assert.equal(oversized.supported, false)
  assert.match(oversized.reason, /size limit/)
})

test('rejects a symlinked package manifest', async (t) => {
  const root = await temporaryProject(t)
  const outside = await temporaryProject(t)
  await writeManifest(outside, { scripts: { build: 'node build.js' } })
  const symlinkTarget =
    process.platform === 'win32'
      ? outside
      : path.join(outside, 'package.json')
  const symlinkType = process.platform === 'win32' ? 'junction' : 'file'

  try {
    await fs.symlink(
      symlinkTarget,
      path.join(root, 'package.json'),
      symlinkType,
    )
  } catch (error) {
    if (['EACCES', 'EPERM', 'ENOTSUP'].includes(error.code)) {
      t.skip('The platform does not permit creating a test symlink.')
      return
    }
    throw error
  }

  const { service } = createHarness(root)
  const result = await service.discover({ projectId: 'project-1' })
  assert.equal(result.supported, false)
  assert.match(result.reason, /symbolic-link/)
})

test('rejects a manifest changed after discovery before showing approval', async (t) => {
  const root = await temporaryProject(t)
  await writeManifest(root, { scripts: { build: 'node old.js' } })
  const harness = createHarness(root)
  await harness.service.discover({ projectId: 'project-1' })
  await writeManifest(root, { scripts: { build: 'node changed.js' } })

  await assert.rejects(
    harness.service.run({
      projectId: 'project-1',
      operation: 'build',
    }),
    /changed after discovery/,
  )
  assert.equal(harness.approvalCalls(), 0)
  assert.equal(harness.starts.length, 0)
})

test('revalidates manifest contents after approval before starting', async (t) => {
  const root = await temporaryProject(t)
  await writeManifest(root, { scripts: { build: 'node old.js' } })
  const harness = createHarness(root, {
    showApproval: async () => {
      await writeManifest(root, { scripts: { build: 'node changed.js' } })
      return { response: 1 }
    },
  })
  await harness.service.discover({ projectId: 'project-1' })

  await assert.rejects(
    harness.service.run({
      projectId: 'project-1',
      operation: 'build',
    }),
    /changed during approval/,
  )
  assert.equal(harness.starts.length, 0)
})

test('revalidates a changed project root after approval', async (t) => {
  const root = await temporaryProject(t)
  const replacementRoot = await temporaryProject(t)
  await writeManifest(root, { scripts: { test: 'node test.js' } })
  await writeManifest(replacementRoot, {
    scripts: { test: 'node test.js' },
  })
  const originalProject = {
    id: 'project-1',
    name: 'Example project',
    rootPath: root,
  }
  let lookupCount = 0
  const harness = createHarness(root, {
    getById: async () => {
      lookupCount += 1
      return lookupCount < 3
        ? originalProject
        : { ...originalProject, rootPath: replacementRoot }
    },
  })
  await harness.service.discover({ projectId: 'project-1' })

  await assert.rejects(
    harness.service.run({
      projectId: 'project-1',
      operation: 'test',
    }),
    /root changed during approval/,
  )
  assert.equal(harness.starts.length, 0)
})

test('main-process approval is required and produces fixed npm arguments', async (t) => {
  const root = await temporaryProject(t)
  await writeManifest(root, { scripts: { build: 'node build.js' } })
  let dialogOptions
  const harness = createHarness(root, {
    onApproval: (options) => {
      dialogOptions = options
    },
  })
  await harness.service.discover({ projectId: 'project-1' })

  const result = await harness.service.run({
    projectId: 'project-1',
    operation: 'build',
  })

  assert.equal(result.cancelled, false)
  assert.equal(result.runId, harness.starts[0].runId)
  assert.equal(harness.starts[0].command, 'npm run build')
  assert.equal(harness.starts[0].projectRoot, root)
  assert.equal(harness.starts[0].cwd, '.')
  assert.equal(harness.starts[0].approved, true)
  assert.equal(harness.starts[0].suppressNpmLifecycleScripts, true)
  assert.equal(harness.starts[0].timeoutMs, 5 * 60 * 1000)
  assert.match(dialogOptions.title, /build/)
  assert.match(dialogOptions.detail, /Example project/)
  assert.match(dialogOptions.detail, /npm run build/)
  assert.match(dialogOptions.detail, /node build\.js/)
  assert.ok(dialogOptions.detail.includes(root))
  assert.match(dialogOptions.detail, /not a sandbox/)
})

test('declined approval does not start a process', async (t) => {
  const root = await temporaryProject(t)
  await writeManifest(root, { scripts: { test: 'node test.js' } })
  const harness = createHarness(root, {
    showApproval: async () => ({ response: 0 }),
  })
  await harness.service.discover({ projectId: 'project-1' })

  assert.deepEqual(
    await harness.service.run({
      projectId: 'project-1',
      operation: 'test',
    }),
    { cancelled: true, reason: 'approval-declined' },
  )
  assert.equal(harness.starts.length, 0)
})

test('project switch cancels a pending approval before process start', async (t) => {
  const root = await temporaryProject(t)
  await writeManifest(root, { scripts: { build: 'node build.js' } })
  let resolveApproval
  let approvalStarted
  const started = new Promise((resolve) => {
    approvalStarted = resolve
  })
  const harness = createHarness(root, {
    showApproval: () => {
      approvalStarted()
      return new Promise((resolve) => {
        resolveApproval = resolve
      })
    },
  })
  await harness.service.discover({ projectId: 'project-1' })
  const resultPromise = harness.service.run({
    projectId: 'project-1',
    operation: 'build',
  })
  await started
  harness.service.cancelProject('project-1')
  resolveApproval({ response: 1 })

  assert.deepEqual(await resultPromise, {
    cancelled: true,
    reason: 'project-changed',
  })
  assert.equal(harness.starts.length, 0)
})

test('rejects renderer approval and arbitrary execution fields', async (t) => {
  const root = await temporaryProject(t)
  await writeManifest(root, { scripts: { build: 'node build.js' } })
  const harness = createHarness(root)
  await harness.service.discover({ projectId: 'project-1' })

  for (const extra of [
    { approved: true },
    { command: 'npm run build' },
    { args: ['run', 'build'] },
    { executable: 'npm' },
    { cwd: '.' },
  ]) {
    await assert.rejects(
      harness.service.run({
        projectId: 'project-1',
        operation: 'build',
        ...extra,
      }),
      /unsupported fields/,
    )
  }
  assert.equal(harness.starts.length, 0)
})

test('rejects unauthorized IPC senders before discovery or execution', async () => {
  let serviceCalls = 0
  const handlers = createBuildTestIpcHandlers({
    authorize: () => {
      throw new Error('untrusted renderer')
    },
    service: {
      discover: async () => {
        serviceCalls += 1
      },
      run: async () => {
        serviceCalls += 1
      },
    },
  })

  await assert.rejects(
    handlers.discover({}, { projectId: 'project-1' }),
    /untrusted renderer/,
  )
  await assert.rejects(
    handlers.run(
      {},
      { projectId: 'project-1', operation: 'build' },
    ),
    /untrusted renderer/,
  )
  assert.equal(serviceCalls, 0)
})
