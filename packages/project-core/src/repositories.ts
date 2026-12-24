import type {
  AgentTask,
  Project,
  ProjectMemoryEntry,
  ProjectTask,
  ProviderConfig,
} from './types.js'

export interface ProjectRepository {
  list(): Promise<Project[]>
  getById(id: string): Promise<Project | undefined>
  create(project: Project): Promise<Project>
  update(project: Project): Promise<Project>
  delete(id: string): Promise<void>
}

export interface ProjectTaskRepository {
  listByProject(projectId: string): Promise<ProjectTask[]>
  create(task: ProjectTask): Promise<ProjectTask>
  update(task: ProjectTask): Promise<ProjectTask>
  delete(id: string): Promise<void>
}

export interface ProjectMemoryRepository {
  listByProject(projectId: string): Promise<ProjectMemoryEntry[]>
  create(entry: ProjectMemoryEntry): Promise<ProjectMemoryEntry>
  update(entry: ProjectMemoryEntry): Promise<ProjectMemoryEntry>
  delete(id: string): Promise<void>
}

export interface AgentTaskRepository {
  listByProject(projectId: string): Promise<AgentTask[]>
  create(task: AgentTask): Promise<AgentTask>
  update(task: AgentTask): Promise<AgentTask>
}

export interface ProviderRepository {
  list(): Promise<ProviderConfig[]>
  getById(id: string): Promise<ProviderConfig | undefined>
  create(config: ProviderConfig): Promise<ProviderConfig>
  update(config: ProviderConfig): Promise<ProviderConfig>
  delete(id: string): Promise<void>
}

export interface WorkspaceStore {
  projects: ProjectRepository
  tasks: ProjectTaskRepository
  memory: ProjectMemoryRepository
  agentTasks: AgentTaskRepository
  providers: ProviderRepository
}
