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
