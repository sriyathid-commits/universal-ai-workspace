import type {
  AgentRole,
  AgentTask,
  AgentTaskStatus,
  MemoryEntryType,
  Project,
  ProjectFramework,
  ProjectManifestInfo,
  ProjectMemoryEntry,
  ProjectStatus,
  ProjectTask,
  ProjectType,
  ProviderConfig,
  ProviderName,
  TaskStatus,
} from '@universal-ai/project-core'
import type { SQLOutputValue } from 'node:sqlite'

import { StorageError } from './errors.js'
import type {
  ConversationHistoryEntry,
  ConversationRole,
  OrchestrationRunRecord,
  PersistedOrchestrationState,
  ProjectSetting,
} from './types.js'

type SqliteRow = Record<string, SQLOutputValue>

function requiredString(row: SqliteRow, key: string): string {
  const value = row[key]
  if (typeof value !== 'string') {
    throw new StorageError(`SQLite row field "${key}" is not a string.`)
  }
  return value
}

function optionalString(row: SqliteRow, key: string): string | undefined {
  const value = row[key]
  if (value === null) return undefined
  if (typeof value !== 'string') {
    throw new StorageError(`SQLite row field "${key}" is not nullable text.`)
  }
  return value
}

function optionalStringArray(
  row: SqliteRow,
  key: string,
): string[] | undefined {
  const value = optionalString(row, key)
  if (value === undefined) return undefined
  const parsed: unknown = JSON.parse(value)
  if (
    !Array.isArray(parsed) ||
    parsed.some((item) => typeof item !== 'string')
  ) {
    throw new StorageError(`SQLite row field "${key}" is invalid JSON.`)
  }
  return parsed
}

function optionalManifestInfo(
  row: SqliteRow,
  key: string,
): ProjectManifestInfo | undefined {
  const value = optionalString(row, key)
  if (value === undefined) return undefined
  const parsed: unknown = JSON.parse(value)
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('names' in parsed) ||
    !Array.isArray(parsed.names) ||
    parsed.names.some((name) => typeof name !== 'string')
  ) {
    throw new StorageError(`SQLite row field "${key}" is invalid JSON.`)
  }

  const manifest: ProjectManifestInfo = {
    names: parsed.names,
  }
  if ('packageName' in parsed && typeof parsed.packageName === 'string') {
    manifest.packageName = parsed.packageName
  }
  if ('packageVersion' in parsed && typeof parsed.packageVersion === 'string') {
    manifest.packageVersion = parsed.packageVersion
  }
  if (
    'dependencyCount' in parsed &&
    typeof parsed.dependencyCount === 'number'
  ) {
    manifest.dependencyCount = parsed.dependencyCount
  }
  if (
    'scriptNames' in parsed &&
    Array.isArray(parsed.scriptNames) &&
    parsed.scriptNames.every((name) => typeof name === 'string')
  ) {
    manifest.scriptNames = parsed.scriptNames
  }
  if ('pythonRequires' in parsed && typeof parsed.pythonRequires === 'string') {
    manifest.pythonRequires = parsed.pythonRequires
  }
  if (
    'rustPackageName' in parsed &&
    typeof parsed.rustPackageName === 'string'
  ) {
    manifest.rustPackageName = parsed.rustPackageName
  }
  if ('goModule' in parsed && typeof parsed.goModule === 'string') {
    manifest.goModule = parsed.goModule
  }

  return manifest
}

function isProjectStatus(value: string): value is ProjectStatus {
  return value === 'planning' || value === 'ready' || value === 'in-progress'
}

function isProjectType(value: string): value is ProjectType {
  return (
    value === 'web' ||
    value === 'mobile' ||
    value === 'desktop' ||
    value === 'full-stack' ||
    value === 'ai' ||
    value === 'unknown'
  )
}

function isProjectFramework(value: string): value is ProjectFramework {
  return (
    value === 'react-typescript' ||
    value === 'python-fastapi' ||
    value === 'node-express' ||
    value === 'unknown'
  )
}

function isTaskStatus(value: string): value is TaskStatus {
  return (
    value === 'pending' ||
    value === 'in-progress' ||
    value === 'completed' ||
    value === 'blocked'
  )
}

function isMemoryEntryType(value: string): value is MemoryEntryType {
  return (
    value === 'decision' ||
    value === 'unfinished-task' ||
    value === 'conversation' ||
    value === 'note'
  )
}

function isAgentRole(value: string): value is AgentRole {
  return (
    value === 'planner' ||
    value === 'coder' ||
    value === 'tester' ||
    value === 'debugger' ||
    value === 'devops' ||
    value === 'documenter' ||
    value === 'reviewer'
  )
}

function isAgentTaskStatus(value: string): value is AgentTaskStatus {
  return (
    value === 'queued' ||
    value === 'running' ||
    value === 'paused' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'cancelled'
  )
}

function isProviderName(value: string): value is ProviderName {
  return (
    value === 'openai' ||
    value === 'claude' ||
    value === 'anthropic' ||
    value === 'gemini' ||
    value === 'local'
  )
}

function isConversationRole(value: string): value is ConversationRole {
  return (
    value === 'user' ||
    value === 'assistant' ||
    value === 'system' ||
    value === 'tool'
  )
}

function isOrchestrationState(
  value: string,
): value is PersistedOrchestrationState {
  return (
    value === 'queued' ||
    value === 'planning' ||
    value === 'running' ||
    value === 'reviewing' ||
    value === 'paused' ||
    value === 'interrupted' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'cancelled'
  )
}

export function rowToProject(row: SqliteRow): Project {
  const status = requiredString(row, 'status')
  const projectType = requiredString(row, 'project_type')
  const framework = requiredString(row, 'framework')
  if (!isProjectStatus(status)) throw new StorageError('Invalid project status.')
  if (!isProjectType(projectType)) {
    throw new StorageError('Invalid project type.')
  }
  if (!isProjectFramework(framework)) {
    throw new StorageError('Invalid project framework.')
  }
  const rootPath = optionalString(row, 'root_path')
  const importedAt = optionalString(row, 'imported_at')
  const gitStatus = optionalString(row, 'git_status')
  if (
    gitStatus !== undefined &&
    gitStatus !== 'repository-directory' &&
    gitStatus !== 'repository-file' &&
    gitStatus !== 'not-repository'
  ) {
    throw new StorageError('Invalid project Git status.')
  }
  const languages = optionalStringArray(row, 'languages_json')
  const manifestInfo = optionalManifestInfo(row, 'manifest_info_json')
  const directoryTree = optionalStringArray(row, 'directory_tree_json')

  return {
    id: requiredString(row, 'id'),
    name: requiredString(row, 'name'),
    description: requiredString(row, 'description'),
    projectType,
    framework,
    status,
    ...(rootPath === undefined ? {} : { rootPath }),
    ...(importedAt === undefined ? {} : { importedAt }),
    ...(gitStatus === undefined ? {} : { gitStatus }),
    ...(languages === undefined ? {} : { languages }),
    ...(manifestInfo === undefined ? {} : { manifestInfo }),
    ...(directoryTree === undefined ? {} : { directoryTree }),
    createdAt: requiredString(row, 'created_at'),
    updatedAt: requiredString(row, 'updated_at'),
  }
}

export function rowToProjectTask(row: SqliteRow): ProjectTask {
  const status = requiredString(row, 'status')
  if (!isTaskStatus(status)) throw new StorageError('Invalid task status.')

  return {
    id: requiredString(row, 'id'),
    projectId: requiredString(row, 'project_id'),
    title: requiredString(row, 'title'),
    status,
    createdAt: requiredString(row, 'created_at'),
    updatedAt: requiredString(row, 'updated_at'),
  }
}

export function rowToMemory(row: SqliteRow): ProjectMemoryEntry {
  const type = requiredString(row, 'type')
  if (!isMemoryEntryType(type)) {
    throw new StorageError('Invalid project memory type.')
  }
  const source = optionalString(row, 'source')

  return {
    id: requiredString(row, 'id'),
    projectId: requiredString(row, 'project_id'),
    type,
    content: requiredString(row, 'content'),
    ...(source === undefined ? {} : { source }),
    createdAt: requiredString(row, 'created_at'),
    updatedAt: requiredString(row, 'updated_at'),
  }
}

export function rowToAgentTask(row: SqliteRow): AgentTask {
  const role = requiredString(row, 'role')
  const status = requiredString(row, 'status')
  const provider = optionalString(row, 'provider')
  if (!isAgentRole(role)) throw new StorageError('Invalid agent role.')
  if (!isAgentTaskStatus(status)) {
    throw new StorageError('Invalid agent task status.')
  }
  if (provider !== undefined && !isProviderName(provider)) {
    throw new StorageError('Invalid agent provider.')
  }
  const model = optionalString(row, 'model')
  const checkpoint = optionalString(row, 'checkpoint')

  return {
    id: requiredString(row, 'id'),
    projectId: requiredString(row, 'project_id'),
    role,
    title: requiredString(row, 'title'),
    status,
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    ...(checkpoint === undefined ? {} : { checkpoint }),
    createdAt: requiredString(row, 'created_at'),
    updatedAt: requiredString(row, 'updated_at'),
  }
}

export function rowToProvider(row: SqliteRow): ProviderConfig {
  const provider = requiredString(row, 'provider')
  if (!isProviderName(provider)) {
    throw new StorageError('Invalid provider name.')
  }
  const baseUrl = optionalString(row, 'base_url')

  return {
    id: requiredString(row, 'id'),
    provider,
    model: requiredString(row, 'model'),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    createdAt: requiredString(row, 'created_at'),
    updatedAt: requiredString(row, 'updated_at'),
  }
}

export function rowToProjectSetting(row: SqliteRow): ProjectSetting {
  return {
    projectId: requiredString(row, 'project_id'),
    key: requiredString(row, 'key'),
    value: requiredString(row, 'value'),
    createdAt: requiredString(row, 'created_at'),
    updatedAt: requiredString(row, 'updated_at'),
  }
}

export function rowToConversation(
  row: SqliteRow,
): ConversationHistoryEntry {
  const role = requiredString(row, 'role')
  if (!isConversationRole(role)) {
    throw new StorageError('Invalid conversation role.')
  }
  const provider = optionalString(row, 'provider')
  const model = optionalString(row, 'model')
  const source = optionalString(row, 'source')

  return {
    id: requiredString(row, 'id'),
    projectId: requiredString(row, 'project_id'),
    role,
    content: requiredString(row, 'content'),
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    ...(source === undefined ? {} : { source }),
    createdAt: requiredString(row, 'created_at'),
    updatedAt: requiredString(row, 'updated_at'),
  }
}

export function rowToOrchestrationRun(
  row: SqliteRow,
): OrchestrationRunRecord {
  const state = requiredString(row, 'state')
  if (!isOrchestrationState(state)) {
    throw new StorageError('Invalid orchestration run state.')
  }
  const finalResultJson = optionalString(row, 'final_result_json')
  const failureCode = optionalString(row, 'failure_code')
  const completedAt = optionalString(row, 'completed_at')

  return {
    runId: requiredString(row, 'run_id'),
    projectId: requiredString(row, 'project_id'),
    userRequest: requiredString(row, 'user_request'),
    provider: requiredString(row, 'provider'),
    model: requiredString(row, 'model'),
    state,
    taskPlanJson: requiredString(row, 'task_plan_json'),
    taskStatesJson: requiredString(row, 'task_states_json'),
    outcomesJson: requiredString(row, 'outcomes_json'),
    checkpoint: requiredString(row, 'checkpoint'),
    ...(finalResultJson === undefined ? {} : { finalResultJson }),
    ...(failureCode === undefined ? {} : { failureCode }),
    createdAt: requiredString(row, 'created_at'),
    updatedAt: requiredString(row, 'updated_at'),
    ...(completedAt === undefined ? {} : { completedAt }),
  }
}
