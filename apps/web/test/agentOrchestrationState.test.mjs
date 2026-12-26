import assert from 'node:assert/strict'
import test from 'node:test'

import { applyOrchestrationEvent } from '../src/agentOrchestrationState.ts'

function runFixture() {
  return {
    runId: '123e4567-e89b-42d3-a456-426614174000',
    projectId: 'project-1',
    userRequest: 'Prepare a proposal.',
    provider: 'openai',
    model: 'gpt-test',
    state: 'planning',
    taskPlan: [],
    taskStates: [],
    outcomes: [],
    sequence: 0,
    createdAt: '2026-01-02T03:04:05.000Z',
    updatedAt: '2026-01-02T03:04:05.000Z',
  }
}

test('applies plan and task events while ignoring stale or cross-run events', () => {
  const initial = { run: runFixture(), events: [] }
  const wrongRun = applyOrchestrationEvent(initial, {
    type: 'run.state',
    runId: '123e4567-e89b-42d3-a456-426614174001',
    sequence: 1,
    state: 'running',
  })
  assert.equal(wrongRun, initial)

  const planned = applyOrchestrationEvent(initial, {
    type: 'plan.ready',
    runId: initial.run.runId,
    sequence: 1,
    occurredAt: '2026-01-02T03:04:06.000Z',
    summary: 'Split work into one proposal.',
    tasks: [{
      id: 'task-1',
      role: 'coder',
      title: 'Propose a change',
      objective: 'Describe a safe patch.',
      dependsOn: [],
    }],
  })
  assert.equal(planned.run.taskPlan.length, 1)
  assert.equal(planned.run.taskStates[0].status, 'queued')

  const running = applyOrchestrationEvent(planned, {
    type: 'task.state',
    runId: initial.run.runId,
    sequence: 2,
    occurredAt: '2026-01-02T03:04:07.000Z',
    taskId: 'task-1',
    state: 'running',
  })
  assert.equal(running.run.taskStates[0].status, 'running')
  assert.equal(running.run.sequence, 2)

  const stale = applyOrchestrationEvent(running, {
    type: 'task.state',
    runId: initial.run.runId,
    sequence: 2,
    taskId: 'task-1',
    state: 'completed',
  })
  assert.equal(stale, running)
})

test('records latest reviewer activity and bounds event history', () => {
  let progress = { run: runFixture(), events: [] }
  for (let sequence = 1; sequence <= 70; sequence += 1) {
    progress = applyOrchestrationEvent(progress, {
      type: 'agent.result',
      runId: progress.run.runId,
      sequence,
      role: sequence === 70 ? 'reviewer' : 'coder',
      stage: sequence === 70 ? 'reviewer' : 'specialist',
      summary: `Safe summary ${sequence}`,
    })
  }
  assert.equal(progress.events.length, 64)
  assert.deepEqual(progress.latestAgentActivity, {
    role: 'reviewer',
    stage: 'reviewer',
    summary: 'Safe summary 70',
  })
})
