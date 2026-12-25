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

export type AIProviderName =
  | 'openai'
  | 'anthropic'
  | 'claude'
  | 'gemini'
  | 'local'

export type ProviderName = AIProviderName

export type AIMessageRole = 'system' | 'user' | 'assistant' | 'tool'

export interface AIMessage {
  role: AIMessageRole
  content: string
  name?: string
}

export type AIProviderErrorCode =
  | 'unauthenticated'
  | 'permission_denied'
  | 'rate_limited'
  | 'invalid_request'
  | 'context_length_exceeded'
  | 'timeout'
  | 'cancelled'
  | 'network'
  | 'provider_unavailable'
  | 'invalid_response'

export interface AIProviderError {
  code: AIProviderErrorCode
  message: string
  retryable: boolean
  provider?: AIProviderName
  statusCode?: number
  requestId?: string
}

export type AIFinishReason =
  | 'stop'
  | 'length'
  | 'cancelled'
  | 'tool'
  | 'content_filter'
  | 'unknown'

export interface AIStreamUsage {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
}

export type AIStreamEvent =
  | {
      type: 'start'
      requestId: string
    }
  | {
      type: 'delta'
      requestId: string
      text: string
    }
  | {
      type: 'usage'
      requestId: string
      usage: AIStreamUsage
    }
  | {
      type: 'complete'
      requestId: string
      finishReason: AIFinishReason
    }
  | {
      type: 'cancelled'
      requestId: string
      reason?: string
    }
  | {
      type: 'error'
      requestId: string
      error: AIProviderError
    }

export interface AIProviderRequestOptions {
  temperature?: number
  maxOutputTokens?: number
  timeoutMs?: number
  stopSequences?: string[]
}

export interface ProjectContextFile {
  path: string
  content?: string
  sha256?: string
  truncated?: boolean
}

export interface ProjectContext {
  projectId: string
  projectRootIdentity?: string
  projectName: string
  projectDescription: string
  projectType: ProjectType
  framework: ProjectFramework
  languages: readonly string[]
  tasks: readonly ProjectTask[]
  memory: readonly ProjectMemoryEntry[]
  messages: readonly AIMessage[]
  includedFiles: readonly ProjectContextFile[]
  omissions: readonly string[]
}

export interface ProjectContextSnapshot {
  contextId: string
  projectId: string
  capturedAt: string
  contextVersion: 1
  contextHash: string
  context: ProjectContext
  warnings: readonly string[]
}

export interface AIProviderRequest {
  requestId: string
  projectId: string
  provider: AIProviderName
  model: string
  role: AgentRole
  messages: readonly AIMessage[]
  context: ProjectContextSnapshot
  options?: AIProviderRequestOptions
}

export interface AIProviderAdapter {
  readonly name: AIProviderName
  validateRequest(request: AIProviderRequest): void
  stream(
    request: AIProviderRequest,
    signal: AbortSignal,
  ): AsyncIterable<AIStreamEvent>
  dispose?(): void
}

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
