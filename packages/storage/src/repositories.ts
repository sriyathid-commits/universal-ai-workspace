import type {
  AgentTask,
  AgentTaskRepository,
  Project,
  ProjectMemoryEntry,
  ProjectMemoryRepository,
  ProjectRepository,
  ProjectTask,
  ProjectTaskRepository,
  ProviderConfig,
  ProviderRepository,
  WorkspaceStore,
} from '@universal-ai/project-core'
import type { DatabaseSync } from 'node:sqlite'

import { closeSqliteDatabase, withTransaction } from './database.js'
import {
  StorageNotFoundError,
  wrapStorageError,
} from './errors.js'
import {
  rowToAgentTask,
  rowToConversation,
  rowToMemory,
  rowToOrchestrationRun,
  rowToProject,
  rowToProjectSetting,
  rowToProjectTask,
  rowToProvider,
} from './mappers.js'
import type {
  ConversationHistoryEntry,
  ConversationHistoryRepository,
  OrchestrationRunRecord,
  OrchestrationRunRepository,
  ProjectSetting,
  ProjectSettingsRepository,
} from './types.js'

function orchestrationRunValues(run: OrchestrationRunRecord) {
  return [
    run.runId,
    run.projectId,
    run.userRequest,
    run.provider,
    run.model,
    run.state,
    run.taskPlanJson,
    run.taskStatesJson,
    run.outcomesJson,
    run.checkpoint,
    run.finalResultJson ?? null,
    run.failureCode ?? null,
    run.createdAt,
    run.updatedAt,
    run.completedAt ?? null,
  ]
}

function insertConversationOnce(
  database: DatabaseSync,
  entry: ConversationHistoryEntry,
): void {
  const existing = database
    .prepare(
      `SELECT project_id, role, content, provider, model, source,
              created_at, updated_at
       FROM conversation_history
       WHERE id = ?`,
    )
    .get(entry.id)
  if (existing) {
    const matches =
      existing.project_id === entry.projectId &&
      existing.role === entry.role &&
      existing.content === entry.content &&
      existing.provider === (entry.provider ?? null) &&
      existing.model === (entry.model ?? null) &&
      existing.source === (entry.source ?? null) &&
      existing.created_at === entry.createdAt &&
      existing.updated_at === entry.updatedAt
    if (!matches) {
      throw new Error('The orchestration conversation entry conflicts with an existing entry.')
    }
    return
  }
  database
    .prepare(
      `INSERT INTO conversation_history(
         id, project_id, role, content, provider, model, source,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      entry.id,
      entry.projectId,
      entry.role,
      entry.content,
      entry.provider ?? null,
      entry.model ?? null,
      entry.source ?? null,
      entry.createdAt,
      entry.updatedAt,
    )
}

function requireChanged(changes: number | bigint, entity: string): void {
  if (Number(changes) !== 1) {
    throw new StorageNotFoundError(`${entity} was not found.`)
  }
}

export class SqliteProjectRepository implements ProjectRepository {
  constructor(private readonly database: DatabaseSync) {}

  list(): Promise<Project[]> {
    try {
      return Promise.resolve(
        this.database
          .prepare(
            `SELECT id, name, description, project_type, framework, status,
                    root_path, imported_at, git_status, languages_json,
                    manifest_info_json, directory_tree_json,
                    created_at, updated_at
             FROM projects
             ORDER BY updated_at DESC`,
          )
          .all()
          .map(rowToProject),
      )
    } catch (error) {
      return Promise.reject(wrapStorageError('list projects', error))
    }
  }

  getById(id: string): Promise<Project | undefined> {
    try {
      const row = this.database
        .prepare(
          `SELECT id, name, description, project_type, framework, status,
                  root_path, imported_at, git_status, languages_json,
                  manifest_info_json, directory_tree_json,
                  created_at, updated_at
           FROM projects
           WHERE id = ?`,
        )
        .get(id)
      return Promise.resolve(row ? rowToProject(row) : undefined)
    } catch (error) {
      return Promise.reject(wrapStorageError('retrieve project', error))
    }
  }

  create(project: Project): Promise<Project> {
    try {
      const result = this.database
        .prepare(
          `INSERT INTO projects(
             id, name, description, project_type, framework, status,
             root_path, imported_at, git_status, languages_json,
             manifest_info_json, directory_tree_json, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          project.id,
          project.name,
          project.description,
          project.projectType,
          project.framework,
          project.status,
          project.rootPath ?? null,
          project.importedAt ?? null,
          project.gitStatus ?? null,
          project.languages ? JSON.stringify(project.languages) : null,
          project.manifestInfo
            ? JSON.stringify(project.manifestInfo)
            : null,
          project.directoryTree
            ? JSON.stringify(project.directoryTree)
            : null,
          project.createdAt,
          project.updatedAt,
        )
      requireChanged(result.changes, 'Project')
      return Promise.resolve(project)
    } catch (error) {
      return Promise.reject(wrapStorageError('create project', error))
    }
  }

  update(project: Project): Promise<Project> {
    try {
      const result = this.database
        .prepare(
          `UPDATE projects
           SET name = ?, description = ?, project_type = ?, framework = ?,
               status = ?, root_path = ?, imported_at = ?, git_status = ?,
               languages_json = ?, manifest_info_json = ?,
               directory_tree_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          project.name,
          project.description,
          project.projectType,
          project.framework,
          project.status,
          project.rootPath ?? null,
          project.importedAt ?? null,
          project.gitStatus ?? null,
          project.languages ? JSON.stringify(project.languages) : null,
          project.manifestInfo
            ? JSON.stringify(project.manifestInfo)
            : null,
          project.directoryTree
            ? JSON.stringify(project.directoryTree)
            : null,
          project.updatedAt,
          project.id,
        )
      requireChanged(result.changes, 'Project')
      return Promise.resolve(project)
    } catch (error) {
      return Promise.reject(wrapStorageError('update project', error))
    }
  }

  delete(id: string): Promise<void> {
    try {
      const result = this.database
        .prepare('DELETE FROM projects WHERE id = ?')
        .run(id)
      requireChanged(result.changes, 'Project')
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(wrapStorageError('delete project', error))
    }
  }
}

export class SqliteProjectTaskRepository
  implements ProjectTaskRepository
{
  constructor(private readonly database: DatabaseSync) {}

  listByProject(projectId: string): Promise<ProjectTask[]> {
    try {
      return Promise.resolve(
        this.database
          .prepare(
            `SELECT id, project_id, title, status, created_at, updated_at
             FROM project_tasks
             WHERE project_id = ?
             ORDER BY updated_at DESC`,
          )
          .all(projectId)
          .map(rowToProjectTask),
      )
    } catch (error) {
      return Promise.reject(wrapStorageError('list project tasks', error))
    }
  }

  create(task: ProjectTask): Promise<ProjectTask> {
    try {
      const result = this.database
        .prepare(
          `INSERT INTO project_tasks(
             id, project_id, title, status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          task.id,
          task.projectId,
          task.title,
          task.status,
          task.createdAt,
          task.updatedAt,
        )
      requireChanged(result.changes, 'Project task')
      return Promise.resolve(task)
    } catch (error) {
      return Promise.reject(wrapStorageError('create project task', error))
    }
  }

  update(task: ProjectTask): Promise<ProjectTask> {
    try {
      const result = this.database
        .prepare(
          `UPDATE project_tasks
           SET title = ?, status = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(task.title, task.status, task.updatedAt, task.id)
      requireChanged(result.changes, 'Project task')
      return Promise.resolve(task)
    } catch (error) {
      return Promise.reject(wrapStorageError('update project task', error))
    }
  }

  delete(id: string): Promise<void> {
    try {
      const result = this.database
        .prepare('DELETE FROM project_tasks WHERE id = ?')
        .run(id)
      requireChanged(result.changes, 'Project task')
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(wrapStorageError('delete project task', error))
    }
  }
}

export class SqliteProjectMemoryRepository
  implements ProjectMemoryRepository
{
  constructor(private readonly database: DatabaseSync) {}

  listByProject(projectId: string): Promise<ProjectMemoryEntry[]> {
    try {
      return Promise.resolve(
        this.database
          .prepare(
            `SELECT id, project_id, type, content, source, created_at, updated_at
             FROM project_memory
             WHERE project_id = ?
             ORDER BY updated_at DESC`,
          )
          .all(projectId)
          .map(rowToMemory),
      )
    } catch (error) {
      return Promise.reject(wrapStorageError('list project memory', error))
    }
  }

  create(entry: ProjectMemoryEntry): Promise<ProjectMemoryEntry> {
    try {
      const result = this.database
        .prepare(
          `INSERT INTO project_memory(
             id, project_id, type, content, source, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entry.id,
          entry.projectId,
          entry.type,
          entry.content,
          entry.source ?? null,
          entry.createdAt,
          entry.updatedAt,
        )
      requireChanged(result.changes, 'Project memory')
      return Promise.resolve(entry)
    } catch (error) {
      return Promise.reject(wrapStorageError('create project memory', error))
    }
  }

  update(entry: ProjectMemoryEntry): Promise<ProjectMemoryEntry> {
    try {
      const result = this.database
        .prepare(
          `UPDATE project_memory
           SET type = ?, content = ?, source = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          entry.type,
          entry.content,
          entry.source ?? null,
          entry.updatedAt,
          entry.id,
        )
      requireChanged(result.changes, 'Project memory')
      return Promise.resolve(entry)
    } catch (error) {
      return Promise.reject(wrapStorageError('update project memory', error))
    }
  }

  delete(id: string): Promise<void> {
    try {
      const result = this.database
        .prepare('DELETE FROM project_memory WHERE id = ?')
        .run(id)
      requireChanged(result.changes, 'Project memory')
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(wrapStorageError('delete project memory', error))
    }
  }
}

export class SqliteAgentTaskRepository implements AgentTaskRepository {
  constructor(private readonly database: DatabaseSync) {}

  listByProject(projectId: string): Promise<AgentTask[]> {
    try {
      return Promise.resolve(
        this.database
          .prepare(
            `SELECT id, project_id, role, title, status, provider, model,
                    checkpoint, created_at, updated_at
             FROM agent_tasks
             WHERE project_id = ?
             ORDER BY updated_at DESC`,
          )
          .all(projectId)
          .map(rowToAgentTask),
      )
    } catch (error) {
      return Promise.reject(wrapStorageError('list agent tasks', error))
    }
  }

  create(task: AgentTask): Promise<AgentTask> {
    try {
      const result = this.database
        .prepare(
          `INSERT INTO agent_tasks(
             id, project_id, role, title, status, provider, model,
             checkpoint, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          task.id,
          task.projectId,
          task.role,
          task.title,
          task.status,
          task.provider ?? null,
          task.model ?? null,
          task.checkpoint ?? null,
          task.createdAt,
          task.updatedAt,
        )
      requireChanged(result.changes, 'Agent task')
      return Promise.resolve(task)
    } catch (error) {
      return Promise.reject(wrapStorageError('create agent task', error))
    }
  }

  update(task: AgentTask): Promise<AgentTask> {
    try {
      const result = this.database
        .prepare(
          `UPDATE agent_tasks
           SET role = ?, title = ?, status = ?, provider = ?, model = ?,
               checkpoint = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          task.role,
          task.title,
          task.status,
          task.provider ?? null,
          task.model ?? null,
          task.checkpoint ?? null,
          task.updatedAt,
          task.id,
        )
      requireChanged(result.changes, 'Agent task')
      return Promise.resolve(task)
    } catch (error) {
      return Promise.reject(wrapStorageError('update agent task', error))
    }
  }
}

export class SqliteProviderRepository implements ProviderRepository {
  constructor(private readonly database: DatabaseSync) {}

  list(): Promise<ProviderConfig[]> {
    try {
      return Promise.resolve(
        this.database
          .prepare(
            `SELECT id, provider, model, base_url, created_at, updated_at
             FROM provider_configs
             ORDER BY updated_at DESC`,
          )
          .all()
          .map(rowToProvider),
      )
    } catch (error) {
      return Promise.reject(wrapStorageError('list provider configs', error))
    }
  }

  getById(id: string): Promise<ProviderConfig | undefined> {
    try {
      const row = this.database
        .prepare(
          `SELECT id, provider, model, base_url, created_at, updated_at
           FROM provider_configs
           WHERE id = ?`,
        )
        .get(id)
      return Promise.resolve(row ? rowToProvider(row) : undefined)
    } catch (error) {
      return Promise.reject(wrapStorageError('retrieve provider config', error))
    }
  }

  create(config: ProviderConfig): Promise<ProviderConfig> {
    try {
      const result = this.database
        .prepare(
          `INSERT INTO provider_configs(
             id, provider, model, base_url, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          config.id,
          config.provider,
          config.model,
          config.baseUrl ?? null,
          config.createdAt,
          config.updatedAt,
        )
      requireChanged(result.changes, 'Provider config')
      return Promise.resolve(config)
    } catch (error) {
      return Promise.reject(wrapStorageError('create provider config', error))
    }
  }

  update(config: ProviderConfig): Promise<ProviderConfig> {
    try {
      const result = this.database
        .prepare(
          `UPDATE provider_configs
           SET provider = ?, model = ?, base_url = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          config.provider,
          config.model,
          config.baseUrl ?? null,
          config.updatedAt,
          config.id,
        )
      requireChanged(result.changes, 'Provider config')
      return Promise.resolve(config)
    } catch (error) {
      return Promise.reject(wrapStorageError('update provider config', error))
    }
  }

  delete(id: string): Promise<void> {
    try {
      const result = this.database
        .prepare('DELETE FROM provider_configs WHERE id = ?')
        .run(id)
      requireChanged(result.changes, 'Provider config')
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(wrapStorageError('delete provider config', error))
    }
  }
}

export class SqliteProjectSettingsRepository
  implements ProjectSettingsRepository
{
  constructor(private readonly database: DatabaseSync) {}

  listByProject(projectId: string): ProjectSetting[] {
    try {
      return this.database
        .prepare(
          `SELECT project_id, key, value, created_at, updated_at
           FROM project_settings
           WHERE project_id = ?
           ORDER BY key`,
        )
        .all(projectId)
        .map(rowToProjectSetting)
    } catch (error) {
      throw wrapStorageError('list project settings', error)
    }
  }

  set(projectId: string, key: string, value: string): ProjectSetting {
    const now = new Date().toISOString()
    try {
      this.database
        .prepare(
          `INSERT INTO project_settings(
             project_id, key, value, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(project_id, key) DO UPDATE SET
             value = excluded.value,
             updated_at = excluded.updated_at`,
        )
        .run(projectId, key, value, now, now)
      const row = this.database
        .prepare(
          `SELECT project_id, key, value, created_at, updated_at
           FROM project_settings
           WHERE project_id = ? AND key = ?`,
        )
        .get(projectId, key)
      if (!row) throw new StorageNotFoundError('Project setting was not found.')
      return rowToProjectSetting(row)
    } catch (error) {
      throw wrapStorageError('save project setting', error)
    }
  }

  delete(projectId: string, key: string): void {
    try {
      const result = this.database
        .prepare(
          'DELETE FROM project_settings WHERE project_id = ? AND key = ?',
        )
        .run(projectId, key)
      requireChanged(result.changes, 'Project setting')
    } catch (error) {
      throw wrapStorageError('delete project setting', error)
    }
  }
}

export class SqliteConversationHistoryRepository
  implements ConversationHistoryRepository
{
  constructor(private readonly database: DatabaseSync) {}

  listByProject(projectId: string): ConversationHistoryEntry[] {
    try {
      return this.database
        .prepare(
          `SELECT id, project_id, role, content, provider, model, source,
                  created_at, updated_at
           FROM conversation_history
           WHERE project_id = ?
           ORDER BY created_at ASC`,
        )
        .all(projectId)
        .map(rowToConversation)
    } catch (error) {
      throw wrapStorageError('list conversation history', error)
    }
  }

  create(entry: ConversationHistoryEntry): ConversationHistoryEntry {
    try {
      const result = this.database
        .prepare(
          `INSERT INTO conversation_history(
             id, project_id, role, content, provider, model, source,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entry.id,
          entry.projectId,
          entry.role,
          entry.content,
          entry.provider ?? null,
          entry.model ?? null,
          entry.source ?? null,
          entry.createdAt,
          entry.updatedAt,
        )
      requireChanged(result.changes, 'Conversation history')
      return entry
    } catch (error) {
      throw wrapStorageError('create conversation history', error)
    }
  }

  delete(id: string): void {
    try {
      const result = this.database
        .prepare('DELETE FROM conversation_history WHERE id = ?')
        .run(id)
      requireChanged(result.changes, 'Conversation history')
    } catch (error) {
      throw wrapStorageError('delete conversation history', error)
    }
  }
}

export class SqliteOrchestrationRunRepository
  implements OrchestrationRunRepository
{
  constructor(private readonly database: DatabaseSync) {}

  create(
    run: OrchestrationRunRecord,
    requestEntry: ConversationHistoryEntry,
  ): Promise<void> {
    try {
      if (
        requestEntry.projectId !== run.projectId ||
        requestEntry.role !== 'user' ||
        requestEntry.content !== run.userRequest
      ) {
        throw new Error('The orchestration request conversation entry is invalid.')
      }
      withTransaction(this.database, () => {
        this.database
          .prepare(
            `INSERT INTO orchestration_runs(
               run_id, project_id, user_request, provider, model, state,
               task_plan_json, task_states_json, outcomes_json, checkpoint,
               final_result_json, failure_code, created_at, updated_at,
               completed_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(...orchestrationRunValues(run))
        insertConversationOnce(this.database, requestEntry)
      })
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(wrapStorageError('create orchestration run', error))
    }
  }

  update(
    run: OrchestrationRunRecord,
    finalEntry?: ConversationHistoryEntry,
  ): Promise<void> {
    try {
      if (
        (run.state === 'completed') !== (finalEntry !== undefined) ||
        (finalEntry !== undefined &&
          (finalEntry.projectId !== run.projectId ||
            finalEntry.role !== 'assistant'))
      ) {
        throw new Error('The orchestration completion entry is invalid.')
      }
      withTransaction(this.database, () => {
        const result = this.database
          .prepare(
            `UPDATE orchestration_runs
             SET state = ?, task_plan_json = ?, task_states_json = ?,
                 outcomes_json = ?, checkpoint = ?, final_result_json = ?,
                 failure_code = ?, updated_at = ?, completed_at = ?
             WHERE run_id = ? AND project_id = ?`,
          )
          .run(
            run.state,
            run.taskPlanJson,
            run.taskStatesJson,
            run.outcomesJson,
            run.checkpoint,
            run.finalResultJson ?? null,
            run.failureCode ?? null,
            run.updatedAt,
            run.completedAt ?? null,
            run.runId,
            run.projectId,
          )
        requireChanged(result.changes, 'Orchestration run')
        if (finalEntry) insertConversationOnce(this.database, finalEntry)
      })
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(wrapStorageError('update orchestration run', error))
    }
  }

  getById(runId: string): Promise<OrchestrationRunRecord | undefined> {
    try {
      const row = this.database
        .prepare(
          `SELECT run_id, project_id, user_request, provider, model, state,
                  task_plan_json, task_states_json, outcomes_json, checkpoint,
                  final_result_json, failure_code, created_at, updated_at,
                  completed_at
           FROM orchestration_runs
           WHERE run_id = ?`,
        )
        .get(runId)
      return Promise.resolve(row ? rowToOrchestrationRun(row) : undefined)
    } catch (error) {
      return Promise.reject(wrapStorageError('retrieve orchestration run', error))
    }
  }

  listByProject(
    projectId: string,
    limit = 50,
  ): Promise<OrchestrationRunRecord[]> {
    try {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new Error('Orchestration history limit is invalid.')
      }
      const rows = this.database
        .prepare(
          `SELECT run_id, project_id, user_request, provider, model, state,
                  task_plan_json, task_states_json, outcomes_json, checkpoint,
                  final_result_json, failure_code, created_at, updated_at,
                  completed_at
           FROM orchestration_runs
           WHERE project_id = ?
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .all(projectId, limit)
      return Promise.resolve(rows.map(rowToOrchestrationRun))
    } catch (error) {
      return Promise.reject(
        wrapStorageError('list project orchestration runs', error),
      )
    }
  }

  listActive(): Promise<OrchestrationRunRecord[]> {
    try {
      const rows = this.database
        .prepare(
          `SELECT run_id, project_id, user_request, provider, model, state,
                  task_plan_json, task_states_json, outcomes_json, checkpoint,
                  final_result_json, failure_code, created_at, updated_at,
                  completed_at
           FROM orchestration_runs
           WHERE state IN ('queued', 'planning', 'running', 'reviewing', 'paused')
           ORDER BY created_at`,
        )
        .all()
      return Promise.resolve(rows.map(rowToOrchestrationRun))
    } catch (error) {
      return Promise.reject(
        wrapStorageError('list active orchestration runs', error),
      )
    }
  }
}

export class SqliteWorkspaceStore implements WorkspaceStore {
  readonly projects: ProjectRepository
  readonly tasks: ProjectTaskRepository
  readonly memory: ProjectMemoryRepository
  readonly agentTasks: AgentTaskRepository
  readonly providers: ProviderRepository
  readonly settings: ProjectSettingsRepository
  readonly conversationHistory: ConversationHistoryRepository
  readonly orchestrationRuns: OrchestrationRunRepository

  constructor(
    private readonly database: DatabaseSync,
    readonly databasePath: string,
  ) {
    this.projects = new SqliteProjectRepository(database)
    this.tasks = new SqliteProjectTaskRepository(database)
    this.memory = new SqliteProjectMemoryRepository(database)
    this.agentTasks = new SqliteAgentTaskRepository(database)
    this.providers = new SqliteProviderRepository(database)
    this.settings = new SqliteProjectSettingsRepository(database)
    this.conversationHistory =
      new SqliteConversationHistoryRepository(database)
    this.orchestrationRuns =
      new SqliteOrchestrationRunRepository(database)
  }

  get isOpen(): boolean {
    return this.database.isOpen
  }

  get schemaVersion(): number {
    const row = this.database
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get()
    return row ? Number(row.version ?? 0) : 0
  }

  createProjectWithSettings(
    project: Project,
    settings: Readonly<Record<string, string>>,
  ): Promise<Project> {
    try {
      return Promise.resolve(
        withTransaction(this.database, () => {
          const result = this.database
            .prepare(
              `INSERT INTO projects(
                 id, name, description, project_type, framework, status,
                 root_path, imported_at, git_status, languages_json,
                 manifest_info_json, directory_tree_json,
                 created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              project.id,
              project.name,
              project.description,
              project.projectType,
              project.framework,
              project.status,
              project.rootPath ?? null,
              project.importedAt ?? null,
              project.gitStatus ?? null,
              project.languages ? JSON.stringify(project.languages) : null,
              project.manifestInfo
                ? JSON.stringify(project.manifestInfo)
                : null,
              project.directoryTree
                ? JSON.stringify(project.directoryTree)
                : null,
              project.createdAt,
              project.updatedAt,
            )
          requireChanged(result.changes, 'Project')
          for (const [key, value] of Object.entries(settings)) {
            this.settings.set(project.id, key, value)
          }
          return project
        }),
      )
    } catch (error) {
      return Promise.reject(
        wrapStorageError('create project with settings', error),
      )
    }
  }

  close(): void {
    closeSqliteDatabase(this.database)
  }
}
