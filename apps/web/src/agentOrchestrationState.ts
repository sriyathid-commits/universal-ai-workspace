export type OrchestrationRole =
  | 'planner'
  | 'coder'
  | 'tester'
  | 'debugger'
  | 'reviewer'
  | 'documenter'

export type OrchestrationState =
  | 'queued'
  | 'planning'
  | 'running'
  | 'reviewing'
  | 'paused'
  | 'interrupted'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type PlannedTask = {
  id: string
  role: Exclude<OrchestrationRole, 'planner' | 'reviewer'>
  title: string
  objective: string
  dependsOn: string[]
}

export type TaskState = {
  id: string
  role: PlannedTask['role']
  dependsOn: string[]
  status: OrchestrationState | 'interrupted'
  attemptCount: number
  revisionCount: number
}

export type TaskOutcome = {
  taskId: string
  role: PlannedTask['role']
  status: string
  error?: { code: string; message: string }
  response?: {
    summary: string
    proposal: Record<string, unknown>
  }
  review?: {
    summary: string
    proposal: Record<string, unknown>
  }
}

export type OrchestrationRun = {
  runId: string
  projectId: string
  userRequest: string
  provider: string
  model: string
  state: OrchestrationState
  taskPlan: PlannedTask[]
  taskStates: TaskState[]
  outcomes: TaskOutcome[]
  finalResult?: {
    plannerSummary: string
    tasks: TaskOutcome[]
  }
  failureCode?: string
  sequence: number
  createdAt: string
  updatedAt: string
  completedAt?: string
}

export type OrchestrationEvent = {
  type: string
  runId: string
  sequence: number
  [key: string]: unknown
}

export type OrchestrationProgress = {
  run: OrchestrationRun | null
  events: OrchestrationEvent[]
  latestAgentActivity?: {
    role: OrchestrationRole
    stage: string
    summary: string
  }
}

export function applyOrchestrationEvent(
  progress: OrchestrationProgress,
  event: OrchestrationEvent,
): OrchestrationProgress {
  const run = progress.run
  if (
    !run ||
    event.runId !== run.runId ||
    !Number.isSafeInteger(event.sequence) ||
    event.sequence <= run.sequence
  ) {
    return progress
  }

  let nextRun: OrchestrationRun = {
    ...run,
    sequence: event.sequence,
    updatedAt:
      typeof event.occurredAt === 'string'
        ? event.occurredAt
        : run.updatedAt,
  }
  let latestAgentActivity = progress.latestAgentActivity

  if (
    event.type === 'run.state' &&
    typeof event.state === 'string'
  ) {
    nextRun = { ...nextRun, state: event.state as OrchestrationState }
  } else if (
    event.type === 'plan.ready' &&
    Array.isArray(event.tasks) &&
    typeof event.summary === 'string'
  ) {
    const tasks = event.tasks as PlannedTask[]
    nextRun = {
      ...nextRun,
      taskPlan: tasks,
      taskStates: tasks.map((task) => ({
        id: task.id,
        role: task.role,
        dependsOn: task.dependsOn,
        status: 'queued',
        attemptCount: 0,
        revisionCount: 0,
      })),
      outcomes: tasks.map((task) => ({
        taskId: task.id,
        role: task.role,
        status: 'queued',
      })),
    }
    latestAgentActivity = {
      role: 'planner',
      stage: 'plan',
      summary: event.summary,
    }
  } else if (
    event.type === 'task.state' &&
    typeof event.taskId === 'string' &&
    typeof event.state === 'string'
  ) {
    nextRun = {
      ...nextRun,
      taskStates: run.taskStates.map((task) =>
        task.id === event.taskId
          ? { ...task, status: event.state as TaskState['status'] }
          : task,
      ),
      outcomes: run.outcomes.map((outcome) =>
        outcome.taskId === event.taskId
          ? { ...outcome, status: event.state as string }
          : outcome,
      ),
    }
  } else if (
    event.type === 'agent.result' &&
    typeof event.role === 'string' &&
    typeof event.stage === 'string' &&
    typeof event.summary === 'string'
  ) {
    latestAgentActivity = {
      role: event.role as OrchestrationRole,
      stage: event.stage,
      summary: event.summary,
    }
  } else if (
    event.type === 'run.error' &&
    typeof event.code === 'string'
  ) {
    nextRun = { ...nextRun, failureCode: event.code }
  }

  return {
    run: nextRun,
    events: [...progress.events, event].slice(-64),
    ...(latestAgentActivity ? { latestAgentActivity } : {}),
  }
}
