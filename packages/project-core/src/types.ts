export type ProjectStatus = 'planning' | 'ready' | 'in-progress'

export type ProjectType =
  | 'web'
  | 'mobile'
  | 'desktop'
  | 'full-stack'
  | 'ai'
  | 'unknown'

export type ProjectFramework =
  | 'react-typescript'
  | 'python-fastapi'
  | 'node-express'
  | 'unknown'

export type TaskStatus = 'pending' | 'in-progress' | 'completed' | 'blocked'

export type AgentRole =
  | 'planner'
  | 'coder'
  | 'tester'
  | 'debugger'
  | 'devops'
  | 'documenter'
  | 'reviewer'

export type AgentTaskStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type MemoryEntryType =
  | 'decision'
  | 'unfinished-task'
  | 'conversation'
  | 'note'

export type ProviderName = 'openai' | 'claude' | 'gemini' | 'local'

export interface ProjectManifestInfo {
  names: string[]
  packageName?: string
  packageVersion?: string
  dependencyCount?: number
  scriptNames?: string[]
  pythonRequires?: string
  rustPackageName?: string
  goModule?: string
}

export interface Project {
  id: string
  name: string
  description: string
  projectType: ProjectType
  framework: ProjectFramework
  status: ProjectStatus
  rootPath?: string
  importedAt?: string
  gitStatus?: 'repository-directory' | 'repository-file' | 'not-repository'
  languages?: string[]
  manifestInfo?: ProjectManifestInfo
  directoryTree?: string[]
  createdAt: string
  updatedAt: string
}

export interface ProjectTask {
  id: string
  projectId: string
  title: string
  status: TaskStatus
  createdAt: string
  updatedAt: string
}

export interface ProjectMemoryEntry {
  id: string
  projectId: string
  type: MemoryEntryType
  content: string
  source?: string
  createdAt: string
  updatedAt: string
}

export interface AgentTask {
  id: string
  projectId: string
  role: AgentRole
  title: string
  status: AgentTaskStatus
  provider?: ProviderName
  model?: string
  checkpoint?: string
  createdAt: string
  updatedAt: string
}

export interface ProviderConfig {
  id: string
  provider: ProviderName
  model: string
  baseUrl?: string
  createdAt: string
  updatedAt: string
}
