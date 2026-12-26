import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AGENT_DEFINITIONS,
  ORCHESTRATION_LIMITS,
  validateAgentRequest,
  validateAgentResponse,
  validateOrchestrationCheckpoint,
  validateOrchestrationEvent,
  validateOrchestrationRequest,
  validateRunStateTransition,
  validateTaskDag,
  validateTaskStateTransition,
  matchesProjectContextProvenance,
} from '../dist/agent-orchestration.js'

const sourceSnapshotId = '123e4567-e89b-42d3-a456-426614174000'
const sourceSnapshotHash = 'a'.repeat(64)
const projectionId = '123e4567-e89b-42d3-a456-426614174001'
const projectionHash = 'b'.repeat(64)

function contextView(overrides = {}) {
  return {
    kind: 'derived',
    projectId: 'project-1',
    sourceSnapshotId,
    sourceSnapshotHash,
    projectionId,
    projectionHash,
    sections: ['projectName'],
    content: {
      projectId: 'project-1',
      projectName: 'Example',
    },
    ...overrides,
  }
}

function requestFixture(overrides = {}) {
  return {
    runId: '123e4567-e89b-42d3-a456-426614174002',
    requestId: '123e4567-e89b-42d3-a456-426614174003',
    projectId: 'project-1',
    taskId: 'task-1',
    role: 'coder',
    userRequest: 'Implement the requested change.',
    objective: 'Implement a focused change.',
    attempt: 1,
    context: contextView(),
    dependencyResults: [],
    ...overrides,
  }
}

function checkpointFixture(overrides = {}) {
  return {
    version: 1,
    resumable: false,
    runId: '123e4567-e89b-42d3-a456-426614174002',
    projectId: 'project-1',
    state: 'paused',
    sourceSnapshotId,
    sourceSnapshotHash,
    plannedTaskCount: 1,
    tasks: [
      {
        id: 'task-1',
        role: 'coder',
        dependsOn: [],
        status: 'completed',
        attemptCount: 1,
        revisionCount: 0,
        sourceSnapshotId,
        sourceSnapshotHash,
      },
    ],
    executionCount: 1,
    revisionCount: 0,
    sequence: 2,
    occurredAt: '2026-01-02T03:04:05.000Z',
    events: [
      {
        sequence: 1,
        taskId: 'task-1',
        from: null,
        to: 'queued',
        occurredAt: '2026-01-02T03:04:03.000Z',
      },
      {
        sequence: 2,
        taskId: 'task-1',
        from: 'running',
        to: 'completed',
        occurredAt: '2026-01-02T03:04:04.000Z',
      },
    ],
    ...overrides,
  }
}

test('registers only the bounded orchestration roles and handoffs', () => {
  assert.deepEqual(Object.keys(AGENT_DEFINITIONS).sort(), [
    'coder',
    'debugger',
    'documenter',
    'planner',
    'reviewer',
    'tester',
  ])
  assert.equal(AGENT_DEFINITIONS.coder.allowedHandoffs.includes('reviewer'), true)
  assert.equal(Object.isFrozen(AGENT_DEFINITIONS.coder.allowedHandoffs), true)
})

test('validates a DAG and rejects duplicate, missing, cyclic, and unsupported tasks', () => {
  assert.deepEqual(
    validateTaskDag([
      { id: 'first', role: 'coder', title: 'First', objective: 'Do first', dependsOn: [] },
      { id: 'second', role: 'tester', title: 'Second', objective: 'Test first', dependsOn: ['first'] },
    ]).map(({ id }) => id),
    ['first', 'second'],
  )
  assert.throws(
    () => validateTaskDag([
      { id: 'same', role: 'coder', title: 'A', objective: 'A', dependsOn: [] },
      { id: 'same', role: 'tester', title: 'B', objective: 'B', dependsOn: [] },
    ]),
    /duplicate ID/,
  )
  assert.throws(
    () => validateTaskDag([
      { id: 'first', role: 'coder', title: 'A', objective: 'A', dependsOn: ['missing'] },
    ]),
    /missing task/,
  )
  assert.throws(
    () => validateTaskDag([
      { id: 'first', role: 'coder', title: 'A', objective: 'A', dependsOn: ['second'] },
      { id: 'second', role: 'tester', title: 'B', objective: 'B', dependsOn: ['first'] },
    ]),
    /cycle/,
  )
  assert.throws(
    () => validateTaskDag([
      { id: 'devops', role: 'devops', title: 'Deploy', objective: 'Deploy', dependsOn: [] },
    ]),
    /unsupported/,
  )
  assert.throws(
    () => validateTaskDag([
      {
        id: 'execute-tests',
        role: 'tester',
        title: 'Run tests',
        objective: 'Execute the terminal command to run tests.',
        dependsOn: [],
      },
    ]),
    /execution or tool access/,
  )
  assert.throws(
    () => validateTaskDag(
      Array.from({ length: ORCHESTRATION_LIMITS.maxDependencyDepth + 1 }, (_, index) => ({
        id: `depth-${index}`,
        role: 'coder',
        title: `Task ${index}`,
        objective: `Task ${index}`,
        dependsOn: index === 0 ? [] : [`depth-${index - 1}`],
      })),
    ),
    /maximum dependency depth/,
  )
})

test('validates bounded requests and freezes copied context provenance', () => {
  const input = requestFixture()
  const request = validateAgentRequest(input)
  assert.equal(request.context.sourceSnapshotHash, sourceSnapshotHash)
  assert.equal(Object.isFrozen(request), true)
  assert.equal(Object.isFrozen(request.context.content), true)
  assert.equal(Object.isFrozen(input), false)
  assert.throws(
    () => validateAgentRequest(requestFixture({
      context: contextView({ projectionHash: sourceSnapshotHash }),
    })),
    /must not claim the source snapshot hash/,
  )
  assert.throws(
    () => validateAgentRequest(requestFixture({
      context: contextView({ kind: 'snapshot' }),
    })),
    /derived view/,
  )
  assert.throws(
    () => validateAgentRequest(requestFixture({ credential: 'secret' })),
    /unsupported fields/,
  )
  assert.throws(
    () => validateAgentRequest(requestFixture({
      userRequest: 'x'.repeat(ORCHESTRATION_LIMITS.maxPromptBytes + 1),
    })),
    /size limit/,
  )
  assert.throws(
    () => validateAgentRequest(requestFixture({
      dependencyResults: [{
        taskId: 'dependency-1',
        role: 'coder',
        summary: 'Done.',
        proposal: { kind: 'debug-analysis', findings: [] },
      }],
    })),
    /does not match its agent role/,
  )
  assert.throws(
    () => validateOrchestrationRequest({
      runId: '123e4567-e89b-42d3-a456-426614174002',
      projectId: 'project-1',
      userRequest: 'Do work',
      selectedFiles: ['src/a.ts', 'src/a.ts'],
    }),
    /duplicates/,
  )
  assert.throws(
    () => validateOrchestrationRequest({
      runId: '123e4567-e89b-42d3-a456-426614174002',
      projectId: 'project-1',
      userRequest: 'Do work',
      selectedFiles: ['../../outside.txt'],
    }),
    /project-relative/,
  )
})

test('enforces response identity, role proposals, and single reviewer revision', () => {
  const responseBase = {
    runId: '123e4567-e89b-42d3-a456-426614174002',
    requestId: '123e4567-e89b-42d3-a456-426614174003',
    projectId: 'project-1',
    taskId: 'task-1',
    role: 'reviewer',
    sourceSnapshotId,
    sourceSnapshotHash,
    summary: 'Needs a correction.',
    proposal: {
      kind: 'review',
      verdict: 'request-revision',
      findings: [{
        title: 'Clarify the proposed behavior.',
        detail: 'The proposal does not establish the expected behavior.',
        severity: 'medium',
        confidence: 0.8,
        evidence: [{
          source: 'dependency-result',
          excerpt: 'The reviewer examined the supplied proposal.',
        }],
      }],
    },
    handoff: {
      kind: 'reviewer-revision',
      taskId: 'task-1',
      fromRole: 'reviewer',
      toRole: 'coder',
      revision: 1,
      reason: 'Correct the implementation.',
    },
  }
  const expected = {
    ...responseBase,
    role: 'reviewer',
    originalTaskRole: 'coder',
    priorRevisionCount: 0,
  }
  const response = validateAgentResponse(responseBase, expected)
  assert.equal(response.handoff.revision, 1)
  assert.equal(Object.isFrozen(response.proposal.findings), true)
  assert.throws(
    () => validateAgentResponse(responseBase, { ...expected, priorRevisionCount: 1 }),
    /not permitted/,
  )
  assert.throws(
    () => validateAgentResponse(responseBase, { ...expected, priorRevisionCount: -1 }),
    /not permitted/,
  )
  assert.throws(
    () => validateAgentResponse({ ...responseBase, role: 'coder' }, expected),
    /does not match the agent role/,
  )
  assert.throws(
    () => validateAgentResponse({
      ...responseBase,
      handoff: { ...responseBase.handoff, toRole: 'tester' },
    }, expected),
    /original specialist/,
  )
  assert.throws(
    () => validateAgentResponse({
      ...responseBase,
      summary: 'x'.repeat(ORCHESTRATION_LIMITS.maxSummaryBytes + 1),
    }, expected),
    /size limit/,
  )
})

test('validates safe transitions and makes interrupted work terminal', () => {
  assert.doesNotThrow(() => validateRunStateTransition({ from: 'running', to: 'interrupted' }))
  assert.throws(
    () => validateRunStateTransition({ from: 'interrupted', to: 'running' }),
    /not permitted/,
  )
  assert.doesNotThrow(() => validateTaskStateTransition({ from: 'running', to: 'interrupted' }))
  assert.throws(
    () => validateTaskStateTransition({ from: 'interrupted', to: 'running' }),
    /not permitted/,
  )
  const handoffEvent = {
    type: 'agent.handoff',
    runId: '123e4567-e89b-42d3-a456-426614174002',
    taskId: 'task-1',
    sequence: 1,
    toRole: 'coder',
    revision: 1,
    occurredAt: '2026-01-02T03:04:05.000Z',
  }
  assert.throws(() => validateOrchestrationEvent(handoffEvent), /original specialist/)
  assert.equal(
    validateOrchestrationEvent(handoffEvent, {
      taskId: 'task-1',
      originalTaskRole: 'coder',
      priorRevisionCount: 0,
    }).type,
    'agent.handoff',
  )
  assert.throws(
    () => validateOrchestrationEvent(handoffEvent, {
      taskId: 'task-1',
      originalTaskRole: 'tester',
      priorRevisionCount: 0,
    }),
    /original specialist/,
  )
})

test('validates content-free versioned checkpoints and rejects unsafe partial state', () => {
  const checkpoint = validateOrchestrationCheckpoint(checkpointFixture())
  assert.equal(checkpoint.version, 1)
  assert.equal(Object.isFrozen(checkpoint.tasks[0]), true)
  assert.throws(
    () => validateOrchestrationCheckpoint(checkpointFixture({ apiKey: 'secret' })),
    /unsupported fields/,
  )
  assert.throws(
    () => validateOrchestrationCheckpoint(checkpointFixture({
      version: 2,
    })),
    /version is unsupported/,
  )
  const activeCheckpoint = checkpointFixture({
    state: 'running',
    tasks: [{
      ...checkpointFixture().tasks[0],
      status: 'running',
      attemptCount: 1,
    }],
    sequence: 2,
    events: [
      {
        sequence: 1,
        taskId: 'task-1',
        from: null,
        to: 'queued',
        occurredAt: '2026-01-02T03:04:03.000Z',
      },
      {
        sequence: 2,
        taskId: 'task-1',
        from: 'queued',
        to: 'running',
        occurredAt: '2026-01-02T03:04:04.000Z',
      },
    ],
  })
  assert.equal(validateOrchestrationCheckpoint(activeCheckpoint).state, 'running')
  assert.throws(
    () => validateOrchestrationCheckpoint({
      ...activeCheckpoint,
      state: 'interrupted',
    }),
    /terminal or paused state has a running task/,
  )
  assert.equal(
    validateOrchestrationCheckpoint(
      checkpointFixture({ state: 'running' }),
    ).state,
    'running',
  )
  assert.throws(
    () => validateOrchestrationCheckpoint(checkpointFixture({
      state: 'paused',
      events: [],
      tasks: [{
        ...checkpointFixture().tasks[0],
        status: 'interrupted',
      }],
    })),
    /cannot be resumed/,
  )
  const oversizedTaskId = 'x'.repeat(64)
  assert.throws(
    () => validateOrchestrationCheckpoint(checkpointFixture({
      plannedTaskCount: 1,
      tasks: [{
        ...checkpointFixture().tasks[0],
        id: oversizedTaskId,
        status: 'queued',
        attemptCount: 0,
      }],
      executionCount: 0,
      sequence: 64,
      events: Array.from({ length: 64 }, (_, index) => ({
        sequence: index + 1,
        taskId: oversizedTaskId,
        from: null,
        to: 'queued',
        occurredAt: '2026-01-02T03:04:05.000Z',
      })),
    })),
    /strict size limit/,
  )
})

test('matches derived context provenance to its verified source snapshot', () => {
  const source = {
    contextId: sourceSnapshotId,
    projectId: 'project-1',
    capturedAt: '2026-01-02T03:04:05.000Z',
    contextVersion: 1,
    contextHash: sourceSnapshotHash,
    context: {
      projectId: 'project-1',
      projectName: 'Example',
      projectDescription: '',
      projectType: 'unknown',
      framework: 'unknown',
      languages: [],
      tasks: [],
      memory: [],
      messages: [],
      includedFiles: [],
      omissions: [],
    },
    warnings: [],
  }
  assert.equal(matchesProjectContextProvenance(source, contextView()), true)
  assert.equal(
    matchesProjectContextProvenance(source, contextView({ sourceSnapshotHash: 'c'.repeat(64) })),
    false,
  )
  assert.equal(
    matchesProjectContextProvenance({ ...source, contextId: 'invalid' }, contextView()),
    false,
  )
})
