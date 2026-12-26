const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { randomUUID } = require('node:crypto')
const test = require('node:test')

const {
  createAIOrchestrationIpcHandlers,
  createAIOrchestrationService,
} = require('../ai-orchestration-service.cjs')
const { createAIOrchestrator } = require('../ai-orchestrator.cjs')
const { createAgentRegistry } = require('../ai-agents/registry.cjs')
const {
  calculateSnapshotHash,
  containsCredentialLikeContent,
  CONTEXT_VERSION,
  verifyProjectContextSnapshot,
} = require('../ai-context.cjs')

const contractsPromise = import(
  '../../../packages/project-core/dist/index.js'
)

const SOURCE_SNAPSHOT_ID = '123e4567-e89b-42d3-a456-426614174040'
const PROJECT_ID = 'project-1'
const NOW = '2026-01-02T03:04:05.000Z'

function contextSnapshot() {
  const snapshot = {
    contextId: SOURCE_SNAPSHOT_ID,
    projectId: PROJECT_ID,
    capturedAt: NOW,
    contextVersion: CONTEXT_VERSION,
    contextHash: '0'.repeat(64),
    warnings: [],
    context: {
      projectId: PROJECT_ID,
      projectRootIdentity: 'd'.repeat(64),
      projectName: 'Service test project',
      projectDescription: 'Untrusted test project context.',
      projectType: 'web',
      framework: 'react-typescript',
      languages: ['TypeScript'],
      tasks: [],
      memory: [],
      messages: [],
      includedFiles: [{
        path: 'src/index.ts',
        content: 'export const value = 1',
        sha256: 'c'.repeat(64),
        truncated: false,
      }],
      omissions: [],
    },
  }
  snapshot.contextHash = calculateSnapshotHash(snapshot)
  return snapshot
}

function plannerTask() {
  return {
    id: 'implement-change',
    role: 'coder',
    title: 'Propose the requested change',
    objective: 'Describe a bounded code proposal without applying it.',
    dependsOn: [],
  }
}

function responseFor(request) {
  let proposal
  if (request.role === 'planner') {
    proposal = { kind: 'task-plan', tasks: [plannerTask()] }
  } else if (request.role === 'reviewer') {
    proposal = { kind: 'review', verdict: 'approve', findings: [] }
  } else if (request.role === 'coder') {
    proposal = {
      kind: 'code-change',
      changes: [{
        path: 'src/index.ts',
        patch: 'diff --git a/src/index.ts b/src/index.ts',
        expectedBehavior: 'The requested change is proposed.',
      }],
    }
  } else {
    proposal = { kind: 'test-plan', cases: [] }
  }
  return {
    runId: request.runId,
    requestId: request.requestId,
    projectId: request.projectId,
    taskId: request.taskId,
    role: request.role,
    sourceSnapshotId: request.context.sourceSnapshotId,
    sourceSnapshotHash: request.context.sourceSnapshotHash,
    summary: `${request.role} returned a safe structured result.`,
    proposal,
  }
}

function ownerFixture() {
  const owner = new EventEmitter()
  owner.destroyed = false
  owner.sent = []
  owner.isDestroyed = () => owner.destroyed
  owner.getURL = () => 'file:///workspace/index.html'
  owner.send = (channel, event) => owner.sent.push({ channel, event })
  return owner
}

async function harness(options = {}) {
  const contracts = await contractsPromise
  const agentRegistry = createAgentRegistry({
    contracts,
    verifyProjectContextSnapshot,
  })
  const runs = new Map()
  const conversations = new Map()
  const updates = []
  let failUpdate = false
  const repository = {
    async create(run, requestEntry) {
      if (runs.has(run.runId)) throw new Error('duplicate run')
      runs.set(run.runId, run)
      conversations.set(requestEntry.id, requestEntry)
    },
    async update(run, finalEntry) {
      updates.push({ state: run.state, plan: run.taskPlanJson, checkpoint: run.checkpoint })
      if (failUpdate) throw new Error('storage is unavailable')
      if (!runs.has(run.runId)) throw new Error('run missing')
      if (run.state === 'completed' && !finalEntry) {
        throw new Error('final entry missing')
      }
      runs.set(run.runId, run)
      if (finalEntry) conversations.set(finalEntry.id, finalEntry)
    },
    async getById(runId) {
      return runs.get(runId)
    },
    async listByProject(projectId) {
      return [...runs.values()].filter((run) => run.projectId === projectId)
    },
    async listActive() {
      return [...runs.values()].filter((run) =>
        ['queued', 'planning', 'running', 'reviewing', 'paused'].includes(
          run.state,
        ),
      )
    },
  }
  const store = {
    projects: {
      getById: async (id) =>
        id === PROJECT_ID ? { id, rootPath: 'C:\\projects\\test' } : undefined,
    },
    orchestrationRuns: repository,
  }
  const snapshot = contextSnapshot()
  const contextService = {
    assemble: async ({ projectId, role }) => {
      assert.equal(projectId, PROJECT_ID)
      assert.equal(role, 'planner')
      return snapshot
    },
  }
  const executeAgent = options.executeAgent ?? (async (request) => responseFor(request))
  const orchestrator = createAIOrchestrator({
    contracts,
    agentRegistry,
    executeAgent,
    taskTimeoutMs: 200,
  })
  const service = createAIOrchestrationService({
    store,
    contextService,
    orchestrator,
    agentRegistry,
    contracts,
    containsCredentialLikeContent,
    validateProviderConfiguration: async () => true,
    canSend: (owner) => !owner.isDestroyed(),
  })
  return {
    agentRegistry,
    contracts,
    conversations,
    updates,
    get failUpdate() {
      return failUpdate
    },
    set failUpdate(value) {
      failUpdate = value
    },
    orchestrator,
    runs,
    service,
    snapshot,
  }
}

async function waitForState(service, owner, runId, expectedState) {
  let latestStatus
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const status = await service.getStatus(owner, { runId })
      latestStatus = status
      if (status.state === expectedState) return status
    } catch (error) {
      latestStatus = error.message
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(
    `The run did not reach ${expectedState}: ${JSON.stringify(latestStatus)}`,
  )
}

const startRequest = {
  projectId: PROJECT_ID,
  userRequest: 'Prepare a proposal for a small project change.',
  provider: 'openai',
  model: 'gpt-test',
}

test('persists Planner-first results and only the user request and final chat entry', async () => {
  let releasePlanner
  let plannerStarted
  const started = new Promise((resolve) => {
    plannerStarted = resolve
  })
  const plannerGate = new Promise((resolve) => {
    releasePlanner = resolve
  })
  const setup = await harness({
    executeAgent: async (request) => {
      if (request.role === 'planner') {
        plannerStarted()
        await plannerGate
      }
      return responseFor(request)
    },
  })
  const owner = ownerFixture()
  const { runId } = await setup.service.start(owner, startRequest)
  await started
  setup.service.subscribe(owner, { runId })
  releasePlanner()
  const status = await waitForState(
    setup.service,
    owner,
    runId,
    'completed',
  )

  assert.equal(status.state, 'completed')
  assert.equal(status.taskPlan[0].role, 'coder')
  assert.equal(status.outcomes[0].status, 'completed')
  assert.equal(status.finalResult.plannerSummary.includes('planner'), true)
  assert.equal(setup.conversations.size, 2)
  assert.deepEqual(
    [...setup.conversations.values()].map(({ role }) => role).sort(),
    ['assistant', 'user'],
  )
  assert.equal(
    JSON.stringify([...setup.runs.values()]).includes('export const value = 1'),
    false,
  )
  assert.equal(
    owner.sent.every(
      ({ channel }) => channel === 'workspace:orchestration-event',
    ),
    true,
  )
  await setup.service.shutdown()
})

test('rejects duplicate concurrent requests and scopes cancellation to the originating renderer', async () => {
  let plannerStarted
  const started = new Promise((resolve) => {
    plannerStarted = resolve
  })
  let receivedSignal
  const setup = await harness({
    executeAgent: async (request, { signal }) => {
      if (request.role === 'planner') {
        receivedSignal = signal
        plannerStarted()
        return new Promise(() => {})
      }
      return responseFor(request)
    },
  })
  const owner = ownerFixture()
  const otherOwner = ownerFixture()
  const { runId } = await setup.service.start(owner, startRequest)
  await started
  await assert.rejects(
    setup.service.start(owner, startRequest),
    /already active/,
  )
  assert.deepEqual(
    setup.service.cancel(otherOwner, { runId }),
    { cancelled: false },
  )
  assert.throws(
    () => setup.service.subscribe(otherOwner, { runId }),
    /not available/,
  )
  assert.deepEqual(
    setup.service.cancel(owner, { runId }),
    { cancelled: true },
  )
  assert.equal(receivedSignal.aborted, true)
  await waitForState(setup.service, owner, runId, 'cancelled')
  await setup.service.shutdown()
})

test('renderer navigation cancels owned runs and removes event subscriptions', async () => {
  let plannerStarted
  const started = new Promise((resolve) => {
    plannerStarted = resolve
  })
  let receivedSignal
  const setup = await harness({
    executeAgent: async (request, { signal }) => {
      if (request.role === 'planner') {
        receivedSignal = signal
        plannerStarted()
        return new Promise(() => {})
      }
      return responseFor(request)
    },
  })
  const owner = ownerFixture()
  const { runId } = await setup.service.start(owner, startRequest)
  setup.service.subscribe(owner, { runId })
  await started
  owner.emit('did-start-navigation', {}, 'https://untrusted.invalid', false, true)
  assert.equal(receivedSignal.aborted, true)
  assert.equal(owner.listenerCount('did-start-navigation'), 0)
  await waitForState(setup.service, owner, runId, 'cancelled')
  await setup.service.shutdown()
})

test('renderer destruction cancels active work and releases renderer listeners', async () => {
  let plannerStarted
  const started = new Promise((resolve) => {
    plannerStarted = resolve
  })
  let receivedSignal
  const setup = await harness({
    executeAgent: async (request, { signal }) => {
      if (request.role === 'planner') {
        receivedSignal = signal
        plannerStarted()
        return new Promise(() => {})
      }
      return responseFor(request)
    },
  })
  const owner = ownerFixture()
  const { runId } = await setup.service.start(owner, startRequest)
  setup.service.subscribe(owner, { runId })
  await started
  owner.destroyed = true
  owner.emit('destroyed')
  assert.equal(receivedSignal.aborted, true)
  assert.equal(owner.listenerCount('did-start-navigation'), 0)
  await waitForState(setup.service, owner, runId, 'cancelled')
  await setup.service.shutdown()
})

test('shutdown cancels every active run and waits for terminal persistence', async () => {
  let plannerStarted
  const started = new Promise((resolve) => {
    plannerStarted = resolve
  })
  let receivedSignal
  const setup = await harness({
    executeAgent: async (request, { signal }) => {
      if (request.role === 'planner') {
        receivedSignal = signal
        plannerStarted()
        return new Promise(() => {})
      }
      return responseFor(request)
    },
  })
  const owner = ownerFixture()
  const { runId } = await setup.service.start(owner, startRequest)
  await started
  await setup.service.shutdown()
  assert.equal(receivedSignal.aborted, true)
  assert.equal((await setup.service.getStatus(owner, { runId })).state, 'cancelled')
})

test('failed persistence is reported as failure and never creates a completion entry', async () => {
  const setup = await harness()
  const owner = ownerFixture()
  const { runId } = await setup.service.start(owner, startRequest)
  setup.failUpdate = true
  const status = await waitForState(
    setup.service,
    owner,
    runId,
    'failed',
  )
  assert.equal(status.state, 'failed')
  assert.equal(status.failureCode, 'persistence_failed')
  assert.equal(
    [...setup.conversations.values()].some((entry) => entry.role === 'assistant'),
    false,
  )
  await setup.service.shutdown()
})

test('startup recovery marks queued runs interrupted without repeating provider calls', async () => {
  let providerCalls = 0
  const setup = await harness({
    executeAgent: async () => {
      providerCalls += 1
      return undefined
    },
  })
  const runId = randomUUID()
  const checkpoint = setup.contracts.validateOrchestrationCheckpoint({
    version: 1,
    resumable: false,
    runId,
    projectId: PROJECT_ID,
    state: 'queued',
    sourceSnapshotId: setup.snapshot.contextId,
    sourceSnapshotHash: setup.snapshot.contextHash,
    plannedTaskCount: 0,
    tasks: [],
    executionCount: 0,
    revisionCount: 0,
    sequence: 0,
    occurredAt: NOW,
    events: [],
  })
  setup.runs.set(runId, {
    runId,
    projectId: PROJECT_ID,
    userRequest: 'An earlier request.',
    provider: 'openai',
    model: 'gpt-test',
    state: 'queued',
    taskPlanJson: '[]',
    taskStatesJson: '[]',
    outcomesJson: '[]',
    checkpoint: JSON.stringify(checkpoint),
    createdAt: NOW,
    updatedAt: NOW,
  })
  const activeRunId = randomUUID()
  const planned = plannerTask()
  const runningCheckpoint = setup.contracts.validateOrchestrationCheckpoint({
    version: 1,
    resumable: false,
    runId: activeRunId,
    projectId: PROJECT_ID,
    state: 'running',
    sourceSnapshotId: setup.snapshot.contextId,
    sourceSnapshotHash: setup.snapshot.contextHash,
    plannedTaskCount: 1,
    tasks: [{
      id: planned.id,
      role: planned.role,
      dependsOn: [],
      status: 'running',
      attemptCount: 1,
      revisionCount: 0,
      sourceSnapshotId: setup.snapshot.contextId,
      sourceSnapshotHash: setup.snapshot.contextHash,
    }],
    executionCount: 1,
    revisionCount: 0,
    sequence: 2,
    occurredAt: NOW,
    events: [
      {
        sequence: 1,
        taskId: planned.id,
        from: null,
        to: 'queued',
        occurredAt: NOW,
      },
      {
        sequence: 2,
        taskId: planned.id,
        from: 'queued',
        to: 'running',
        occurredAt: NOW,
      },
    ],
  })
  setup.runs.set(activeRunId, {
    runId: activeRunId,
    projectId: PROJECT_ID,
    userRequest: 'A running earlier request.',
    provider: 'openai',
    model: 'gpt-test',
    state: 'running',
    taskPlanJson: JSON.stringify([planned]),
    taskStatesJson: JSON.stringify([{
      id: planned.id,
      role: planned.role,
      dependsOn: [],
      status: 'running',
      attemptCount: 1,
      revisionCount: 0,
    }]),
    outcomesJson: JSON.stringify([{
      taskId: planned.id,
      role: planned.role,
      status: 'running',
    }]),
    checkpoint: JSON.stringify(runningCheckpoint),
    createdAt: NOW,
    updatedAt: NOW,
  })
  await setup.service.recoverInterruptedRuns()
  assert.equal(setup.runs.get(runId).state, 'interrupted')
  assert.equal(setup.runs.get(activeRunId).state, 'interrupted')
  const recoveredCheckpoint = JSON.parse(
    setup.runs.get(activeRunId).checkpoint,
  )
  assert.equal(recoveredCheckpoint.tasks[0].status, 'interrupted')
  assert.equal(providerCalls, 0)
  await setup.service.shutdown()
})

test('history omits malformed persisted runs and reports the integrity count', async () => {
  const setup = await harness()
  const runId = randomUUID()
  setup.runs.set(runId, {
    runId,
    projectId: PROJECT_ID,
    userRequest: 'A malformed persisted run.',
    provider: 'openai',
    model: 'gpt-test',
    state: 'interrupted',
    taskPlanJson: '[]',
    taskStatesJson: '[]',
    outcomesJson: '[]',
    checkpoint: '{invalid',
    createdAt: NOW,
    updatedAt: NOW,
  })

  const result = await setup.service.history(ownerFixture(), {
    projectId: PROJECT_ID,
  })
  assert.deepEqual(result.runs, [])
  assert.equal(result.omittedInvalidRuns, 1)
  await assert.rejects(
    setup.service.getStatus(ownerFixture(), { runId }),
    /invalid/,
  )
  await setup.service.shutdown()
})

test('IPC handlers authorize every operation before touching orchestration service', async () => {
  let authorized = false
  let started = false
  const handlers = createAIOrchestrationIpcHandlers({
    authorize: () => {
      if (!authorized) throw new Error('unauthorized')
    },
    service: {
      start: async () => {
        started = true
        return { runId: randomUUID() }
      },
    },
  })
  assert.throws(
    () => handlers.start({ sender: ownerFixture() }, startRequest),
    /unauthorized/,
  )
  assert.equal(started, false)
  authorized = true
  assert.equal(
    (await handlers.start({ sender: ownerFixture() }, startRequest)).runId
      .length,
    36,
  )
  assert.equal(started, true)
})
