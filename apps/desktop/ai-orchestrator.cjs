const { createHash } = require('node:crypto')

const DEFAULT_TASK_TIMEOUT_MS = 60_000
const MAX_TASK_TIMEOUT_MS = 10 * 60_000
const MAX_RUN_RESULT_BYTES = 1024 * 1024
const MAX_RUN_RESULT_PAYLOAD_BYTES = 768 * 1024

const SAFE_ERRORS = Object.freeze({
  invalid_request: 'The orchestration request is invalid.',
  invalid_response: 'An agent returned an invalid response.',
  limit_exceeded: 'The orchestration limit was reached.',
  persistence_failed: 'The orchestration result could not be saved.',
  provider_unavailable: 'An agent could not complete its task.',
  state_conflict: 'A task dependency did not complete.',
  timeout: 'An agent task timed out.',
  cancelled: 'The orchestration was cancelled.',
})
const EXECUTOR_ERROR_CODES = new Set([
  'invalid_request',
  'invalid_response',
  'timeout',
  'cancelled',
  'rate_limited',
  'unauthenticated',
  'permission_denied',
  'provider_unavailable',
  'network',
])
const SUPPORTED_PROVIDERS = new Set([
  'openai',
  'anthropic',
  'gemini',
  'local',
])

/**
 * @typedef {import('../../packages/project-core/src/agent-orchestration.ts').AgentContextView} AgentContextView
 * @typedef {import('../../packages/project-core/src/agent-orchestration.ts').AgentHandoff} AgentHandoff
 * @typedef {import('../../packages/project-core/src/agent-orchestration.ts').AgentRequest} AgentRequest
 * @typedef {import('../../packages/project-core/src/agent-orchestration.ts').AgentResponse} AgentResponse
 * @typedef {import('../../packages/project-core/src/agent-orchestration.ts').OrchestrationEvent} OrchestrationEvent
 * @typedef {import('../../packages/project-core/src/agent-orchestration.ts').OrchestrationRequest} OrchestrationRequest
 * @typedef {import('../../packages/project-core/src/agent-orchestration.ts').PlannedAgentTask} PlannedAgentTask
 * @typedef {import('../../packages/project-core/src/types.ts').ProjectContextSnapshot} ProjectContextSnapshot
 * @typedef {typeof import('../../packages/project-core/src/agent-orchestration.ts')} OrchestrationContracts
 * @typedef {object} OrchestrationInput
 * @property {OrchestrationRequest} request
 * @property {ProjectContextSnapshot} contextSnapshot
 * @property {{ provider: string, model: string }} providerConfiguration
 * @typedef {object} OrchestrationDependencies
 * @property {OrchestrationContracts} contracts
 * @property {{ verifyContextSnapshot: (snapshot: ProjectContextSnapshot) => ProjectContextSnapshot, createContextProjection: (snapshot: ProjectContextSnapshot, role: string) => AgentContextView, prepareAgentInput: (request: AgentRequest, snapshot: ProjectContextSnapshot) => { agentId: string, role: string, schemaVersion: number, trustedInstructions: string, request: AgentRequest }, validateOutput: (response: unknown, expected: object) => AgentResponse }} agentRegistry
 * @property {(request: AgentRequest, execution: { signal: AbortSignal, provider: string, model: string, sourceSnapshot: ProjectContextSnapshot, handoff?: AgentHandoff, agent: { agentId: string, role: string, schemaVersion: number, trustedInstructions: string } }) => Promise<AgentResponse> | AgentResponse} executeAgent
 * @property {(event: OrchestrationEvent, snapshot: object) => Promise<void> | void} [onProgress]
 * @property {number} [taskTimeoutMs]
 * @property {() => Date | string | number} [now]
 */

class ExecutionFailure extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

class ExecutionCancelled extends Error {}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertExactKeys(value, allowed, label) {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  ) {
    throw new Error(`${label} contains unsupported fields.`)
  }
}

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`
  }
  const serialized = JSON.stringify(value)
  if (typeof serialized !== 'string') {
    throw new Error('The orchestration request is not serializable.')
  }
  return serialized
}

function utf8ByteLength(value) {
  return Buffer.byteLength(value, 'utf8')
}

function createDeterministicUuid(identity) {
  const bytes = createHash('sha256').update(identity, 'utf8').digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function freezeJson(value) {
  const clone = JSON.parse(JSON.stringify(value))
  const freeze = (current) => {
    if (current === null || typeof current !== 'object' || Object.isFrozen(current)) {
      return
    }
    for (const child of Object.values(current)) freeze(child)
    Object.freeze(current)
  }
  freeze(clone)
  return clone
}

function topologicalOrder(tasks) {
  const taskById = new Map(tasks.map((task) => [task.id, task]))
  const dependencyCounts = new Map(
    tasks.map((task) => [task.id, task.dependsOn.length]),
  )
  const dependants = new Map(tasks.map((task) => [task.id, []]))
  for (const task of tasks) {
    for (const dependencyId of task.dependsOn) {
      dependants.get(dependencyId).push(task.id)
    }
  }

  const ready = tasks
    .filter((task) => dependencyCounts.get(task.id) === 0)
    .map((task) => task.id)
    .sort()
  const ordered = []
  while (ready.length > 0) {
    const taskId = ready.shift()
    const task = taskById.get(taskId)
    if (!task) throw new Error('The validated task plan is inconsistent.')
    ordered.push(task)
    for (const dependantId of dependants.get(taskId)) {
      const remaining = dependencyCounts.get(dependantId) - 1
      dependencyCounts.set(dependantId, remaining)
      if (remaining === 0) {
        ready.push(dependantId)
        ready.sort()
      }
    }
  }
  if (ordered.length !== tasks.length) {
    throw new Error('The validated task plan is not acyclic.')
  }
  return ordered
}

function validateDependencies(dependencies) {
  const contracts = dependencies?.contracts
  const requiredContractFunctions = [
    'validateOrchestrationRequest',
    'validateTaskDag',
    'validateAgentRequest',
    'validateAgentResponse',
    'validateRunStateTransition',
    'validateTaskStateTransition',
    'validateOrchestrationEvent',
    'validateOrchestrationCheckpoint',
  ]
  const agentRegistry = dependencies?.agentRegistry
  if (
    !isRecord(contracts) ||
    requiredContractFunctions.some(
      (name) => typeof contracts[name] !== 'function',
    ) ||
    !isRecord(contracts.ORCHESTRATION_LIMITS) ||
    !isRecord(agentRegistry) ||
    typeof agentRegistry.verifyContextSnapshot !== 'function' ||
    typeof agentRegistry.createContextProjection !== 'function' ||
    typeof agentRegistry.prepareAgentInput !== 'function' ||
    typeof agentRegistry.validateOutput !== 'function' ||
    typeof dependencies.executeAgent !== 'function' ||
    (dependencies.onProgress !== undefined &&
      typeof dependencies.onProgress !== 'function')
  ) {
    throw new Error('The orchestration dependencies are unavailable.')
  }
  const timeoutMs = dependencies.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > MAX_TASK_TIMEOUT_MS
  ) {
    throw new Error('The orchestration task timeout is invalid.')
  }
  const now = dependencies.now ?? (() => new Date())
  if (typeof now !== 'function') {
    throw new Error('The orchestration clock is invalid.')
  }
  return {
    contracts,
    agentRegistry,
    executeAgent: dependencies.executeAgent,
    timeoutMs,
    now,
    onProgress: dependencies.onProgress,
  }
}

/**
 * @param {OrchestrationDependencies} dependencies
 */
function createAIOrchestrator(dependencies) {
  const {
    contracts,
    agentRegistry,
    executeAgent,
    timeoutMs,
    now,
    onProgress: defaultOnProgress,
  } = validateDependencies(dependencies)
  const activeByIdentity = new Map()
  const activeByRunId = new Map()
  let disposed = false
  const limits = contracts.ORCHESTRATION_LIMITS
  const maxPlannedTasksPerRun = Math.floor(
    (limits.maxAgentExecutions - 1 - limits.maxReviewerRevisions) / 2,
  )

  function currentTimestamp() {
    const value = now()
    const date = value instanceof Date ? value : new Date(value)
    if (Number.isNaN(date.getTime())) {
      throw new Error('The orchestration clock returned an invalid time.')
    }
    return date.toISOString()
  }

  function checkpointFor(record) {
    const tasks = record.orderedTasks.map((task) => ({
      id: task.id,
      role: task.role,
      dependsOn: task.dependsOn,
      status: record.taskStates.get(task.id) ?? 'queued',
      attemptCount: record.attemptCounts.get(task.id) ?? 0,
      revisionCount: record.taskRevisionCounts.get(task.id) ?? 0,
      sourceSnapshotId: record.contextSnapshot.contextId,
      sourceSnapshotHash: record.contextSnapshot.contextHash,
    }))
    return contracts.validateOrchestrationCheckpoint({
      version: 1,
      resumable: false,
      runId: record.request.runId,
      projectId: record.request.projectId,
      state: record.state ?? 'queued',
      sourceSnapshotId: record.contextSnapshot.contextId,
      sourceSnapshotHash: record.contextSnapshot.contextHash,
      plannedTaskCount: tasks.length,
      tasks,
      executionCount: record.executionCount,
      revisionCount: record.revisionCount,
      sequence: record.sequence,
      occurredAt: currentTimestamp(),
      events: record.checkpointEvents,
    })
  }

  function progressSnapshot(record) {
    return freezeJson({
      request: record.request,
      providerConfiguration: record.providerConfiguration,
      state: record.state ?? 'queued',
      taskPlan: record.taskPlan,
      taskStates: record.orderedTasks.map((task) => ({
        id: task.id,
        role: task.role,
        dependsOn: task.dependsOn,
        status: record.taskStates.get(task.id) ?? 'queued',
        attemptCount: record.attemptCounts.get(task.id) ?? 0,
        revisionCount: record.taskRevisionCounts.get(task.id) ?? 0,
      })),
      outcomes: record.orderedTasks.map((task) =>
        record.outcomes.get(task.id),
      ),
      executionCount: record.executionCount,
      revisionCount: record.revisionCount,
      sequence: record.sequence,
      events: record.events,
      checkpoint: checkpointFor(record),
      ...(record.failureCode ? { failureCode: record.failureCode } : {}),
      ...(record.state === 'completed'
        ? { finalResult: makeFinalResult(record) }
        : {}),
    })
  }

  function queueProgress(record, event) {
    const onProgress = record.onProgress ?? defaultOnProgress
    if (
      typeof onProgress !== 'function' ||
      record.persistenceDisabled ||
      record.persistenceError
    ) {
      return
    }
    let snapshot
    try {
      snapshot = progressSnapshot(record)
    } catch (error) {
      record.persistenceError = error
      record.controller.abort()
      return
    }
    record.persistenceChain = record.persistenceChain
      .then(() => onProgress(event, snapshot))
      .catch((error) => {
        record.persistenceError = error
        record.controller.abort()
      })
  }

  async function flushProgress(record) {
    await record.persistenceChain
    if (record.persistenceError) {
      throw new ExecutionFailure('persistence_failed')
    }
  }

  function appendEvent(record, event, notify = true) {
    if (record.events.length >= limits.maxCheckpointEvents) {
      throw new ExecutionFailure('limit_exceeded')
    }
    const { expectedHandoff, ...eventPayload } = event
    const normalized = contracts.validateOrchestrationEvent({
      ...eventPayload,
      runId: record.request.runId,
      sequence: record.sequence + 1,
      occurredAt: event.occurredAt ?? currentTimestamp(),
    }, expectedHandoff)
    const bytes = utf8ByteLength(JSON.stringify(normalized))
    const maxBytes =
      normalized.type === 'plan.ready'
        ? limits.maxResponseBytes + 4096
        : limits.maxEventDeltaBytes + 4096
    if (bytes > maxBytes) {
      throw new ExecutionFailure('limit_exceeded')
    }
    record.sequence = normalized.sequence
    record.events.push(normalized)
    if (notify) queueProgress(record, normalized)
    return normalized
  }

  function transitionRun(record, state) {
    contracts.validateRunStateTransition({ from: record.state, to: state })
    record.state = state
    appendEvent(record, { type: 'run.state', state })
  }

  function transitionTask(record, taskId, state) {
    const previous = record.taskStates.get(taskId)
    contracts.validateTaskStateTransition({ from: previous, to: state })
    record.taskStates.set(taskId, state)
    const event = appendEvent(
      record,
      { type: 'task.state', taskId, state },
      false,
    )
    record.checkpointEvents.push({
      sequence: event.sequence,
      taskId,
      from: previous,
      to: state,
      occurredAt: event.occurredAt,
    })
    queueProgress(record, event)
  }

  function appendRunError(record, code) {
    if (!record.failureCode) record.failureCode = code
    appendEvent(record, { type: 'run.error', code })
  }

  function makeAgentRequest(record, task, role, attempt, dependencyResults) {
    const identity = `${record.request.runId}\0${record.requestIdentity}\0${task.id}\0${role}\0${attempt}`
    const request = {
      runId: record.request.runId,
      requestId: createDeterministicUuid(identity),
      projectId: record.request.projectId,
      taskId: task.id,
      role,
      userRequest: record.request.userRequest,
      objective:
        role === 'planner'
          ? record.request.userRequest
          : role === 'reviewer'
          ? `Review the proposal for task "${task.title}".`
          : task.objective,
      attempt,
      context: agentRegistry.createContextProjection(
        record.contextSnapshot,
        role,
      ),
      dependencyResults,
    }
    return contracts.validateAgentRequest(request)
  }

  function validateAgentResult(response, request, task, role, revisionCount) {
    try {
      return agentRegistry.validateOutput(response, {
        runId: request.runId,
        requestId: request.requestId,
        projectId: request.projectId,
        taskId: request.taskId,
        role,
        sourceSnapshotId: request.context.sourceSnapshotId,
        sourceSnapshotHash: request.context.sourceSnapshotHash,
        ...(role === 'reviewer'
          ? {
              originalTaskRole: task.role,
              priorRevisionCount: revisionCount,
            }
          : {}),
      })
    } catch {
      throw new ExecutionFailure('invalid_response')
    }
  }

  function executeWithTimeout(record, preparedAgentInput, handoff) {
    return new Promise((resolve, reject) => {
      const controller = new AbortController()
      let settled = false
      let timer
      const finish = (callback, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        record.controller.signal.removeEventListener('abort', onParentAbort)
        callback(value)
      }
      const onParentAbort = () => {
        controller.abort()
        finish(reject, new ExecutionCancelled())
      }

      if (record.controller.signal.aborted) {
        onParentAbort()
        return
      }

      record.controller.signal.addEventListener('abort', onParentAbort, {
        once: true,
      })
      timer = setTimeout(() => {
        controller.abort()
        finish(reject, new ExecutionFailure('timeout'))
      }, timeoutMs)

      Promise.resolve()
        .then(() => executeAgent(preparedAgentInput.request, {
          signal: controller.signal,
          provider: record.providerConfiguration.provider,
          model: record.providerConfiguration.model,
          sourceSnapshot: record.contextSnapshot,
          agent: {
            agentId: preparedAgentInput.agentId,
            role: preparedAgentInput.role,
            schemaVersion: preparedAgentInput.schemaVersion,
            trustedInstructions: preparedAgentInput.trustedInstructions,
          },
          ...(handoff ? { handoff } : {}),
        }))
        .then(
          (value) => finish(resolve, value),
          (error) => {
            if (error?.code === 'cancelled') {
              finish(reject, new ExecutionCancelled())
              return
            }
            const reportedCode = EXECUTOR_ERROR_CODES.has(error?.code)
              ? error.code
              : 'provider_unavailable'
            const code =
              reportedCode === 'rate_limited'
                ? 'limit_exceeded'
                : ['unauthenticated', 'permission_denied', 'network'].includes(
                      reportedCode,
                    )
                  ? 'provider_unavailable'
                  : reportedCode
            finish(reject, new ExecutionFailure(code))
          },
        )
    })
  }

  async function runAgent(record, task, role, attempt, dependencies, handoff) {
    if (record.executionCount >= limits.maxAgentExecutions) {
      throw new ExecutionFailure('limit_exceeded')
    }
    if (record.controller.signal.aborted) throw new ExecutionCancelled()
    const request = makeAgentRequest(record, task, role, attempt, dependencies)
    let preparedAgentInput
    try {
      preparedAgentInput = agentRegistry.prepareAgentInput(
        request,
        record.contextSnapshot,
      )
    } catch {
      throw new ExecutionFailure('invalid_request')
    }
    record.executionCount += 1
    const rawResponse = await executeWithTimeout(
      record,
      preparedAgentInput,
      handoff,
    )
    if (record.controller.signal.aborted) throw new ExecutionCancelled()
    const response = validateAgentResult(
      rawResponse,
      preparedAgentInput.request,
      task,
      role,
      role === 'reviewer' ? record.revisionCount : handoff ? 1 : 0,
    )
    return { request: preparedAgentInput.request, response }
  }

  function dependencyResultsFor(record, task) {
    return task.dependsOn.map((dependencyId) => {
      const dependency = record.resultsByTask.get(dependencyId)
      if (!dependency) {
        throw new ExecutionFailure('state_conflict')
      }
      return {
        taskId: dependencyId,
        role: dependency.role,
        summary: dependency.response.summary,
        proposal: dependency.response.proposal,
      }
    })
  }

  function outcomeBytes(outcomes) {
    return utf8ByteLength(JSON.stringify(outcomes))
  }

  function setFailure(record, task, code) {
    const current = record.taskStates.get(task.id)
    const skipped = current === 'queued'
    record.outcomes.set(task.id, {
      taskId: task.id,
      role: task.role,
      status: skipped ? 'cancelled' : 'failed',
      error: {
        code,
        message: SAFE_ERRORS[code] ?? SAFE_ERRORS.provider_unavailable,
      },
    })
    if (skipped || current === 'running') {
      transitionTask(record, task.id, skipped ? 'cancelled' : 'failed')
    }
    appendRunError(record, code)
  }

  function failQueuedTasks(record, tasks, code) {
    for (const task of tasks) {
      if (record.taskStates.get(task.id) === 'queued') {
        setFailure(record, task, code)
      }
    }
  }

  function cancelQueuedTasks(record) {
    for (const task of record.orderedTasks) {
      if (record.taskStates.get(task.id) === 'queued') {
        record.outcomes.set(task.id, {
          taskId: task.id,
          role: task.role,
          status: 'cancelled',
          error: { code: 'cancelled', message: SAFE_ERRORS.cancelled },
        })
        transitionTask(record, task.id, 'cancelled')
      }
    }
  }

  function markCancelled(record, currentTask) {
    if (
      currentTask &&
      record.taskStates.get(currentTask.id) === 'running'
    ) {
      record.outcomes.set(currentTask.id, {
        taskId: currentTask.id,
        role: currentTask.role,
        status: 'cancelled',
        error: { code: 'cancelled', message: SAFE_ERRORS.cancelled },
      })
      transitionTask(record, currentTask.id, 'cancelled')
    }
    cancelQueuedTasks(record)
    if (record.state !== 'cancelled') {
      appendRunError(record, 'cancelled')
      transitionRun(record, 'cancelled')
    }
  }

  function makeFinalResult(record) {
    const result = {
      runId: record.request.runId,
      requestIdentity: record.requestIdentity,
      state: record.state,
      plannerSummary: record.plannerSummary,
      taskPlan: record.taskPlan,
      executionCount: record.executionCount,
      revisionCount: record.revisionCount,
      sequence: record.sequence,
      tasks: record.orderedTasks.map(
        (task) => record.outcomes.get(task.id),
      ),
      events: record.events,
    }
    const serialized = JSON.stringify(result)
    if (utf8ByteLength(serialized) > MAX_RUN_RESULT_BYTES) {
      throw new Error('The bounded orchestration result exceeded its limit.')
    }
    return freezeJson(result)
  }

  async function runRecord(record) {
    let currentTask
    try {
      if (record.controller.signal.aborted) {
        markCancelled(record)
        await flushProgress(record)
        return makeFinalResult(record)
      }

      transitionRun(record, 'planning')
      await flushProgress(record)
      const plannerTask = {
        id: 'planner',
        role: 'planner',
        title: 'Create a validated task plan',
        objective: record.request.userRequest,
        dependsOn: [],
      }
      const planResult = await runAgent(
        record,
        plannerTask,
        'planner',
        1,
        [],
      )
      await flushProgress(record)
      record.plannerSummary = planResult.response.summary
      let taskPlan
      try {
        taskPlan = contracts.validateTaskDag(
          planResult.response.proposal.tasks,
        )
      } catch {
        throw new ExecutionFailure('invalid_response')
      }
      if (taskPlan.length > maxPlannedTasksPerRun) {
        throw new ExecutionFailure('limit_exceeded')
      }
      record.taskPlan = taskPlan
      record.orderedTasks = topologicalOrder(taskPlan)
      for (const task of record.orderedTasks) {
        record.taskStates.set(task.id, null)
        record.attemptCounts.set(task.id, 0)
        record.taskRevisionCounts.set(task.id, 0)
        record.outcomes.set(task.id, {
          taskId: task.id,
          role: task.role,
          status: 'queued',
        })
      }
      appendEvent(record, {
        type: 'plan.ready',
        summary: record.plannerSummary,
        tasks: taskPlan,
      })
      for (const task of record.orderedTasks) {
        transitionTask(record, task.id, 'queued')
      }
      await flushProgress(record)
      transitionRun(record, 'running')
      await flushProgress(record)
      for (let index = 0; index < record.orderedTasks.length; index += 1) {
        const task = record.orderedTasks[index]
        if (record.controller.signal.aborted) {
          markCancelled(record, currentTask)
          break
        }

        const failedDependency = task.dependsOn.some(
          (dependencyId) => record.taskStates.get(dependencyId) !== 'completed',
        )
        if (failedDependency) {
          setFailure(record, task, 'state_conflict')
          continue
        }

        currentTask = task
        record.attemptCounts.set(task.id, 1)
        record.outcomes.set(task.id, {
          taskId: task.id,
          role: task.role,
          status: 'running',
        })
        transitionTask(record, task.id, 'running')
        await flushProgress(record)
        try {
          const dependenciesForTask = dependencyResultsFor(record, task)
          const initial = await runAgent(
            record,
            task,
            task.role,
            1,
            dependenciesForTask,
          )
          appendEvent(record, {
            type: 'agent.result',
            taskId: task.id,
            role: task.role,
            stage: 'specialist',
            summary: initial.response.summary,
          })
          await flushProgress(record)
          const reviewResult = await runAgent(
            record,
            task,
            'reviewer',
            1,
            [{
              taskId: task.id,
              role: task.role,
              summary: initial.response.summary,
              proposal: initial.response.proposal,
            }],
          )
          const review = reviewResult.response
          appendEvent(record, {
            type: 'agent.result',
            taskId: task.id,
            role: 'reviewer',
            stage: 'reviewer',
            summary: review.summary,
          })
          await flushProgress(record)
          const verdict = review.proposal.verdict
          if (
            (verdict === 'request-revision') !==
            (review.handoff !== undefined)
          ) {
            throw new ExecutionFailure('invalid_response')
          }

          let finalResponse = initial.response
          if (review.handoff) {
            const handoff = review.handoff
            record.revisionCount += 1
            record.attemptCounts.set(task.id, 2)
            record.taskRevisionCounts.set(task.id, 1)
            appendEvent(record, {
              type: 'agent.handoff',
              taskId: task.id,
              toRole: handoff.toRole,
              revision: 1,
              expectedHandoff: {
                taskId: task.id,
                originalTaskRole: task.role,
                priorRevisionCount: 0,
              },
            })
            await flushProgress(record)
            const revision = await runAgent(
              record,
              task,
              task.role,
              2,
              dependenciesForTask,
              handoff,
            )
            appendEvent(record, {
              type: 'agent.result',
              taskId: task.id,
              role: task.role,
              stage: 'revision',
              summary: revision.response.summary,
            })
            await flushProgress(record)
            finalResponse = revision.response
          }

          const outcome = {
            taskId: task.id,
            role: task.role,
            status: 'completed',
            response: finalResponse,
            review,
          }
          const proposedOutcomes = record.orderedTasks.map(
            (plannedTask) =>
              plannedTask.id === task.id
                ? outcome
                : record.outcomes.get(plannedTask.id),
          )
          if (outcomeBytes(proposedOutcomes) > MAX_RUN_RESULT_PAYLOAD_BYTES) {
            setFailure(record, task, 'limit_exceeded')
            failQueuedTasks(
              record,
              record.orderedTasks.slice(index + 1),
              'limit_exceeded',
            )
            break
          }

          record.outcomes.set(task.id, outcome)
          record.resultsByTask.set(task.id, {
            role: task.role,
            response: finalResponse,
          })
          transitionTask(record, task.id, 'completed')
          await flushProgress(record)
        } catch (error) {
          if (record.persistenceError) {
            throw new ExecutionFailure('persistence_failed')
          }
          if (error instanceof ExecutionCancelled || record.controller.signal.aborted) {
            markCancelled(record, currentTask)
            await flushProgress(record)
            break
          }
          const code =
            error instanceof ExecutionFailure
              ? error.code
              : 'provider_unavailable'
          setFailure(record, task, code)
          if (code === 'limit_exceeded') {
            failQueuedTasks(
              record,
              record.orderedTasks.slice(index + 1),
              code,
            )
            break
          }
        } finally {
          currentTask = undefined
        }
      }

      if (record.state !== 'cancelled') {
        const hasFailure = record.orderedTasks.some(
          (task) => record.taskStates.get(task.id) === 'failed',
        )
        if (hasFailure) {
          transitionRun(record, 'failed')
        } else {
          transitionRun(record, 'reviewing')
          transitionRun(record, 'completed')
        }
      }
      await flushProgress(record)
    } catch (error) {
      if (
        error instanceof ExecutionFailure &&
        error.code === 'persistence_failed'
      ) {
        record.persistenceDisabled = true
        if (
          record.state === 'completed' &&
          record.events[record.events.length - 1]?.type === 'run.state' &&
          record.events[record.events.length - 1]?.state === 'completed'
        ) {
          record.events.pop()
          record.sequence -= 1
        }
        record.failureCode = 'persistence_failed'
        record.state = 'failed'
        record.controller.abort()
        for (const task of record.orderedTasks) {
          const taskState = record.taskStates.get(task.id)
          if (taskState === 'queued' || taskState === 'running') {
            record.taskStates.set(task.id, taskState === 'running' ? 'failed' : 'cancelled')
            record.outcomes.set(task.id, {
              taskId: task.id,
              role: task.role,
              status: taskState === 'running' ? 'failed' : 'cancelled',
              error: {
                code: 'persistence_failed',
                message: SAFE_ERRORS.persistence_failed,
              },
            })
          }
        }
        record.events.push(contracts.validateOrchestrationEvent({
          type: 'run.error',
          runId: record.request.runId,
          sequence: record.sequence + 1,
          code: 'persistence_failed',
          occurredAt: currentTimestamp(),
        }))
        record.sequence += 1
        record.events.push(contracts.validateOrchestrationEvent({
          type: 'run.state',
          runId: record.request.runId,
          sequence: record.sequence + 1,
          state: 'failed',
          occurredAt: currentTimestamp(),
        }))
        record.sequence += 1
      } else if (record.controller.signal.aborted) {
        markCancelled(record, currentTask)
        await flushProgress(record)
      } else {
        const code =
          error instanceof ExecutionFailure
            ? error.code
            : 'state_conflict'
        record.failureCode = code
        if (currentTask && record.taskStates.get(currentTask.id) === 'running') {
          setFailure(record, currentTask, code)
        }
        failQueuedTasks(record, record.orderedTasks, code)
        if (record.state !== 'failed' && record.state !== 'cancelled') {
          appendRunError(record, code)
          transitionRun(record, 'failed')
        }
        await flushProgress(record)
      }
    } finally {
      record.terminal = true
      activeByIdentity.delete(record.requestIdentity)
      activeByRunId.delete(record.request.runId)
    }
    return makeFinalResult(record)
  }

  /**
   * @param {OrchestrationInput} input
   */
  function start(input, callbacks = {}) {
    if (disposed) throw new Error('The orchestration runtime is disposed.')
    assertExactKeys(callbacks, ['onProgress'], 'Orchestration callbacks')
    if (
      callbacks.onProgress !== undefined &&
      typeof callbacks.onProgress !== 'function'
    ) {
      throw new Error('The orchestration progress callback is invalid.')
    }
    assertExactKeys(
      input,
      ['request', 'contextSnapshot', 'providerConfiguration'],
      'Orchestration input',
    )
    const request = contracts.validateOrchestrationRequest(input.request)
    assertExactKeys(
      input.providerConfiguration,
      ['provider', 'model'],
      'Provider configuration',
    )
    if (
      !SUPPORTED_PROVIDERS.has(input.providerConfiguration.provider) ||
      typeof input.providerConfiguration.model !== 'string' ||
      input.providerConfiguration.model.trim().length === 0 ||
      input.providerConfiguration.model.length > 128
    ) {
      throw new Error('The orchestration provider configuration is invalid.')
    }
    const contextSnapshot = agentRegistry.verifyContextSnapshot(
      input.contextSnapshot,
    )
    if (contextSnapshot.projectId !== request.projectId) {
      throw new Error('The context snapshot does not match the orchestration project.')
    }
    const identitySource = stableStringify({
      projectId: request.projectId,
      userRequest: request.userRequest,
      selectedFiles: request.selectedFiles ?? [],
      providerConfiguration: input.providerConfiguration,
    })
    const requestIdentity = createHash('sha256')
      .update(identitySource, 'utf8')
      .digest('hex')
    if (activeByIdentity.has(requestIdentity) || activeByRunId.has(request.runId)) {
      throw new Error('An identical orchestration run is already active.')
    }

    const controller = new AbortController()
    const record = {
      request,
      providerConfiguration: Object.freeze({
        provider: input.providerConfiguration.provider,
        model: input.providerConfiguration.model,
      }),
      requestIdentity,
      onProgress: callbacks.onProgress,
      contextSnapshot,
      taskPlan: [],
      plannerSummary: undefined,
      orderedTasks: [],
      state: null,
      sequence: 0,
      events: [],
      checkpointEvents: [],
      executionCount: 0,
      revisionCount: 0,
      controller,
      terminal: false,
      taskStates: new Map(),
      attemptCounts: new Map(),
      taskRevisionCounts: new Map(),
      outcomes: new Map(),
      resultsByTask: new Map(),
      persistenceChain: Promise.resolve(),
      persistenceError: undefined,
      persistenceDisabled: false,
      failureCode: undefined,
    }
    transitionRun(record, 'queued')

    activeByIdentity.set(requestIdentity, record)
    activeByRunId.set(request.runId, record)
    const result = Promise.resolve().then(() => runRecord(record))
    return Object.freeze({
      requestIdentity,
      result,
      cancel: () => {
        if (record.terminal || controller.signal.aborted) return false
        controller.abort()
        return true
      },
    })
  }

  function dispose() {
    if (disposed) return
    disposed = true
    for (const record of activeByIdentity.values()) record.controller.abort()
  }

  return Object.freeze({
    start,
    dispose,
    getActiveRunCount: () => activeByIdentity.size,
  })
}

module.exports = {
  createAIOrchestrator,
}
