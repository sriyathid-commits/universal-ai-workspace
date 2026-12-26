import type {
  AgentRole,
  AgentTaskStatus,
  AIMessage,
  ProjectContextFile,
  ProjectContextSnapshot,
  ProjectFramework,
  ProjectMemoryEntry,
  ProjectTask,
  ProjectType,
} from './types.js'

export const ORCHESTRATION_LIMITS = Object.freeze({
  maxTasks: 12,
  maxDependencyDepth: 4,
  maxAgentExecutions: 16,
  maxRetries: 1,
  maxReviewerRevisions: 1,
  maxPromptBytes: 1024 * 1024,
  maxTaskTitleBytes: 256,
  maxTaskObjectiveBytes: 16 * 1024,
  maxDependencySummaryBytes: 16 * 1024,
  maxContextViewBytes: 1024 * 1024,
  maxResponseBytes: 256 * 1024,
  maxSummaryBytes: 16 * 1024,
  maxProposalItems: 20,
  maxProposalItemBytes: 64 * 1024,
  maxFindingEvidenceItems: 5,
  maxEvidenceExcerptBytes: 8 * 1024,
  maxCheckpointBytes: 8 * 1024,
  maxCheckpointTasks: 12,
  maxCheckpointEvents: 64,
  maxEventDeltaBytes: 16 * 1024,
} as const)

export type OrchestratedAgentRole =
  | 'planner'
  | 'coder'
  | 'tester'
  | 'debugger'
  | 'reviewer'
  | 'documenter'

export type SpecialistAgentRole =
  | 'coder'
  | 'tester'
  | 'debugger'
  | 'documenter'

export type AgentProposalKind =
  | 'task-plan'
  | 'code-change'
  | 'test-plan'
  | 'debug-analysis'
  | 'review'
  | 'documentation'

export type OrchestrationRunState =
  | 'queued'
  | 'planning'
  | 'running'
  | 'reviewing'
  | 'paused'
  | 'interrupted'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type OrchestrationTaskStatus = AgentTaskStatus | 'interrupted'

export type OrchestrationErrorCode =
  | 'invalid_request'
  | 'invalid_response'
  | 'limit_exceeded'
  | 'persistence_failed'
  | 'state_conflict'
  | 'provider_unavailable'
  | 'timeout'
  | 'cancelled'
  | 'interrupted'

export type AgentContextSection =
  | 'projectName'
  | 'projectDescription'
  | 'projectType'
  | 'framework'
  | 'languages'
  | 'tasks'
  | 'memory'
  | 'messages'
  | 'includedFiles'
  | 'omissions'

export interface AgentDefinition {
  readonly role: OrchestratedAgentRole
  readonly displayName: string
  readonly proposalKind: AgentProposalKind
  readonly allowedHandoffs: readonly OrchestratedAgentRole[]
}

function immutableJsonClone<T>(value: T): T {
  const clone = JSON.parse(JSON.stringify(value)) as T
  const freeze = (current: unknown): void => {
    if (current === null || typeof current !== 'object' || Object.isFrozen(current)) {
      return
    }
    for (const child of Object.values(current)) freeze(child)
    Object.freeze(current)
  }
  freeze(clone)
  return clone
}

function defineAgent(definition: AgentDefinition): AgentDefinition {
  return Object.freeze({
    ...definition,
    allowedHandoffs: Object.freeze([...definition.allowedHandoffs]),
  })
}

const agentDefinitions: Record<OrchestratedAgentRole, AgentDefinition> = {
  planner: defineAgent({
    role: 'planner',
    displayName: 'Planner Agent',
    proposalKind: 'task-plan',
    allowedHandoffs: [
      'coder',
      'tester',
      'debugger',
      'documenter',
    ],
  }),
  coder: defineAgent({
    role: 'coder',
    displayName: 'Coder Agent',
    proposalKind: 'code-change',
    allowedHandoffs: ['reviewer'],
  }),
  tester: defineAgent({
    role: 'tester',
    displayName: 'Tester Agent',
    proposalKind: 'test-plan',
    allowedHandoffs: ['reviewer'],
  }),
  debugger: defineAgent({
    role: 'debugger',
    displayName: 'Debugger Agent',
    proposalKind: 'debug-analysis',
    allowedHandoffs: ['reviewer'],
  }),
  reviewer: defineAgent({
    role: 'reviewer',
    displayName: 'Reviewer Agent',
    proposalKind: 'review',
    allowedHandoffs: [
      'coder',
      'tester',
      'debugger',
      'documenter',
    ],
  }),
  documenter: defineAgent({
    role: 'documenter',
    displayName: 'Documentation Agent',
    proposalKind: 'documentation',
    allowedHandoffs: ['reviewer'],
  }),
}
export const AGENT_DEFINITIONS: Readonly<
  Record<OrchestratedAgentRole, AgentDefinition>
> = Object.freeze(agentDefinitions)

export interface PlannedAgentTask {
  readonly id: string
  readonly role: SpecialistAgentRole
  readonly title: string
  readonly objective: string
  readonly dependsOn: readonly string[]
}

export interface AgentContextProjection {
  readonly projectId: string
  readonly projectName?: string
  readonly projectDescription?: string
  readonly projectType?: ProjectType
  readonly framework?: ProjectFramework
  readonly languages?: readonly string[]
  readonly tasks?: readonly ProjectTask[]
  readonly memory?: readonly ProjectMemoryEntry[]
  readonly messages?: readonly AIMessage[]
  readonly includedFiles?: readonly ProjectContextFile[]
  readonly omissions?: readonly string[]
}

export interface AgentContextView {
  readonly kind: 'derived'
  readonly projectId: string
  readonly sourceSnapshotId: string
  readonly sourceSnapshotHash: string
  readonly projectionId: string
  readonly projectionHash: string
  readonly sections: readonly AgentContextSection[]
  readonly content: AgentContextProjection
}

export interface AgentDependencyResult {
  readonly taskId: string
  readonly role: SpecialistAgentRole
  readonly summary: string
  readonly proposal?: AgentProposal
}

export interface AgentRequest {
  readonly runId: string
  readonly requestId: string
  readonly projectId: string
  readonly taskId: string
  readonly role: OrchestratedAgentRole
  readonly userRequest: string
  readonly objective: string
  readonly attempt: number
  readonly context: AgentContextView
  readonly dependencyResults: readonly AgentDependencyResult[]
}

export interface OrchestrationRequest {
  readonly runId: string
  readonly projectId: string
  readonly userRequest: string
  readonly selectedFiles?: readonly string[]
}

export interface CodeChangeProposal {
  readonly path: string
  readonly patch: string
  readonly expectedBehavior: string
}

export interface TestCaseProposal {
  readonly title: string
  readonly rationale: string
  readonly expectedOutcome: string
}

export type FindingSeverity =
  | 'critical'
  | 'high'
  | 'medium'
  | 'low'
  | 'informational'

export interface AgentEvidence {
  readonly source: 'project-context' | 'dependency-result' | 'user-request'
  readonly path?: string
  readonly line?: number
  readonly excerpt: string
}

export interface AgentFinding {
  readonly title: string
  readonly detail: string
  readonly severity: FindingSeverity
  readonly confidence: number
  readonly evidence: readonly AgentEvidence[]
}

export interface DocumentationSection {
  readonly heading: string
  readonly claims: readonly {
    readonly basis: 'verified-fact' | 'assumption'
    readonly text: string
  }[]
}

export type AgentProposal =
  | {
      readonly kind: 'task-plan'
      readonly tasks: readonly PlannedAgentTask[]
    }
  | {
      readonly kind: 'code-change'
      readonly changes: readonly CodeChangeProposal[]
    }
  | {
      readonly kind: 'test-plan'
      readonly cases: readonly TestCaseProposal[]
    }
  | {
      readonly kind: 'debug-analysis'
      readonly findings: readonly AgentFinding[]
    }
  | {
      readonly kind: 'review'
      readonly verdict: 'approve' | 'request-revision'
      readonly findings: readonly AgentFinding[]
    }
  | {
      readonly kind: 'documentation'
      readonly sections: readonly DocumentationSection[]
    }

export interface AgentHandoff {
  readonly kind: 'reviewer-revision'
  readonly taskId: string
  readonly fromRole: 'reviewer'
  readonly toRole: SpecialistAgentRole
  readonly revision: 1
  readonly reason: string
}

export interface AgentResponse {
  readonly runId: string
  readonly requestId: string
  readonly projectId: string
  readonly taskId: string
  readonly role: OrchestratedAgentRole
  readonly sourceSnapshotId: string
  readonly sourceSnapshotHash: string
  readonly summary: string
  readonly proposal: AgentProposal
  readonly handoff?: AgentHandoff
}

export interface OrchestrationTaskState {
  readonly id: string
  readonly role: SpecialistAgentRole
  readonly dependsOn: readonly string[]
  readonly status: OrchestrationTaskStatus
}

export interface OrchestrationStateTransition {
  readonly from: OrchestrationRunState | null
  readonly to: OrchestrationRunState
}

export interface AgentTaskStateTransition {
  readonly from: OrchestrationTaskStatus | null
  readonly to: OrchestrationTaskStatus
}

export interface OrchestrationCheckpointTask {
  readonly id: string
  readonly role: SpecialistAgentRole
  readonly dependsOn: readonly string[]
  readonly status: OrchestrationTaskStatus
  readonly attemptCount: number
  readonly revisionCount: 0 | 1
  readonly sourceSnapshotId: string
  readonly sourceSnapshotHash: string
}

export interface OrchestrationCheckpointEvent {
  readonly sequence: number
  readonly taskId: string
  readonly from: OrchestrationTaskStatus | null
  readonly to: OrchestrationTaskStatus
  readonly occurredAt: string
}

export interface OrchestrationCheckpointEnvelope {
  readonly version: 1
  readonly resumable: false
  readonly runId: string
  readonly projectId: string
  readonly state: OrchestrationRunState
  readonly sourceSnapshotId: string
  readonly sourceSnapshotHash: string
  readonly plannedTaskCount: number
  readonly tasks: readonly OrchestrationCheckpointTask[]
  readonly executionCount: number
  readonly revisionCount: 0 | 1
  readonly sequence: number
  readonly occurredAt: string
  readonly events: readonly OrchestrationCheckpointEvent[]
}

export type OrchestrationEvent =
  | {
      readonly type: 'run.state'
      readonly runId: string
      readonly sequence: number
      readonly state: OrchestrationRunState
      readonly occurredAt: string
    }
  | {
      readonly type: 'plan.ready'
      readonly runId: string
      readonly sequence: number
      readonly summary: string
      readonly tasks: readonly PlannedAgentTask[]
      readonly occurredAt: string
    }
  | {
      readonly type: 'task.state'
      readonly runId: string
      readonly taskId: string
      readonly sequence: number
      readonly state: OrchestrationTaskStatus
      readonly occurredAt: string
    }
  | {
      readonly type: 'agent.delta'
      readonly runId: string
      readonly taskId: string
      readonly sequence: number
      readonly text: string
    }
  | {
      readonly type: 'agent.handoff'
      readonly runId: string
      readonly taskId: string
      readonly sequence: number
      readonly toRole: SpecialistAgentRole
      readonly revision: 1
      readonly occurredAt: string
    }
  | {
      readonly type: 'agent.result'
      readonly runId: string
      readonly taskId: string
      readonly sequence: number
      readonly role: OrchestratedAgentRole
      readonly stage: 'planner' | 'specialist' | 'reviewer' | 'revision'
      readonly summary: string
      readonly occurredAt: string
    }
  | {
      readonly type: 'run.error'
      readonly runId: string
      readonly sequence: number
      readonly code: OrchestrationErrorCode
      readonly occurredAt: string
    }

export interface OrchestrationCancellation {
  readonly runId: string
  readonly reason: 'user' | 'project-switch' | 'shutdown' | 'timeout'
}

export interface ExpectedHandoffEvent {
  readonly taskId: string
  readonly originalTaskRole: SpecialistAgentRole
  readonly priorRevisionCount: number
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256_PATTERN = /^[0-9a-f]{64}$/i
const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/
const CONTEXT_SECTIONS = new Set<AgentContextSection>([
  'projectName',
  'projectDescription',
  'projectType',
  'framework',
  'languages',
  'tasks',
  'memory',
  'messages',
  'includedFiles',
  'omissions',
])
const ORCHESTRATED_ROLES = new Set<OrchestratedAgentRole>(
  Object.keys(AGENT_DEFINITIONS) as OrchestratedAgentRole[],
)
const SPECIALIST_ROLES = new Set<SpecialistAgentRole>([
  'coder',
  'tester',
  'debugger',
  'documenter',
])
const RUN_STATES = new Set<OrchestrationRunState>([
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
const TASK_STATES = new Set<OrchestrationTaskStatus>([
  'queued',
  'running',
  'paused',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
])
const ERROR_CODES = new Set<OrchestrationErrorCode>([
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
const PROJECT_TYPES = new Set<ProjectType>([
  'web',
  'mobile',
  'desktop',
  'full-stack',
  'ai',
  'unknown',
])
const PROJECT_FRAMEWORKS = new Set<ProjectFramework>([
  'react-typescript',
  'python-fastapi',
  'node-express',
  'unknown',
])
const RUN_TRANSITIONS: Readonly<
  Record<OrchestrationRunState, ReadonlySet<OrchestrationRunState>>
> = {
  queued: new Set(['planning', 'interrupted', 'cancelled', 'failed']),
  planning: new Set(['running', 'paused', 'interrupted', 'cancelled', 'failed']),
  running: new Set(['reviewing', 'paused', 'interrupted', 'cancelled', 'failed']),
  reviewing: new Set(['running', 'completed', 'paused', 'interrupted', 'cancelled', 'failed']),
  paused: new Set(['planning', 'running', 'reviewing', 'interrupted', 'cancelled']),
  interrupted: new Set(),
  completed: new Set(),
  failed: new Set(),
  cancelled: new Set(),
}
const TASK_TRANSITIONS: Readonly<
  Record<OrchestrationTaskStatus, ReadonlySet<OrchestrationTaskStatus>>
> = {
  queued: new Set(['running', 'paused', 'cancelled']),
  running: new Set(['completed', 'failed', 'paused', 'cancelled', 'interrupted']),
  paused: new Set(['queued', 'running', 'cancelled']),
  interrupted: new Set(),
  completed: new Set(),
  failed: new Set(),
  cancelled: new Set(),
}
const PROPOSAL_ROLE: Readonly<Record<AgentProposalKind, OrchestratedAgentRole>> =
  {
    'task-plan': 'planner',
    'code-change': 'coder',
    'test-plan': 'tester',
    'debug-analysis': 'debugger',
    review: 'reviewer',
    documentation: 'documenter',
  }
const CONTEXT_CONTENT_KEYS = new Set([
  'projectId',
  ...CONTEXT_SECTIONS,
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  )
}

function assertRecord(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${label} must be an object.`)
}

function assertExactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new Error(`${label} contains unsupported fields.`)
  }
}

function assertString(
  value: unknown,
  label: string,
  maxBytes: number,
  allowEmpty = false,
): asserts value is string {
  if (
    typeof value !== 'string' ||
    (!allowEmpty && value.trim().length === 0) ||
    utf8ByteLength(value) > maxBytes
  ) {
    throw new Error(`${label} is invalid or exceeds its size limit.`)
  }
}

function assertUuid(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new Error(`${label} is invalid.`)
  }
}

function assertHash(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new Error(`${label} is invalid.`)
  }
}

function assertTimestamp(value: unknown, label: string): asserts value is string {
  if (
    typeof value !== 'string' ||
    !ISO_TIMESTAMP_PATTERN.test(value) ||
    Number.isNaN(Date.parse(value))
  ) {
    throw new Error(`${label} is invalid.`)
  }
}

function assertTaskId(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !TASK_ID_PATTERN.test(value)) {
    throw new Error(`${label} is invalid.`)
  }
}

function serializedByteLength(value: unknown, label: string): number {
  let serialized: string | undefined
  try {
    serialized = JSON.stringify(value)
  } catch {
    throw new Error(`${label} is not serializable.`)
  }
  if (typeof serialized !== 'string') {
    throw new Error(`${label} is not serializable.`)
  }
  return utf8ByteLength(serialized)
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

function assertOrchestratedRole(
  value: unknown,
  label: string,
): asserts value is OrchestratedAgentRole {
  if (typeof value !== 'string' || !ORCHESTRATED_ROLES.has(value as OrchestratedAgentRole)) {
    throw new Error(`${label} is unsupported.`)
  }
}

function assertSpecialistRole(
  value: unknown,
  label: string,
): asserts value is SpecialistAgentRole {
  if (typeof value !== 'string' || !SPECIALIST_ROLES.has(value as SpecialistAgentRole)) {
    throw new Error(`${label} is unsupported for a planned task.`)
  }
}

function assertTaskStatus(
  value: unknown,
  label: string,
): asserts value is OrchestrationTaskStatus {
  if (typeof value !== 'string' || !TASK_STATES.has(value as OrchestrationTaskStatus)) {
    throw new Error(`${label} is invalid.`)
  }
}

function validateRelativeProposalPath(value: unknown): asserts value is string {
  assertString(value, 'Proposal path', 1024)
  if (
    value.includes('\0') ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    /^[/\\]{1,2}/.test(value) ||
    value.split(/[\\/]/).some(
      (segment) => segment.length === 0 || segment === '.' || segment === '..',
    )
  ) {
    throw new Error('Proposal path must be a safe project-relative path.')
  }
}

function validatePatchPath(value: unknown): asserts value is string {
  assertString(value, 'Patch path', 1024)
  const segments = value.split('/')
  const hasControlCharacter = Array.from(value).some((character) => {
    const code = character.charCodeAt(0)
    return code < 0x20 || code === 0x7f
  })
  if (
    value.includes('\\') ||
    /[<>:"|?*]/.test(value) ||
    hasControlCharacter ||
    value.startsWith('/') ||
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === '.' ||
        segment === '..' ||
        /[. ]$/.test(segment) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(segment),
    )
  ) {
    throw new Error('Patch path must be a safe project-relative file path.')
  }
}

function validatePlannedTask(value: unknown): asserts value is PlannedAgentTask {
  assertRecord(value, 'Planned task')
  assertExactKeys(
    value,
    ['id', 'role', 'title', 'objective', 'dependsOn'],
    'Planned task',
  )
  assertTaskId(value.id, 'Planned task ID')
  assertSpecialistRole(value.role, 'Planned task role')
  assertString(
    value.title,
    'Planned task title',
    ORCHESTRATION_LIMITS.maxTaskTitleBytes,
  )
  assertString(
    value.objective,
    'Planned task objective',
    ORCHESTRATION_LIMITS.maxTaskObjectiveBytes,
  )
  const taskText = `${value.title}\n${value.objective}`
  if (
    /\b(?:run|execute|invoke|launch|spawn|start)\s+(?:the\s+)?(?:terminal|shell|command|script|build|tests?|test suite|tools?|process)\b/i.test(
      taskText,
    ) ||
    /\b(?:write|modify|edit|apply)\s+(?:the\s+)?(?:project\s+)?(?:files?|patch(?:es)?)\b/i.test(
      taskText,
    ) ||
    /\b(?:use|call|invoke)\s+(?:the\s+)?(?:browser|url|endpoint|tool|tools)\b/i.test(
      taskText,
    ) ||
    /\b(?:npm|pnpm|yarn|bun|node|python|pytest|cargo|go)\s+(?:run|test|build|exec)\b/i.test(
      taskText,
    )
  ) {
    throw new Error('Planned tasks cannot request execution or tool access.')
  }
  if (
    !Array.isArray(value.dependsOn) ||
    value.dependsOn.length > ORCHESTRATION_LIMITS.maxTasks ||
    !value.dependsOn.every((dependency) => typeof dependency === 'string')
  ) {
    throw new Error('Planned task dependencies are invalid.')
  }
  for (const dependency of value.dependsOn) {
    assertTaskId(dependency, 'Planned task dependency ID')
  }
}

export function validateTaskDag(
  value: unknown,
): readonly PlannedAgentTask[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > ORCHESTRATION_LIMITS.maxTasks
  ) {
    throw new Error('The task plan is empty or exceeds the task limit.')
  }

  const tasks: PlannedAgentTask[] = []
  const taskIds = new Set<string>()
  for (const item of value) {
    validatePlannedTask(item)
    if (taskIds.has(item.id)) {
      throw new Error(`The task plan contains a duplicate ID: ${item.id}.`)
    }
    taskIds.add(item.id)
    tasks.push(item)
  }

  const taskById = new Map(tasks.map((task) => [task.id, task]))
  for (const task of tasks) {
    const dependencies = new Set<string>()
    for (const dependency of task.dependsOn) {
      if (!taskById.has(dependency)) {
        throw new Error(
          `Task ${task.id} depends on a missing task: ${dependency}.`,
        )
      }
      if (dependency === task.id) {
        throw new Error(`Task ${task.id} cannot depend on itself.`)
      }
      if (dependencies.has(dependency)) {
        throw new Error(`Task ${task.id} repeats dependency ${dependency}.`)
      }
      dependencies.add(dependency)
    }
  }

  const depthById = new Map<string, number>()
  const visiting = new Set<string>()
  const getDepth = (taskId: string): number => {
    const existing = depthById.get(taskId)
    if (existing !== undefined) return existing
    if (visiting.has(taskId)) {
      throw new Error('The task plan contains a dependency cycle.')
    }
    visiting.add(taskId)
    const task = taskById.get(taskId)
    if (!task) throw new Error(`Task ${taskId} is missing from the plan.`)
    const depth =
      task.dependsOn.length === 0
        ? 1
        : 1 + Math.max(...task.dependsOn.map(getDepth))
    visiting.delete(taskId)
    if (depth > ORCHESTRATION_LIMITS.maxDependencyDepth) {
      throw new Error('The task plan exceeds the maximum dependency depth.')
    }
    depthById.set(taskId, depth)
    return depth
  }
  for (const task of tasks) getDepth(task.id)

  return Object.freeze(
    tasks.map((task) =>
      Object.freeze({
        ...task,
        dependsOn: Object.freeze([...task.dependsOn]),
      }),
    ),
  )
}

export function validateOrchestrationRequest(
  value: unknown,
): OrchestrationRequest {
  assertRecord(value, 'Orchestration request')
  assertExactKeys(
    value,
    ['runId', 'projectId', 'userRequest', 'selectedFiles'],
    'Orchestration request',
  )
  assertUuid(value.runId, 'Orchestration run ID')
  assertString(value.projectId, 'Project ID', 128)
  assertString(
    value.userRequest,
    'Orchestration user request',
    ORCHESTRATION_LIMITS.maxPromptBytes,
  )
  if (serializedByteLength(value, 'Orchestration request') > ORCHESTRATION_LIMITS.maxPromptBytes + 16 * 1024) {
    throw new Error('The orchestration request exceeds its total size limit.')
  }
  let selectedFiles: readonly string[] | undefined
  if (value.selectedFiles !== undefined) {
    if (
      !Array.isArray(value.selectedFiles) ||
      value.selectedFiles.length > 10 ||
      !value.selectedFiles.every((file) => typeof file === 'string')
    ) {
      throw new Error('The selected file list is invalid.')
    }
    const uniqueFiles = new Set<string>()
    for (const file of value.selectedFiles) {
      validateRelativeProposalPath(file)
      if (uniqueFiles.has(file)) {
        throw new Error('The selected file list contains duplicates.')
      }
      uniqueFiles.add(file)
    }
    selectedFiles = Object.freeze([...value.selectedFiles])
  }
  return Object.freeze({
    runId: value.runId,
    projectId: value.projectId,
    userRequest: value.userRequest,
    ...(selectedFiles === undefined ? {} : { selectedFiles }),
  })
}

export function validateAgentContextView(
  value: unknown,
  projectId: string,
): asserts value is AgentContextView {
  assertRecord(value, 'Agent context view')
  assertExactKeys(
    value,
    [
      'kind',
      'projectId',
      'sourceSnapshotId',
      'sourceSnapshotHash',
      'projectionId',
      'projectionHash',
      'sections',
      'content',
    ],
    'Agent context view',
  )
  if (value.kind !== 'derived') {
    throw new Error('Agent context must be identified as a derived view.')
  }
  if (value.projectId !== projectId) {
    throw new Error('Agent context view does not match the project.')
  }
  assertUuid(value.sourceSnapshotId, 'Source context snapshot ID')
  assertHash(value.sourceSnapshotHash, 'Source context snapshot hash')
  assertUuid(value.projectionId, 'Context projection ID')
  assertHash(value.projectionHash, 'Context projection hash')
  if (value.projectionHash === value.sourceSnapshotHash) {
    throw new Error(
      'A derived context projection must not claim the source snapshot hash.',
    )
  }
  const sections = value.sections
  if (
    !Array.isArray(sections) ||
    sections.length > CONTEXT_SECTIONS.size ||
    !sections.every(
      (section) =>
        typeof section === 'string' &&
        CONTEXT_SECTIONS.has(section as AgentContextSection),
    ) ||
    new Set(sections).size !== sections.length
  ) {
    throw new Error('Agent context projection sections are invalid.')
  }
  assertRecord(value.content, 'Agent context projection content')
  assertExactKeys(
    value.content,
    [...CONTEXT_CONTENT_KEYS],
    'Agent context projection content',
  )
  if (value.content.projectId !== projectId) {
    throw new Error('Agent context projection does not match the project.')
  }
  const actualSections = Object.keys(value.content).filter(
    (key) => key !== 'projectId',
  )
  if (
    actualSections.length !== sections.length ||
    actualSections.some((section) => !sections.includes(section as AgentContextSection))
  ) {
    throw new Error('Agent context projection sections do not match its content.')
  }
  const content = value.content
  if (content.projectName !== undefined && typeof content.projectName !== 'string') {
    throw new Error('Agent context project name is invalid.')
  }
  if (content.projectDescription !== undefined && typeof content.projectDescription !== 'string') {
    throw new Error('Agent context project description is invalid.')
  }
  if (
    content.projectType !== undefined &&
    (typeof content.projectType !== 'string' ||
      !PROJECT_TYPES.has(content.projectType as ProjectType))
  ) {
    throw new Error('Agent context project type is invalid.')
  }
  if (
    content.framework !== undefined &&
    (typeof content.framework !== 'string' ||
      !PROJECT_FRAMEWORKS.has(content.framework as ProjectFramework))
  ) {
    throw new Error('Agent context framework is invalid.')
  }
  for (const key of ['languages', 'tasks', 'memory', 'messages', 'includedFiles', 'omissions']) {
    const entries = content[key]
    if (
      entries !== undefined &&
      (!Array.isArray(entries) ||
        entries.length > ORCHESTRATION_LIMITS.maxTasks * 10)
    ) {
      throw new Error(`Agent context ${key} is invalid or oversized.`)
    }
  }
  const languages = content.languages
  if (
    languages !== undefined &&
    (!Array.isArray(languages) ||
      !languages.every((language) => typeof language === 'string'))
  ) {
    throw new Error('Agent context languages are invalid.')
  }
  const omissions = content.omissions
  if (
    omissions !== undefined &&
    (!Array.isArray(omissions) ||
      !omissions.every((omission) => typeof omission === 'string'))
  ) {
    throw new Error('Agent context omissions are invalid.')
  }
  const files = content.includedFiles
  if (files !== undefined && !Array.isArray(files)) {
    throw new Error('Agent context files are invalid.')
  }
  for (const file of (files as unknown[] | undefined) ?? []) {
    assertRecord(file, 'Agent context file')
    assertExactKeys(file, ['path', 'content', 'sha256', 'truncated'], 'Agent context file')
    validateRelativeProposalPath(file.path)
    if (file.content !== undefined) {
      assertString(file.content, 'Agent context file content', ORCHESTRATION_LIMITS.maxProposalItemBytes, true)
    }
    if (file.sha256 !== undefined) assertHash(file.sha256, 'Agent context file hash')
    if (file.truncated !== undefined && typeof file.truncated !== 'boolean') {
      throw new Error('Agent context file truncation marker is invalid.')
    }
  }
  if (
    serializedByteLength(value.content, 'Agent context projection') >
    ORCHESTRATION_LIMITS.maxContextViewBytes
  ) {
    throw new Error('Agent context projection exceeds its size limit.')
  }
}

export function validateAgentRequest(value: unknown): AgentRequest {
  assertRecord(value, 'Agent request')
  assertExactKeys(
    value,
    [
      'runId',
      'requestId',
      'projectId',
      'taskId',
      'role',
      'userRequest',
      'objective',
      'attempt',
      'context',
      'dependencyResults',
    ],
    'Agent request',
  )
  assertUuid(value.runId, 'Agent run ID')
  assertUuid(value.requestId, 'Agent request ID')
  assertString(value.projectId, 'Agent project ID', 128)
  assertTaskId(value.taskId, 'Agent task ID')
  assertOrchestratedRole(value.role, 'Agent role')
  assertString(value.userRequest, 'Agent user request', ORCHESTRATION_LIMITS.maxPromptBytes)
  assertString(value.objective, 'Agent objective', ORCHESTRATION_LIMITS.maxTaskObjectiveBytes)
  if (
    !Number.isInteger(value.attempt) ||
    Number(value.attempt) < 1 ||
    Number(value.attempt) > ORCHESTRATION_LIMITS.maxRetries + 1
  ) {
    throw new Error('Agent execution attempt exceeds its retry limit.')
  }
  validateAgentContextView(value.context, value.projectId)
  if (
    !Array.isArray(value.dependencyResults) ||
    value.dependencyResults.length > ORCHESTRATION_LIMITS.maxTasks
  ) {
    throw new Error('Agent dependency results exceed their limit.')
  }
  const dependencyIds = new Set<string>()
  for (const result of value.dependencyResults) {
    assertRecord(result, 'Agent dependency result')
    assertExactKeys(result, ['taskId', 'role', 'summary', 'proposal'], 'Agent dependency result')
    assertTaskId(result.taskId, 'Agent dependency task ID')
    assertSpecialistRole(result.role, 'Agent dependency role')
    assertString(
      result.summary,
      'Agent dependency summary',
      ORCHESTRATION_LIMITS.maxDependencySummaryBytes,
      true,
    )
    if (dependencyIds.has(result.taskId)) {
      throw new Error('Agent dependency results contain duplicate task IDs.')
    }
    dependencyIds.add(result.taskId)
    if (result.proposal !== undefined) {
      validateAgentProposal(result.proposal)
      if (PROPOSAL_ROLE[result.proposal.kind] !== result.role) {
        throw new Error('Dependency proposal kind does not match its agent role.')
      }
    }
  }
  if (serializedByteLength(value, 'Agent request') > ORCHESTRATION_LIMITS.maxResponseBytes) {
    throw new Error('Agent request exceeds its total size limit.')
  }
  return immutableJsonClone(value) as unknown as AgentRequest
}

function validateFindings(value: unknown, label: string): void {
  if (!Array.isArray(value) || value.length > ORCHESTRATION_LIMITS.maxProposalItems) {
    throw new Error(`${label} are invalid or exceed their item limit.`)
  }
  for (const finding of value) {
    assertRecord(finding, label)
    assertExactKeys(
      finding,
      ['title', 'detail', 'severity', 'confidence', 'evidence'],
      label,
    )
    assertString(finding.title, `${label} title`, ORCHESTRATION_LIMITS.maxTaskTitleBytes)
    assertString(finding.detail, `${label} detail`, ORCHESTRATION_LIMITS.maxProposalItemBytes, true)
    if (
      !['critical', 'high', 'medium', 'low', 'informational'].includes(
        String(finding.severity),
      )
    ) {
      throw new Error(`${label} severity is invalid.`)
    }
    if (
      typeof finding.confidence !== 'number' ||
      !Number.isFinite(finding.confidence) ||
      finding.confidence < 0 ||
      finding.confidence > 1
    ) {
      throw new Error(`${label} confidence is invalid.`)
    }
    if (
      !Array.isArray(finding.evidence) ||
      finding.evidence.length === 0 ||
      finding.evidence.length > ORCHESTRATION_LIMITS.maxFindingEvidenceItems
    ) {
      throw new Error(`${label} evidence is invalid or exceeds its item limit.`)
    }
    for (const evidence of finding.evidence) {
      assertRecord(evidence, `${label} evidence`)
      assertExactKeys(evidence, ['source', 'path', 'line', 'excerpt'], `${label} evidence`)
      if (
        !['project-context', 'dependency-result', 'user-request'].includes(
          String(evidence.source),
        )
      ) {
        throw new Error(`${label} evidence source is invalid.`)
      }
      if (evidence.path !== undefined) {
        validateRelativeProposalPath(evidence.path)
      }
      if (
        evidence.line !== undefined &&
        (!Number.isInteger(evidence.line) ||
          Number(evidence.line) < 1 ||
          Number(evidence.line) > 1_000_000 ||
          evidence.path === undefined)
      ) {
        throw new Error(`${label} evidence line is invalid.`)
      }
      if (
        evidence.source === 'project-context' &&
        typeof evidence.path !== 'string'
      ) {
        throw new Error(`${label} project evidence requires a file path.`)
      }
      assertString(
        evidence.excerpt,
        `${label} evidence excerpt`,
        ORCHESTRATION_LIMITS.maxEvidenceExcerptBytes,
        true,
      )
    }
  }
}

function validateAgentProposal(value: unknown): asserts value is AgentProposal {
  assertRecord(value, 'Agent proposal')
  if (typeof value.kind !== 'string') throw new Error('Agent proposal kind is invalid.')
  switch (value.kind) {
    case 'task-plan':
      assertExactKeys(value, ['kind', 'tasks'], 'Task plan proposal')
      validateTaskDag(value.tasks)
      break
    case 'code-change':
      assertExactKeys(value, ['kind', 'changes'], 'Code change proposal')
      if (
        !Array.isArray(value.changes) ||
        value.changes.length === 0 ||
        value.changes.length > ORCHESTRATION_LIMITS.maxProposalItems
      ) {
        throw new Error('Code change proposal is invalid or oversized.')
      }
      for (const change of value.changes) {
        assertRecord(change, 'Code change')
        assertExactKeys(change, ['path', 'patch', 'expectedBehavior'], 'Code change')
        validatePatchPath(change.path)
        assertString(change.patch, 'Proposed patch', ORCHESTRATION_LIMITS.maxProposalItemBytes)
        assertString(
          change.expectedBehavior,
          'Expected code behavior',
          ORCHESTRATION_LIMITS.maxTaskObjectiveBytes,
        )
      }
      break
    case 'test-plan':
      assertExactKeys(value, ['kind', 'cases'], 'Test plan proposal')
      if (!Array.isArray(value.cases) || value.cases.length > ORCHESTRATION_LIMITS.maxProposalItems) {
        throw new Error('Test plan proposal is invalid or oversized.')
      }
      for (const item of value.cases) {
        assertRecord(item, 'Test case proposal')
        assertExactKeys(item, ['title', 'rationale', 'expectedOutcome'], 'Test case proposal')
        assertString(item.title, 'Test case title', ORCHESTRATION_LIMITS.maxTaskTitleBytes)
        assertString(item.rationale, 'Test case rationale', ORCHESTRATION_LIMITS.maxProposalItemBytes, true)
        assertString(
          item.expectedOutcome,
          'Expected test outcome',
          ORCHESTRATION_LIMITS.maxTaskObjectiveBytes,
        )
      }
      break
    case 'debug-analysis':
      assertExactKeys(value, ['kind', 'findings'], 'Debug analysis proposal')
      validateFindings(value.findings, 'Debug findings')
      break
    case 'review':
      assertExactKeys(value, ['kind', 'verdict', 'findings'], 'Review proposal')
      if (!['approve', 'request-revision'].includes(String(value.verdict))) {
        throw new Error('Review verdict is invalid.')
      }
      validateFindings(value.findings, 'Review findings')
      if (
        value.verdict === 'request-revision' &&
        (value.findings as unknown[]).length === 0
      ) {
        throw new Error('A revision request requires at least one review finding.')
      }
      break
    case 'documentation':
      assertExactKeys(value, ['kind', 'sections'], 'Documentation proposal')
      if (!Array.isArray(value.sections) || value.sections.length > ORCHESTRATION_LIMITS.maxProposalItems) {
        throw new Error('Documentation proposal is invalid or oversized.')
      }
      for (const section of value.sections) {
        assertRecord(section, 'Documentation section')
        assertExactKeys(section, ['heading', 'claims'], 'Documentation section')
        assertString(section.heading, 'Documentation heading', ORCHESTRATION_LIMITS.maxTaskTitleBytes)
        if (
          !Array.isArray(section.claims) ||
          section.claims.length > ORCHESTRATION_LIMITS.maxProposalItems
        ) {
          throw new Error('Documentation claims are invalid or oversized.')
        }
        for (const claim of section.claims) {
          assertRecord(claim, 'Documentation claim')
          assertExactKeys(claim, ['basis', 'text'], 'Documentation claim')
          if (!['verified-fact', 'assumption'].includes(String(claim.basis))) {
            throw new Error('Documentation claim basis is invalid.')
          }
          assertString(
            claim.text,
            'Documentation claim',
            ORCHESTRATION_LIMITS.maxProposalItemBytes,
          )
        }
      }
      break
    default:
      throw new Error('Agent proposal kind is unsupported.')
  }
}

function validateHandoff(
  value: unknown,
  expectedTaskId: string,
  originalRole: SpecialistAgentRole,
): asserts value is AgentHandoff {
  assertRecord(value, 'Agent handoff')
  assertExactKeys(
    value,
    ['kind', 'taskId', 'fromRole', 'toRole', 'revision', 'reason'],
    'Agent handoff',
  )
  if (
    value.kind !== 'reviewer-revision' ||
    value.fromRole !== 'reviewer' ||
    value.taskId !== expectedTaskId ||
    value.toRole !== originalRole ||
    value.revision !== 1
  ) {
    throw new Error(
      'Only one reviewer-requested revision to the original specialist is permitted.',
    )
  }
  assertString(value.reason, 'Agent handoff reason', ORCHESTRATION_LIMITS.maxTaskObjectiveBytes)
}

export interface ExpectedAgentResponse {
  readonly runId: string
  readonly requestId: string
  readonly projectId: string
  readonly taskId: string
  readonly role: OrchestratedAgentRole
  readonly sourceSnapshotId: string
  readonly sourceSnapshotHash: string
  readonly originalTaskRole?: SpecialistAgentRole
  readonly priorRevisionCount?: number
}

export function validateAgentResponse(
  value: unknown,
  expected?: ExpectedAgentResponse,
): AgentResponse {
  assertRecord(value, 'Agent response')
  assertExactKeys(
    value,
    [
      'runId',
      'requestId',
      'projectId',
      'taskId',
      'role',
      'sourceSnapshotId',
      'sourceSnapshotHash',
      'summary',
      'proposal',
      'handoff',
    ],
    'Agent response',
  )
  assertUuid(value.runId, 'Agent response run ID')
  assertUuid(value.requestId, 'Agent response request ID')
  assertString(value.projectId, 'Agent response project ID', 128)
  assertTaskId(value.taskId, 'Agent response task ID')
  assertOrchestratedRole(value.role, 'Agent response role')
  assertUuid(value.sourceSnapshotId, 'Agent response source context ID')
  assertHash(value.sourceSnapshotHash, 'Agent response source context hash')
  assertString(value.summary, 'Agent response summary', ORCHESTRATION_LIMITS.maxSummaryBytes, true)
  validateAgentProposal(value.proposal)
  const role = value.role as OrchestratedAgentRole
  const proposalKind = value.proposal.kind as AgentProposalKind
  if (PROPOSAL_ROLE[proposalKind] !== role) {
    throw new Error('Agent proposal kind does not match the agent role.')
  }
  const revisionRequested =
    role === 'reviewer' &&
    value.proposal.kind === 'review' &&
    value.proposal.verdict === 'request-revision'
  if (revisionRequested !== (value.handoff !== undefined)) {
    throw new Error(
      'A reviewer revision request must include exactly one permitted handoff.',
    )
  }
  if (value.handoff !== undefined) {
    const priorRevisionCount = expected?.priorRevisionCount ?? 0
    if (
      role !== 'reviewer' ||
      expected?.originalTaskRole === undefined ||
      !Number.isInteger(priorRevisionCount) ||
      priorRevisionCount < 0 ||
      priorRevisionCount >= ORCHESTRATION_LIMITS.maxReviewerRevisions
    ) {
      throw new Error('The agent is not permitted to issue this handoff.')
    }
    validateHandoff(
      value.handoff,
      expected.taskId,
      expected.originalTaskRole,
    )
    if (
      value.proposal.kind !== 'review' ||
      value.proposal.verdict !== 'request-revision'
    ) {
      throw new Error('A reviewer handoff requires a revision-request verdict.')
    }
  }
  if (expected) {
    for (const key of [
      'runId',
      'requestId',
      'projectId',
      'taskId',
      'role',
      'sourceSnapshotId',
      'sourceSnapshotHash',
    ] as const) {
      if (value[key] !== expected[key]) {
        throw new Error(`Agent response ${key} does not match its request.`)
      }
    }
  }
  if (serializedByteLength(value, 'Agent response') > ORCHESTRATION_LIMITS.maxResponseBytes) {
    throw new Error('Agent response exceeds its total size limit.')
  }
  return immutableJsonClone(value) as unknown as AgentResponse
}

export function validateRunStateTransition(
  value: unknown,
): asserts value is OrchestrationStateTransition {
  assertRecord(value, 'Orchestration state transition')
  assertExactKeys(value, ['from', 'to'], 'Orchestration state transition')
  if (
    value.from !== null &&
    (typeof value.from !== 'string' ||
      !RUN_STATES.has(value.from as OrchestrationRunState))
  ) {
    throw new Error('Orchestration transition source state is invalid.')
  }
  if (
    typeof value.to !== 'string' ||
    !RUN_STATES.has(value.to as OrchestrationRunState)
  ) {
    throw new Error('Orchestration transition target state is invalid.')
  }
  if (
    value.from === null
      ? value.to !== 'queued'
      : !RUN_TRANSITIONS[value.from as OrchestrationRunState].has(
          value.to as OrchestrationRunState,
        )
  ) {
    throw new Error('Orchestration state transition is not permitted.')
  }
}

export function validateTaskStateTransition(
  value: unknown,
): asserts value is AgentTaskStateTransition {
  assertRecord(value, 'Agent task state transition')
  assertExactKeys(value, ['from', 'to'], 'Agent task state transition')
  if (
    value.from !== null &&
    (typeof value.from !== 'string' ||
      !TASK_STATES.has(value.from as OrchestrationTaskStatus))
  ) {
    throw new Error('Agent task transition source state is invalid.')
  }
  assertTaskStatus(value.to, 'Agent task transition target state')
  if (
    value.from === null
      ? value.to !== 'queued'
      : !TASK_TRANSITIONS[value.from as OrchestrationTaskStatus].has(value.to)
  ) {
    throw new Error('Agent task state transition is not permitted.')
  }
}

function validateCheckpointTask(value: unknown): asserts value is OrchestrationCheckpointTask {
  assertRecord(value, 'Checkpoint task')
  assertExactKeys(
    value,
    [
      'id',
      'role',
      'dependsOn',
      'status',
      'attemptCount',
      'revisionCount',
      'sourceSnapshotId',
      'sourceSnapshotHash',
    ],
    'Checkpoint task',
  )
  assertTaskId(value.id, 'Checkpoint task ID')
  assertSpecialistRole(value.role, 'Checkpoint task role')
  assertTaskStatus(value.status, 'Checkpoint task status')
  if (
    !Array.isArray(value.dependsOn) ||
    value.dependsOn.length > ORCHESTRATION_LIMITS.maxTasks ||
    !value.dependsOn.every((dependency) => typeof dependency === 'string')
  ) {
    throw new Error('Checkpoint task dependencies are invalid.')
  }
  for (const dependency of value.dependsOn) {
    assertTaskId(dependency, 'Checkpoint dependency ID')
  }
  if (
    !Number.isInteger(value.attemptCount) ||
    Number(value.attemptCount) < 0 ||
    Number(value.attemptCount) > ORCHESTRATION_LIMITS.maxRetries + 1
  ) {
    throw new Error('Checkpoint task attempt count is invalid.')
  }
  if (
    (value.status === 'running' && Number(value.attemptCount) === 0) ||
    (value.status === 'queued' && value.attemptCount !== 0) ||
    (['completed', 'failed', 'interrupted'].includes(String(value.status)) &&
      Number(value.attemptCount) === 0)
  ) {
    throw new Error(
      'Checkpoint task state could repeat or misrepresent an interrupted execution.',
    )
  }
  if (value.revisionCount !== 0 && value.revisionCount !== 1) {
    throw new Error('Checkpoint task revision count is invalid.')
  }
  assertUuid(value.sourceSnapshotId, 'Checkpoint task source context ID')
  assertHash(value.sourceSnapshotHash, 'Checkpoint task source context hash')
}

function validateCheckpointEvent(value: unknown): asserts value is OrchestrationCheckpointEvent {
  assertRecord(value, 'Checkpoint event')
  assertExactKeys(
    value,
    ['sequence', 'taskId', 'from', 'to', 'occurredAt'],
    'Checkpoint event',
  )
  if (!Number.isSafeInteger(value.sequence) || Number(value.sequence) < 1) {
    throw new Error('Checkpoint event sequence is invalid.')
  }
  assertTaskId(value.taskId, 'Checkpoint event task ID')
  assertTimestamp(value.occurredAt, 'Checkpoint event timestamp')
  validateTaskStateTransition({ from: value.from, to: value.to })
}

export function validateOrchestrationCheckpoint(
  value: unknown,
): OrchestrationCheckpointEnvelope {
  assertRecord(value, 'Orchestration checkpoint')
  assertExactKeys(
    value,
    [
      'version',
      'resumable',
      'runId',
      'projectId',
      'state',
      'sourceSnapshotId',
      'sourceSnapshotHash',
      'plannedTaskCount',
      'tasks',
      'executionCount',
      'revisionCount',
      'sequence',
      'occurredAt',
      'events',
    ],
    'Orchestration checkpoint',
  )
  if (value.version !== 1) throw new Error('Checkpoint version is unsupported.')
  if (value.resumable !== false) {
    throw new Error('Orchestration checkpoints must never resume provider calls.')
  }
  assertUuid(value.runId, 'Checkpoint run ID')
  assertString(value.projectId, 'Checkpoint project ID', 128)
  if (typeof value.state !== 'string' || !RUN_STATES.has(value.state as OrchestrationRunState)) {
    throw new Error('Checkpoint run state is invalid.')
  }
  assertUuid(value.sourceSnapshotId, 'Checkpoint source context ID')
  assertHash(value.sourceSnapshotHash, 'Checkpoint source context hash')
  if (
    !Number.isInteger(value.plannedTaskCount) ||
    Number(value.plannedTaskCount) < 0 ||
    Number(value.plannedTaskCount) > ORCHESTRATION_LIMITS.maxTasks
  ) {
    throw new Error('Checkpoint planned task count is invalid.')
  }
  if (
    !Array.isArray(value.tasks) ||
    value.tasks.length > ORCHESTRATION_LIMITS.maxCheckpointTasks ||
    value.tasks.length !== value.plannedTaskCount
  ) {
    throw new Error('Checkpoint is incomplete or has too many tasks.')
  }
  for (const task of value.tasks) {
    validateCheckpointTask(task)
    if (
      task.sourceSnapshotId !== value.sourceSnapshotId ||
      task.sourceSnapshotHash !== value.sourceSnapshotHash
    ) {
      throw new Error('Checkpoint task context provenance is inconsistent.')
    }
  }
  const plannedTasks = value.tasks.map((task) => ({
    id: task.id,
    role: task.role,
    title: task.id,
    objective: task.id,
    dependsOn: task.dependsOn,
  }))
  if (plannedTasks.length > 0) {
    validateTaskDag(plannedTasks)
  } else if (
    !['queued', 'planning', 'failed', 'cancelled', 'interrupted'].includes(
      String(value.state),
    )
  ) {
    throw new Error('Checkpoint has no plan for its current run state.')
  }

  const taskById = new Map(
    value.tasks.map((task) => [task.id, task as OrchestrationCheckpointTask]),
  )
  for (const task of value.tasks as OrchestrationCheckpointTask[]) {
    if (
      (task.status === 'running' || task.status === 'completed') &&
      task.dependsOn.some((dependency) => taskById.get(dependency)?.status !== 'completed')
    ) {
      throw new Error('Checkpoint task state conflicts with its dependencies.')
    }
    if (
      task.dependsOn.some((dependency) =>
        ['failed', 'cancelled'].includes(taskById.get(dependency)?.status ?? ''),
      ) &&
      ['running', 'completed'].includes(task.status)
    ) {
      throw new Error('Checkpoint contains an executable task with a failed dependency.')
    }
  }
  const revisionCount = value.tasks.reduce(
    (total, task) => total + Number(task.revisionCount),
    0,
  )
  if (
    (value.revisionCount !== 0 && value.revisionCount !== 1) ||
    revisionCount !== value.revisionCount
  ) {
    throw new Error('Checkpoint reviewer revision count is inconsistent.')
  }
  if (
    !Number.isInteger(value.executionCount) ||
    Number(value.executionCount) < 0 ||
    Number(value.executionCount) > ORCHESTRATION_LIMITS.maxAgentExecutions ||
    Number(value.executionCount) <
      value.tasks.reduce((total, task) => total + Number(task.attemptCount), 0)
  ) {
    throw new Error('Checkpoint agent execution count is invalid.')
  }
  if (!Number.isSafeInteger(value.sequence) || Number(value.sequence) < 0) {
    throw new Error('Checkpoint sequence is invalid.')
  }
  assertTimestamp(value.occurredAt, 'Checkpoint timestamp')
  if (
    !Array.isArray(value.events) ||
    value.events.length > ORCHESTRATION_LIMITS.maxCheckpointEvents
  ) {
    throw new Error('Checkpoint event history exceeds its limit.')
  }
  let previousSequence = 0
  const checkpointSequence = Number(value.sequence)
  const latestEventByTask = new Map<string, OrchestrationTaskStatus>()
  for (const event of value.events) {
    validateCheckpointEvent(event)
    if (
      event.sequence <= previousSequence ||
      event.sequence > checkpointSequence ||
      !taskById.has(event.taskId)
    ) {
      throw new Error('Checkpoint event history is inconsistent.')
    }
    previousSequence = event.sequence
    latestEventByTask.set(event.taskId, event.to)
  }
  for (const task of value.tasks) {
    const latestEvent = latestEventByTask.get(task.id)
    if (latestEvent !== undefined && latestEvent !== task.status) {
      throw new Error('Checkpoint task state conflicts with its event history.')
    }
  }
  const state = value.state as OrchestrationRunState
  if (
    ['paused', 'interrupted', 'completed', 'failed', 'cancelled'].includes(state) &&
    value.tasks.some((task) => task.status === 'running')
  ) {
    throw new Error('Checkpoint terminal or paused state has a running task.')
  }
  if (
    state !== 'running' &&
    value.tasks.some((task) => task.status === 'running')
  ) {
    throw new Error('A running checkpoint task requires a running run state.')
  }
  if (state === 'completed' && value.tasks.some((task) => task.status !== 'completed')) {
    throw new Error('Completed checkpoint contains unfinished tasks.')
  }
  if (
    state === 'reviewing' &&
    value.tasks.some((task) => task.status !== 'completed')
  ) {
    throw new Error('Reviewing checkpoint contains unfinished tasks.')
  }
  if (
    value.tasks.some((task) => task.status === 'interrupted') &&
    state !== 'interrupted'
  ) {
    throw new Error('Interrupted tasks cannot be resumed by another run state.')
  }
  if (
    serializedByteLength(value, 'Orchestration checkpoint') >
    ORCHESTRATION_LIMITS.maxCheckpointBytes
  ) {
    throw new Error('Orchestration checkpoint exceeds its strict size limit.')
  }
  return immutableJsonClone(value) as unknown as OrchestrationCheckpointEnvelope
}

export function validateOrchestrationEvent(
  value: unknown,
  expectedHandoff?: ExpectedHandoffEvent,
): OrchestrationEvent {
  assertRecord(value, 'Orchestration event')
  if (typeof value.type !== 'string') throw new Error('Orchestration event type is invalid.')
  assertUuid(value.runId, 'Orchestration event run ID')
  if (!Number.isSafeInteger(value.sequence) || Number(value.sequence) < 1) {
    throw new Error('Orchestration event sequence is invalid.')
  }
  switch (value.type) {
    case 'run.state':
      assertExactKeys(value, ['type', 'runId', 'sequence', 'state', 'occurredAt'], 'Run state event')
      if (typeof value.state !== 'string' || !RUN_STATES.has(value.state as OrchestrationRunState)) {
        throw new Error('Run state event state is invalid.')
      }
      assertTimestamp(value.occurredAt, 'Run state event timestamp')
      break
    case 'plan.ready':
      assertExactKeys(
        value,
        ['type', 'runId', 'sequence', 'summary', 'tasks', 'occurredAt'],
        'Plan ready event',
      )
      assertString(
        value.summary,
        'Plan summary',
        ORCHESTRATION_LIMITS.maxSummaryBytes,
        true,
      )
      validateTaskDag(value.tasks)
      assertTimestamp(value.occurredAt, 'Plan ready event timestamp')
      break
    case 'task.state':
      assertExactKeys(value, ['type', 'runId', 'taskId', 'sequence', 'state', 'occurredAt'], 'Task state event')
      assertTaskId(value.taskId, 'Task state event task ID')
      assertTaskStatus(value.state, 'Task state event state')
      assertTimestamp(value.occurredAt, 'Task state event timestamp')
      break
    case 'agent.result':
      assertExactKeys(
        value,
        ['type', 'runId', 'taskId', 'sequence', 'role', 'stage', 'summary', 'occurredAt'],
        'Agent result event',
      )
      assertTaskId(value.taskId, 'Agent result task ID')
      assertOrchestratedRole(value.role, 'Agent result role')
      if (
        !['planner', 'specialist', 'reviewer', 'revision'].includes(
          String(value.stage),
        ) ||
        (value.stage === 'planner' && value.role !== 'planner') ||
        (value.stage === 'reviewer' && value.role !== 'reviewer') ||
        (value.stage === 'specialist' && !SPECIALIST_ROLES.has(value.role as SpecialistAgentRole)) ||
        (value.stage === 'revision' && !SPECIALIST_ROLES.has(value.role as SpecialistAgentRole))
      ) {
        throw new Error('Agent result stage does not match its role.')
      }
      assertString(
        value.summary,
        'Agent result summary',
        ORCHESTRATION_LIMITS.maxSummaryBytes,
        true,
      )
      assertTimestamp(value.occurredAt, 'Agent result event timestamp')
      break
    case 'agent.delta':
      assertExactKeys(value, ['type', 'runId', 'taskId', 'sequence', 'text'], 'Agent delta event')
      assertTaskId(value.taskId, 'Agent delta event task ID')
      assertString(value.text, 'Agent delta event text', ORCHESTRATION_LIMITS.maxEventDeltaBytes, true)
      break
    case 'agent.handoff':
      assertExactKeys(value, ['type', 'runId', 'taskId', 'sequence', 'toRole', 'revision', 'occurredAt'], 'Agent handoff event')
      assertTaskId(value.taskId, 'Agent handoff event task ID')
      assertSpecialistRole(value.toRole, 'Agent handoff target role')
      if (value.revision !== 1) throw new Error('Agent handoff event revision is invalid.')
      if (
        !expectedHandoff ||
        expectedHandoff.taskId !== value.taskId ||
        expectedHandoff.originalTaskRole !== value.toRole ||
        expectedHandoff.priorRevisionCount !== 0
      ) {
        throw new Error('Agent handoff event does not match the original specialist.')
      }
      assertTimestamp(value.occurredAt, 'Agent handoff event timestamp')
      break
    case 'run.error':
      assertExactKeys(value, ['type', 'runId', 'sequence', 'code', 'occurredAt'], 'Run error event')
      if (typeof value.code !== 'string' || !ERROR_CODES.has(value.code as OrchestrationErrorCode)) {
        throw new Error('Run error event code is invalid.')
      }
      assertTimestamp(value.occurredAt, 'Run error event timestamp')
      break
    default:
      throw new Error('Orchestration event type is unsupported.')
  }
  const maxEventBytes =
    value.type === 'plan.ready'
      ? ORCHESTRATION_LIMITS.maxResponseBytes + 4096
      : ORCHESTRATION_LIMITS.maxEventDeltaBytes + 4096
  if (serializedByteLength(value, 'Orchestration event') > maxEventBytes) {
    throw new Error('Orchestration event exceeds its size limit.')
  }
  return immutableJsonClone(value) as OrchestrationEvent
}

export function validateOrchestrationCancellation(
  value: unknown,
): OrchestrationCancellation {
  assertRecord(value, 'Orchestration cancellation')
  assertExactKeys(value, ['runId', 'reason'], 'Orchestration cancellation')
  assertUuid(value.runId, 'Cancellation run ID')
  if (
    !['user', 'project-switch', 'shutdown', 'timeout'].includes(
      String(value.reason),
    )
  ) {
    throw new Error('Orchestration cancellation reason is invalid.')
  }
  return immutableJsonClone(value) as unknown as OrchestrationCancellation
}

export function matchesProjectContextProvenance(
  source: ProjectContextSnapshot,
  view: AgentContextView,
): boolean {
  return (
    typeof source.projectId === 'string' &&
    typeof source.contextId === 'string' &&
    UUID_PATTERN.test(source.contextId) &&
    typeof source.contextHash === 'string' &&
    SHA256_PATTERN.test(source.contextHash) &&
    typeof view.projectionId === 'string' &&
    UUID_PATTERN.test(view.projectionId) &&
    typeof view.projectionHash === 'string' &&
    SHA256_PATTERN.test(view.projectionHash) &&
    source.projectId === view.projectId &&
    source.contextId === view.sourceSnapshotId &&
    source.contextHash === view.sourceSnapshotHash &&
    view.kind === 'derived' &&
    view.projectionHash !== source.contextHash
  )
}

export function isOrchestratedAgentRole(
  value: AgentRole | string,
): value is OrchestratedAgentRole {
  return ORCHESTRATED_ROLES.has(value as OrchestratedAgentRole)
}
