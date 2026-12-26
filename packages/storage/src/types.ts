export type ConversationRole = 'user' | 'assistant' | 'system' | 'tool'

export interface ProjectSetting {
  projectId: string
  key: string
  value: string
  createdAt: string
  updatedAt: string
}

export interface ConversationHistoryEntry {
  id: string
  projectId: string
  role: ConversationRole
  content: string
  provider?: string
  model?: string
  source?: string
  createdAt: string
  updatedAt: string
}

export interface ProjectSettingsRepository {
  listByProject(projectId: string): ProjectSetting[]
  set(projectId: string, key: string, value: string): ProjectSetting
  delete(projectId: string, key: string): void
}

export interface ConversationHistoryRepository {
  listByProject(projectId: string): ConversationHistoryEntry[]
  create(entry: ConversationHistoryEntry): ConversationHistoryEntry
  delete(id: string): void
}

export type PersistedOrchestrationState =
  | 'queued'
  | 'planning'
  | 'running'
  | 'reviewing'
  | 'paused'
  | 'interrupted'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface OrchestrationRunRecord {
  runId: string
  projectId: string
  userRequest: string
  provider: string
  model: string
  state: PersistedOrchestrationState
  taskPlanJson: string
  taskStatesJson: string
  outcomesJson: string
  checkpoint: string
  finalResultJson?: string
  failureCode?: string
  createdAt: string
  updatedAt: string
  completedAt?: string
}

export interface OrchestrationRunRepository {
  create(
    run: OrchestrationRunRecord,
    requestEntry: ConversationHistoryEntry,
  ): Promise<void>
  update(
    run: OrchestrationRunRecord,
    finalEntry?: ConversationHistoryEntry,
  ): Promise<void>
  getById(runId: string): Promise<OrchestrationRunRecord | undefined>
  listByProject(
    projectId: string,
    limit?: number,
  ): Promise<OrchestrationRunRecord[]>
  listActive(): Promise<OrchestrationRunRecord[]>
}
