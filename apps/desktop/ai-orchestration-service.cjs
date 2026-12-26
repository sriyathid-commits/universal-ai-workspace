const { randomUUID, createHash } = require('node:crypto')

const PROVIDERS = new Set(['openai', 'anthropic', 'gemini', 'local'])
const RUN_STATES = new Set([
  'queued',
  'planning',
  'running',
  'reviewing',
  'paused',
  'interrupted',
  'completed',
  'failed',
  'cancelled',
])
const MAX_HISTORY = 50
const MAX_OWNER_CACHE = 100
const ORCHESTRATION_ERROR_CODES = new Set([
  'invalid_request',
  'invalid_response',
  'limit_exceeded',
  'persistence_failed',
  'state_conflict',
  'provider_unavailable',
  'timeout',
  'cancelled',
  'interrupted',
])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertExactKeys(value, keys, label) {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => !keys.includes(key))
  ) {
    throw new Error(`${label} contains unsupported fields.`)
  }
}

function byteLength(value) {
  return Buffer.byteLength(value, 'utf8')
}

function safeJson(value, label) {
  let serialized
  try {
    serialized = JSON.stringify(value)
  } catch {
    throw new Error(`${label} is invalid.`)
  }
  if (typeof serialized !== 'string') {
    throw new Error(`${label} is invalid.`)
  }
  return serialized
}

function parseJson(value, label) {
  if (typeof value !== 'string') throw new Error(`${label} is invalid.`)
  try {
    return JSON.parse(value)
  } catch {
    throw new Error(`${label} is invalid.`)
  }
}

function identityFor(request, provider, model) {
  return createHash('sha256')
    .update(
      safeJson(
        {
          projectId: request.projectId,
          userRequest: request.userRequest,
          selectedFiles: request.selectedFiles ?? [],
          provider,
          model,
        },
        'Orchestration identity',
      ),
      'utf8',
    )
    .digest('hex')
}

function safeStatus(record, validated) {
  return Object.freeze({
    runId: record.runId,
    projectId: record.projectId,
    userRequest: record.userRequest,
    provider: record.provider,
    model: record.model,
    state: record.state,
    taskPlan: validated.taskPlan,
    taskStates: validated.taskStates,
    outcomes: validated.outcomes,
    sequence: validated.checkpoint?.sequence ?? 0,
    ...(validated.finalResult === undefined
      ? {}
      : { finalResult: validated.finalResult }),
    ...(record.failureCode ? { failureCode: record.failureCode } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.completedAt ? { completedAt: record.completedAt } : {}),
  })
}

function createAIOrchestrationService(dependencies) {
  const {
    store,
    contextService,
    orchestrator,
    agentRegistry,
    contracts,
    containsCredentialLikeContent,
    validateProviderConfiguration,
    canSend = () => true,
    now = () => new Date(),
  } = dependencies ?? {}
  if (
    !store?.projects ||
    typeof store.projects.getById !== 'function' ||
    !store.orchestrationRuns ||
    typeof store.orchestrationRuns.create !== 'function' ||
    typeof store.orchestrationRuns.update !== 'function' ||
    typeof store.orchestrationRuns.getById !== 'function' ||
    typeof store.orchestrationRuns.listByProject !== 'function' ||
    typeof store.orchestrationRuns.listActive !== 'function' ||
    typeof contextService?.assemble !== 'function' ||
    typeof orchestrator?.start !== 'function' ||
    typeof agentRegistry?.verifyContextSnapshot !== 'function' ||
    typeof agentRegistry?.validateOutput !== 'function' ||
    typeof contracts?.validateOrchestrationRequest !== 'function' ||
    typeof contracts?.validateTaskDag !== 'function' ||
    typeof contracts?.validateOrchestrationCheckpoint !== 'function' ||
    typeof contracts?.validateOrchestrationEvent !== 'function' ||
    typeof containsCredentialLikeContent !== 'function' ||
    typeof validateProviderConfiguration !== 'function' ||
    typeof canSend !== 'function' ||
    typeof now !== 'function'
  ) {
    throw new Error('Orchestration service dependencies are unavailable.')
  }

  const activeRuns = new Map()
  const activeRequestKeys = new Map()
  const ownerStates = new Map()
  const recentOwners = new Map()
  const volatileStatuses = new Map()
  let disposed = false

  function timestamp() {
    const value = now()
    const date = value instanceof Date ? value : new Date(value)
    if (Number.isNaN(date.getTime())) {
      throw new Error('The orchestration clock is invalid.')
    }
    return date.toISOString()
  }

  function rememberOwner(runId, owner) {
    recentOwners.delete(runId)
    recentOwners.set(runId, owner)
    while (recentOwners.size > MAX_OWNER_CACHE) {
      recentOwners.delete(recentOwners.keys().next().value)
    }
  }

  function ownerIsAlive(owner) {
    try {
      return (
        owner &&
        typeof owner.isDestroyed === 'function' &&
        !owner.isDestroyed() &&
        canSend(owner)
      )
    } catch {
      return false
    }
  }

  function detachOwner(owner) {
    const state = ownerStates.get(owner)
    if (!state) return
    ownerStates.delete(owner)
    owner.removeListener?.('destroyed', state.onDestroyed)
    owner.removeListener?.('did-start-navigation', state.onNavigation)
    for (const runId of state.runIds) {
      activeRuns.get(runId)?.handle.cancel()
      state.subscriptions.delete(runId)
    }
    state.runIds.clear()
    state.subscriptions.clear()
  }

  function attachOwner(owner) {
    if (!owner || typeof owner.on !== 'function') {
      throw new Error('The orchestration renderer is unavailable.')
    }
    if (ownerStates.has(owner)) return ownerStates.get(owner)
    const state = {
      runIds: new Set(),
      subscriptions: new Set(),
      onDestroyed: () => detachOwner(owner),
      onNavigation: (_event, _url, _inPlace, isMainFrame) => {
        if (isMainFrame !== false) detachOwner(owner)
      },
    }
    ownerStates.set(owner, state)
    owner.on('destroyed', state.onDestroyed)
    owner.on('did-start-navigation', state.onNavigation)
    if (owner.isDestroyed?.()) detachOwner(owner)
    return state
  }

  function validateSnapshot(run, snapshot) {
    assertExactKeys(
      snapshot,
      [
        'request',
        'providerConfiguration',
        'state',
        'taskPlan',
        'taskStates',
        'outcomes',
        'executionCount',
        'revisionCount',
        'sequence',
        'events',
        'checkpoint',
        'failureCode',
        'finalResult',
      ],
      'Orchestration progress snapshot',
    )
    if (
      snapshot.request.runId !== run.runId ||
      snapshot.request.projectId !== run.projectId ||
      snapshot.request.userRequest !== run.userRequest ||
      snapshot.providerConfiguration.provider !== run.provider ||
      snapshot.providerConfiguration.model !== run.model ||
      !RUN_STATES.has(snapshot.state)
    ) {
      throw new Error('Orchestration progress does not match its stored run.')
    }
    assertExactKeys(
      snapshot.request,
      ['runId', 'projectId', 'userRequest', 'selectedFiles'],
      'Orchestration request',
    )
    assertExactKeys(
      snapshot.providerConfiguration,
      ['provider', 'model'],
      'Provider configuration',
    )
    const serialized = safeJson(snapshot, 'Orchestration progress snapshot')
    if (containsCredentialLikeContent(serialized)) {
      throw new Error('Credential-like content cannot be persisted.')
    }
    const checkpoint = contracts.validateOrchestrationCheckpoint(
      snapshot.checkpoint,
    )
    if (
      checkpoint.runId !== run.runId ||
      checkpoint.projectId !== run.projectId ||
      checkpoint.state !== snapshot.state ||
      byteLength(JSON.stringify(checkpoint)) >
        contracts.ORCHESTRATION_LIMITS.maxCheckpointBytes
    ) {
      throw new Error('The orchestration checkpoint is inconsistent.')
    }
    const taskPlan =
      snapshot.taskPlan.length === 0
        ? Object.freeze([])
        : contracts.validateTaskDag(snapshot.taskPlan)
    if (
      !Array.isArray(snapshot.taskStates) ||
      snapshot.taskStates.length !== taskPlan.length ||
      !Array.isArray(snapshot.outcomes) ||
      snapshot.outcomes.length !== taskPlan.length
    ) {
      throw new Error('Orchestration task progress is inconsistent.')
    }
    const taskById = new Map(taskPlan.map((task) => [task.id, task]))
    const seenTaskStates = new Set()
    const taskStates = snapshot.taskStates.map((taskState) => {
      const task = taskById.get(taskState?.id)
      if (!task || seenTaskStates.has(task.id)) {
        throw new Error('An orchestration task state is unknown or duplicated.')
      }
      seenTaskStates.add(task.id)
      assertExactKeys(
        taskState,
        ['id', 'role', 'dependsOn', 'status', 'attemptCount', 'revisionCount'],
        'Orchestration task state',
      )
      if (
        taskState.id !== task.id ||
        taskState.role !== task.role ||
        safeJson(taskState.dependsOn, 'Task dependencies') !==
          safeJson(task.dependsOn, 'Task dependencies') ||
        !['queued', 'running', 'paused', 'completed', 'failed', 'cancelled', 'interrupted'].includes(
          taskState.status,
        ) ||
        !Number.isInteger(taskState.attemptCount) ||
        taskState.attemptCount < 0 ||
        taskState.attemptCount > 2 ||
        ![0, 1].includes(taskState.revisionCount)
      ) {
        throw new Error('An orchestration task state is invalid.')
      }
      const checkpointTask = checkpoint.tasks.find(
        (candidate) => candidate.id === task.id,
      )
      if (
        checkpointTask?.id !== task.id ||
        checkpointTask.status !== taskState.status ||
        checkpointTask.attemptCount !== taskState.attemptCount ||
        checkpointTask.revisionCount !== taskState.revisionCount
      ) {
        throw new Error('The task state conflicts with its checkpoint.')
      }
      return Object.freeze({ ...taskState })
    })
    const seenOutcomes = new Set()
    const outcomes = snapshot.outcomes.map((outcome) => {
      const task = taskById.get(outcome?.taskId)
      if (!task || seenOutcomes.has(task.id)) {
        throw new Error('An orchestration task outcome is unknown or duplicated.')
      }
      seenOutcomes.add(task.id)
      if (!isRecord(outcome) || outcome.taskId !== task.id || outcome.role !== task.role) {
        throw new Error('An orchestration task outcome is invalid.')
      }
      if (outcome.status === 'completed') {
        assertExactKeys(
          outcome,
          ['taskId', 'role', 'status', 'response', 'review'],
          'Completed task outcome',
        )
        const source = checkpoint
        const expected = (role, extra = {}) => ({
          runId: run.runId,
          requestId: undefined,
          projectId: run.projectId,
          taskId: task.id,
          role,
          sourceSnapshotId: source.sourceSnapshotId,
          sourceSnapshotHash: source.sourceSnapshotHash,
          ...extra,
        })
        const response = outcome.response
        const review = outcome.review
        const validatedResponse = agentRegistry.validateOutput(response, {
          ...expected(task.role),
          requestId: response.requestId,
        })
        const validatedReview = agentRegistry.validateOutput(review, {
          ...expected('reviewer', {
            originalTaskRole: task.role,
            priorRevisionCount: 0,
          }),
          requestId: review.requestId,
        })
        if (
          validatedResponse.role !== task.role ||
          validatedReview.role !== 'reviewer'
        ) {
          throw new Error('An orchestration outcome has an unsupported role.')
        }
        return Object.freeze({
          taskId: task.id,
          role: task.role,
          status: 'completed',
          response: validatedResponse,
          review: validatedReview,
        })
      }
      const hasError = outcome.status === 'failed' || outcome.status === 'cancelled'
      assertExactKeys(
        outcome,
        hasError
          ? ['taskId', 'role', 'status', 'error']
          : ['taskId', 'role', 'status'],
        'Unsuccessful task outcome',
      )
      if (
        !['queued', 'running', 'failed', 'cancelled'].includes(outcome.status) ||
        (hasError &&
          (!isRecord(outcome.error) ||
            Object.keys(outcome.error).some(
              (key) => !['code', 'message'].includes(key),
            ) ||
            typeof outcome.error.code !== 'string' ||
            !ORCHESTRATION_ERROR_CODES.has(outcome.error.code) ||
            typeof outcome.error.message !== 'string' ||
            outcome.error.message.length > 256))
      ) {
        throw new Error('An orchestration task error is invalid.')
      }
      if (!hasError) {
        return Object.freeze({
          taskId: task.id,
          role: task.role,
          status: outcome.status,
        })
      }
      return Object.freeze({
        taskId: task.id,
        role: task.role,
        status: outcome.status,
        error: Object.freeze({
          code: outcome.error.code,
          message: outcome.error.message,
        }),
      })
    })
    if (!Array.isArray(snapshot.events)) {
      throw new Error('Orchestration event history is invalid.')
    }
    for (const event of snapshot.events) {
      contracts.validateOrchestrationEvent(event)
    }
    const finalResult =
      snapshot.finalResult === undefined
        ? undefined
        : validateFinalResult(snapshot.finalResult, run, taskPlan, outcomes)
    return Object.freeze({
      checkpoint,
      taskPlan,
      taskStates: Object.freeze(taskStates),
      outcomes: Object.freeze(outcomes),
      finalResult,
      events: Object.freeze(snapshot.events.slice(-64)),
    })
  }

  function validateFinalResult(value, run, taskPlan, outcomes) {
    assertExactKeys(
      value,
      [
        'runId',
        'requestIdentity',
        'state',
        'plannerSummary',
        'taskPlan',
        'executionCount',
        'revisionCount',
        'sequence',
        'tasks',
        'events',
      ],
      'Orchestration final result',
    )
    if (
      value.runId !== run.runId ||
      value.state !== 'completed' ||
      !/^[0-9a-f]{64}$/i.test(value.requestIdentity) ||
      typeof value.plannerSummary !== 'string' ||
      byteLength(value.plannerSummary) > contracts.ORCHESTRATION_LIMITS.maxSummaryBytes ||
      !Number.isInteger(value.executionCount) ||
      value.executionCount < 1 ||
      value.executionCount > contracts.ORCHESTRATION_LIMITS.maxAgentExecutions ||
      !Number.isInteger(value.revisionCount) ||
      value.revisionCount < 0 ||
      value.revisionCount > contracts.ORCHESTRATION_LIMITS.maxReviewerRevisions ||
      !Number.isSafeInteger(value.sequence) ||
      !Array.isArray(value.tasks) ||
      value.tasks.length !== taskPlan.length ||
      !Array.isArray(value.events) ||
      value.events.length > contracts.ORCHESTRATION_LIMITS.maxCheckpointEvents ||
      safeJson(contracts.validateTaskDag(value.taskPlan), 'Final task plan') !==
        safeJson(taskPlan, 'Stored task plan')
    ) {
      throw new Error('The orchestration final result is invalid.')
    }
    for (const event of value.events) {
      contracts.validateOrchestrationEvent(event)
    }
    if (
      value.events.some((event, index) =>
        index > 0 && value.events[index - 1].sequence >= event.sequence,
      )
    ) {
      throw new Error('Final result event order is invalid.')
    }
    if (
      value.tasks.some((task) => {
        const expected = outcomes.find((candidate) => candidate.taskId === task.taskId)
        if (!expected) return true
        return (
          task.taskId !== expected.taskId ||
          task.role !== expected.role ||
          task.status !== expected.status ||
          (task.status === 'completed' &&
            (safeJson(task.response, 'Final task response') !==
              safeJson(expected.response, 'Stored task response') ||
              safeJson(task.review, 'Final task review') !==
                safeJson(expected.review, 'Stored task review')))
        )
      })
    ) {
      throw new Error('The final result conflicts with stored task outcomes.')
    }
    const finalJson = safeJson(value, 'Orchestration final result')
    if (byteLength(finalJson) > 1024 * 1024 || containsCredentialLikeContent(finalJson)) {
      throw new Error('The orchestration final result is unsafe to persist.')
    }
    return Object.freeze({
      runId: value.runId,
      requestIdentity: value.requestIdentity,
      state: value.state,
      plannerSummary: value.plannerSummary,
      taskPlan,
      executionCount: value.executionCount,
      revisionCount: value.revisionCount,
      sequence: value.sequence,
      tasks: Object.freeze(outcomes),
      events: Object.freeze(value.events.slice(-64)),
    })
  }

  function recordFromSnapshot(run, snapshot, validated) {
    const terminal = ['completed', 'failed', 'cancelled'].includes(snapshot.state)
    const finalResultJson =
      snapshot.state === 'completed' && validated.finalResult
        ? safeJson(snapshot.finalResult, 'Orchestration final result')
        : undefined
    return {
      ...run,
      state: snapshot.state,
      taskPlanJson: safeJson(validated.taskPlan, 'Orchestration task plan'),
      taskStatesJson: safeJson(validated.taskStates, 'Orchestration task states'),
      outcomesJson: safeJson(validated.outcomes, 'Orchestration outcomes'),
      checkpoint: safeJson(validated.checkpoint, 'Orchestration checkpoint'),
      ...(finalResultJson === undefined ? {} : { finalResultJson }),
      ...(snapshot.failureCode ? { failureCode: snapshot.failureCode } : {}),
      updatedAt: timestamp(),
      ...(terminal ? { completedAt: timestamp() } : {}),
    }
  }

  function requestConversation(run) {
    return {
      id: `${run.runId}-request`,
      projectId: run.projectId,
      role: 'user',
      content: run.userRequest,
      provider: run.provider,
      model: run.model,
      source: 'orchestration',
      createdAt: run.createdAt,
      updatedAt: run.createdAt,
    }
  }

  function finalConversation(run, result) {
    const summaries = result.tasks
      .filter((task) => task.status === 'completed')
      .map((task) => `${task.role}: ${task.response.summary}`)
    const content = [result.plannerSummary, ...summaries]
      .filter((value) => typeof value === 'string' && value.length > 0)
      .join('\n\n')
    if (containsCredentialLikeContent(content)) {
      throw new Error('Credential-like content cannot be persisted.')
    }
    const bytes = Buffer.from(content, 'utf8')
    let end = Math.min(bytes.length, 32 * 1024)
    while (end > 0 && end < bytes.length && (bytes[end] & 0xc0) === 0x80) {
      end -= 1
    }
    const bounded = bytes.subarray(0, end).toString('utf8')
    return {
      id: `${run.runId}-final`,
      projectId: run.projectId,
      role: 'assistant',
      content: bounded,
      provider: run.provider,
      model: run.model,
      source: 'orchestration',
      createdAt: timestamp(),
      updatedAt: timestamp(),
    }
  }

  async function markInterrupted(run) {
    const checkpoint = contracts.validateOrchestrationCheckpoint(
      parseJson(run.checkpoint, 'Orchestration checkpoint'),
    )
    const latest = new Map()
    for (const event of checkpoint.events) latest.set(event.taskId, event)
    const events = [...latest.values()].sort(
      (left, right) => left.sequence - right.sequence,
    )
    let sequence = checkpoint.sequence
    const tasks = checkpoint.tasks.map((task) => {
      if (task.status !== 'running') return task
      sequence += 1
      events.push({
        sequence,
        taskId: task.id,
        from: 'running',
        to: 'interrupted',
        occurredAt: timestamp(),
      })
      return { ...task, status: 'interrupted' }
    })
    const interruptedCheckpoint = contracts.validateOrchestrationCheckpoint({
      ...checkpoint,
      state: 'interrupted',
      tasks,
      sequence,
      occurredAt: timestamp(),
      events: events.slice(-64),
    })
    const taskPlan = parseJson(run.taskPlanJson, 'Orchestration task plan')
    const taskStates = parseJson(run.taskStatesJson, 'Orchestration task states')
    const outcomes = parseJson(run.outcomesJson, 'Orchestration outcomes').map(
      (outcome) =>
        ['queued', 'running'].includes(outcome.status)
          ? {
              taskId: outcome.taskId,
              role: outcome.role,
              status: 'cancelled',
              error: {
                code: 'interrupted',
                message: 'The application stopped before this task completed.',
              },
            }
          : outcome,
    )
    const nextTaskStates = taskStates.map((task) =>
      task.status === 'running' ? { ...task, status: 'interrupted' } : task,
    )
    return store.orchestrationRuns.update({
      ...run,
      state: 'interrupted',
      taskPlanJson: safeJson(taskPlan, 'Orchestration task plan'),
      taskStatesJson: safeJson(nextTaskStates, 'Orchestration task states'),
      outcomesJson: safeJson(outcomes, 'Orchestration outcomes'),
      checkpoint: safeJson(interruptedCheckpoint, 'Orchestration checkpoint'),
      failureCode: 'interrupted',
      updatedAt: timestamp(),
      completedAt: timestamp(),
    })
  }

  async function recoverInterruptedRuns() {
    const records = await store.orchestrationRuns.listActive()
    for (const record of records) {
      try {
        validatePersistedRun(record)
        await markInterrupted(record)
      } catch {
        await store.orchestrationRuns.update({
          ...record,
          state: 'interrupted',
          failureCode: 'interrupted',
          updatedAt: timestamp(),
          completedAt: timestamp(),
        })
      }
    }
  }

  function validatePersistedRun(run) {
    if (
      !isRecord(run) ||
      !RUN_STATES.has(run.state) ||
      !PROVIDERS.has(run.provider) ||
      typeof run.userRequest !== 'string' ||
      containsCredentialLikeContent(run.userRequest)
    ) {
      throw new Error('The stored orchestration run is invalid.')
    }
    const checkpoint = contracts.validateOrchestrationCheckpoint(
      parseJson(run.checkpoint, 'Orchestration checkpoint'),
    )
    const taskPlanRaw = parseJson(run.taskPlanJson, 'Orchestration task plan')
    const taskPlan =
      taskPlanRaw.length === 0
        ? []
        : contracts.validateTaskDag(taskPlanRaw)
    const taskStates = parseJson(run.taskStatesJson, 'Orchestration task states')
    const outcomes = parseJson(run.outcomesJson, 'Orchestration outcomes')
    if (
      checkpoint.runId !== run.runId ||
      checkpoint.projectId !== run.projectId ||
      checkpoint.state !== run.state ||
      checkpoint.plannedTaskCount !== taskPlan.length ||
      !Array.isArray(taskStates) ||
      !Array.isArray(outcomes) ||
      taskStates.length !== taskPlan.length ||
      outcomes.length !== taskPlan.length
    ) {
      throw new Error('The stored orchestration run is inconsistent.')
    }
    const finalResult =
      run.finalResultJson === undefined
        ? undefined
        : parseJson(run.finalResultJson, 'Orchestration final result')
    if (
      run.state === 'completed' &&
      (!finalResult || finalResult.state !== 'completed')
    ) {
      throw new Error('The completed orchestration result is missing.')
    }
    if (run.state !== 'completed' && finalResult !== undefined) {
      throw new Error('A non-completed run contains a final result.')
    }
    const snapshot = {
      request: {
        runId: run.runId,
        projectId: run.projectId,
        userRequest: run.userRequest,
      },
      providerConfiguration: {
        provider: run.provider,
        model: run.model,
      },
      state: run.state,
      taskPlan,
      taskStates,
      outcomes,
      executionCount: checkpoint.executionCount,
      revisionCount: checkpoint.revisionCount,
      sequence: checkpoint.sequence,
      events: finalResult?.events ?? [],
      checkpoint,
      ...(run.failureCode ? { failureCode: run.failureCode } : {}),
      ...(finalResult ? { finalResult } : {}),
    }
    const validated = validateSnapshot(run, snapshot)
    return safeStatus(run, validated)
  }

  async function start(owner, payload) {
    if (disposed) throw new Error('Orchestration is shutting down.')
    assertExactKeys(
      payload,
      ['projectId', 'userRequest', 'provider', 'model'],
      'Orchestration start request',
    )
    if (
      typeof payload.projectId !== 'string' ||
      payload.projectId.length > 128 ||
      !PROVIDERS.has(payload.provider) ||
      typeof payload.model !== 'string' ||
      payload.model.trim().length === 0 ||
      payload.model.length > 128
    ) {
      throw new Error('The orchestration start request is invalid.')
    }
    const request = contracts.validateOrchestrationRequest({
      runId: randomUUID(),
      projectId: payload.projectId,
      userRequest: payload.userRequest,
    })
    if (containsCredentialLikeContent(request.userRequest)) {
      throw new Error('Remove credential-like content from the request.')
    }
    const key = identityFor(request, payload.provider, payload.model)
    if (activeRequestKeys.has(key)) {
      throw new Error('An identical orchestration run is already active.')
    }
    activeRequestKeys.set(key, request.runId)
    let project
    let contextSnapshot
    try {
      if (
        !(await validateProviderConfiguration(
          payload.provider,
          payload.model,
        ))
      ) {
        throw new Error('Select a configured provider and model.')
      }
      project = await store.projects.getById(request.projectId)
      if (!project || typeof project.rootPath !== 'string') {
        throw new Error('Import a project before starting an orchestration run.')
      }
      contextSnapshot = agentRegistry.verifyContextSnapshot(
        await contextService.assemble({
          projectId: project.id,
          role: 'planner',
        }),
      )
      if (contextSnapshot.projectId !== project.id) {
        throw new Error('The project context could not be verified.')
      }
    } catch (error) {
      activeRequestKeys.delete(key)
      throw error
    }
    const createdAt = timestamp()
    const run = {
      runId: request.runId,
      projectId: request.projectId,
      userRequest: request.userRequest,
      provider: payload.provider,
      model: payload.model,
      state: 'queued',
      taskPlanJson: '[]',
      taskStatesJson: '[]',
      outcomesJson: '[]',
      checkpoint: safeJson(
        contracts.validateOrchestrationCheckpoint({
          version: 1,
          resumable: false,
          runId: request.runId,
          projectId: request.projectId,
          state: 'queued',
          sourceSnapshotId: contextSnapshot.contextId,
          sourceSnapshotHash: contextSnapshot.contextHash,
          plannedTaskCount: 0,
          tasks: [],
          executionCount: 0,
          revisionCount: 0,
          sequence: 0,
          occurredAt: createdAt,
          events: [],
        }),
        'Orchestration checkpoint',
      ),
      createdAt,
      updatedAt: createdAt,
    }
    const ownerState = attachOwner(owner)
    try {
      await store.orchestrationRuns.create(run, requestConversation(run))
      const active = {
        run,
        owner,
        key,
        handle: undefined,
        events: [],
        subscriptions: new Set(),
        latestStatus: safeStatus(run, {
          taskPlan: [],
          taskStates: [],
          outcomes: [],
        }),
        persistenceError: undefined,
      }
      activeRuns.set(run.runId, active)
      ownerState.runIds.add(run.runId)
      rememberOwner(run.runId, owner)
      const handle = orchestrator.start(
        {
          request,
          contextSnapshot,
          providerConfiguration: {
            provider: payload.provider,
            model: payload.model,
          },
        },
        {
          onProgress: async (event, snapshot) => {
            try {
              const validated = validateSnapshot(run, snapshot)
              const next = recordFromSnapshot(run, snapshot, validated)
              let completionEntry
              if (snapshot.state === 'completed') {
                completionEntry = finalConversation(
                  run,
                  validated.finalResult,
                )
              }
              await store.orchestrationRuns.update(next, completionEntry)
              active.run = next
              active.events = validated.events
              active.latestStatus = safeStatus(next, validated)
              for (const subscriber of active.subscriptions) {
                if (!ownerIsAlive(subscriber)) {
                  active.subscriptions.delete(subscriber)
                  continue
                }
                subscriber.send('workspace:orchestration-event', event)
              }
            } catch (error) {
              active.persistenceError = error
              throw error
            }
          },
        },
      )
      active.handle = handle
      void handle.result.then(
        (result) => {
          if (active.persistenceError) {
            active.latestStatus = Object.freeze({
              ...active.latestStatus,
              state: 'failed',
              failureCode: 'persistence_failed',
              updatedAt: timestamp(),
              completedAt: timestamp(),
            })
            volatileStatuses.set(run.runId, active.latestStatus)
          } else if (result.state === 'completed') {
            volatileStatuses.delete(run.runId)
          }
          activeRequestKeys.delete(key)
          activeRuns.delete(run.runId)
          ownerState.runIds.delete(run.runId)
          rememberOwner(run.runId, owner)
        },
        () => {
          activeRequestKeys.delete(key)
          activeRuns.delete(run.runId)
          ownerState.runIds.delete(run.runId)
          active.latestStatus = Object.freeze({
            ...active.latestStatus,
            state: 'failed',
            failureCode: 'provider_unavailable',
            updatedAt: timestamp(),
            completedAt: timestamp(),
          })
          volatileStatuses.set(run.runId, active.latestStatus)
          rememberOwner(run.runId, owner)
        },
      )
      return { runId: run.runId }
    } catch {
      activeRequestKeys.delete(key)
      ownerState.runIds.delete(run.runId)
      const failureCheckpoint = contracts.validateOrchestrationCheckpoint({
        ...parseJson(run.checkpoint, 'Orchestration checkpoint'),
        state: 'failed',
        occurredAt: timestamp(),
      })
      try {
        await store.orchestrationRuns.update({
          ...run,
          state: 'failed',
          checkpoint: safeJson(failureCheckpoint, 'Orchestration checkpoint'),
          failureCode: 'provider_unavailable',
          updatedAt: timestamp(),
          completedAt: timestamp(),
        })
      } catch {
        throw new Error('The orchestration run could not be saved.')
      }
      throw new Error('The orchestration run could not be started.')
    }
  }

  function cancel(owner, payload) {
    assertExactKeys(payload, ['runId'], 'Orchestration cancellation')
    if (
      typeof payload.runId !== 'string' ||
      !/^[0-9a-f-]{36}$/i.test(payload.runId)
    ) {
      throw new Error('The orchestration run ID is invalid.')
    }
    const active = activeRuns.get(payload.runId)
    if (!active || active.owner !== owner) return { cancelled: false }
    return { cancelled: active.handle.cancel() }
  }

  function subscribe(owner, payload) {
    assertExactKeys(payload, ['runId'], 'Orchestration event subscription')
    const active = activeRuns.get(payload.runId)
    if (!active || active.owner !== owner || !ownerIsAlive(owner)) {
      throw new Error('The orchestration run is not available to this renderer.')
    }
    attachOwner(owner).subscriptions.add(payload.runId)
    active.subscriptions.add(owner)
    return {
      run: active.latestStatus,
      events: Object.freeze([...active.events]),
    }
  }

  function unsubscribe(owner, payload) {
    assertExactKeys(payload, ['runId'], 'Orchestration event unsubscription')
    const active = activeRuns.get(payload.runId)
    active?.subscriptions.delete(owner)
    ownerStates.get(owner)?.subscriptions.delete(payload.runId)
    return { unsubscribed: true }
  }

  async function getStatus(_owner, payload) {
    assertExactKeys(payload, ['runId'], 'Orchestration status request')
    if (typeof payload.runId !== 'string') {
      throw new Error('The orchestration run ID is invalid.')
    }
    const volatile = volatileStatuses.get(payload.runId)
    if (volatile) return volatile
    const run = await store.orchestrationRuns.getById(payload.runId)
    if (!run) throw new Error('The orchestration run was not found.')
    return validatePersistedRun(run)
  }

  async function history(_owner, payload) {
    assertExactKeys(payload, ['projectId'], 'Orchestration history request')
    if (typeof payload.projectId !== 'string' || payload.projectId.length > 128) {
      throw new Error('The project ID is invalid.')
    }
    const project = await store.projects.getById(payload.projectId)
    if (!project) throw new Error('The project was not found.')
    const records = await store.orchestrationRuns.listByProject(
      payload.projectId,
      MAX_HISTORY,
    )
    const historyRecords = []
    let omittedInvalidRuns = 0
    for (const record of records) {
      try {
        historyRecords.push(validatePersistedRun(record))
      } catch {
        omittedInvalidRuns += 1
      }
    }
    for (const status of volatileStatuses.values()) {
      if (status.projectId === payload.projectId) {
        historyRecords.unshift(status)
        if (historyRecords.length >= MAX_HISTORY) break
      }
    }
    return {
      runs: Object.freeze(historyRecords.slice(0, MAX_HISTORY)),
      omittedInvalidRuns,
    }
  }

  async function shutdown() {
    if (disposed) return
    disposed = true
    for (const active of activeRuns.values()) active.handle.cancel()
    await Promise.allSettled(
      [...activeRuns.values()].map((active) => active.handle.result),
    )
    for (const owner of ownerStates.keys()) detachOwner(owner)
  }

  return Object.freeze({
    cancel,
    getStatus,
    history,
    recoverInterruptedRuns,
    shutdown,
    start,
    subscribe,
    unsubscribe,
  })
}

function createAIOrchestrationIpcHandlers({ authorize, service }) {
  if (typeof authorize !== 'function' || !service) {
    throw new Error('Orchestration IPC dependencies are unavailable.')
  }
  function invoke(event, method, payload) {
    authorize(event)
    return service[method](event.sender, payload)
  }
  return Object.freeze({
    start: (event, payload) => invoke(event, 'start', payload),
    cancel: (event, payload) => invoke(event, 'cancel', payload),
    subscribe: (event, payload) => invoke(event, 'subscribe', payload),
    unsubscribe: (event, payload) => invoke(event, 'unsubscribe', payload),
    status: (event, payload) => invoke(event, 'getStatus', payload),
    history: (event, payload) => invoke(event, 'history', payload),
  })
}

module.exports = {
  createAIOrchestrationIpcHandlers,
  createAIOrchestrationService,
}
