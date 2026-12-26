import { useEffect, useRef, useState } from 'react'
import './App.css'
import { buildProjectFiles, type ProjectFile } from './projectScaffolder'
import { applyAIChatEvent, type ChatMessage } from './aiChatState'
import AgentOrchestrationPanel from './AgentOrchestrationPanel'
import type {
  OrchestrationEvent,
  OrchestrationRun,
} from './agentOrchestrationState'

type AIProvider = 'openai' | 'anthropic' | 'gemini' | 'local'
type AgentRole =
  | 'planner'
  | 'coder'
  | 'tester'
  | 'debugger'
  | 'devops'
  | 'documenter'
  | 'reviewer'

type AIProviderStatus = {
  provider: AIProvider
  configured: boolean
  configurationError?: string
  credentialRequired: boolean
  credentialSaved: boolean
  credentialStatus: 'saved' | 'not-saved' | 'unavailable' | 'not-required'
  models: string[]
  model?: string
  endpoint?: string
}

type AIConversationMessage = {
  role: 'user' | 'assistant'
  content: string
  provider?: string
  model?: string
  createdAt: string
}

type ProjectStatus = 'Planning' | 'Ready' | 'In progress'

type Project = {
  id: string
  name: string
  description: string
  framework: string
  projectType: string
  status: ProjectStatus
  updatedAt: string
  tasks: string[]
  desktopManaged?: boolean
  languages?: string[]
  fileCount?: number
}

type WorkspaceView = 'workspace' | 'chat' | 'agents' | 'providers'

const AI_PROVIDERS: { id: AIProvider; label: string }[] = [
  { id: 'openai', label: 'OpenAI' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'gemini', label: 'Google Gemini' },
  { id: 'local', label: 'Local models' },
]

const AGENT_ROLES: { id: AgentRole; label: string }[] = [
  { id: 'planner', label: 'Planner' },
  { id: 'coder', label: 'Coder' },
  { id: 'tester', label: 'Tester' },
  { id: 'debugger', label: 'Debugger' },
  { id: 'reviewer', label: 'Reviewer' },
  { id: 'documenter', label: 'Documentation' },
  { id: 'devops', label: 'DevOps' },
]

type ImportedProject = {
  id: string
  name: string
  description: string
  framework: string
  projectType: string
  frameworkKey: string
  projectTypeKey: string
  languages: string[]
  fileCount: number
  truncated: boolean
  warnings: string[]
}

type ProjectFileEntry = {
  path: string
  type: 'file' | 'directory'
}

type TerminalEvent = {
  runId: string
  type:
    | 'output'
    | 'output-limit'
    | 'exit'
    | 'error'
    | 'timeout'
    | 'cancelled'
  stream?: 'stdout' | 'stderr'
  text?: string
  code?: number | null
  signal?: string | null
  message?: string
}

type AIStreamEvent = {
  type: 'start' | 'delta' | 'usage' | 'complete' | 'cancelled' | 'error'
  requestId: string
  text?: string
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number }
  finishReason?: string
  reason?: string
  error?: {
    code: string
    message: string
    retryable: boolean
    provider?: string
    statusCode?: number
  }
}

type BuildTestOperation = 'build' | 'test'

type BuildTestAvailability = {
  supported: boolean
  reason?: string
  operations: Record<
    BuildTestOperation,
    { available: boolean; script?: BuildTestOperation; reason?: string }
  >
}

type BuildTestStatus =
  | 'waiting-for-approval'
  | 'running'
  | 'passed'
  | 'failed'
  | 'cancelled'
  | 'timed-out'

type BuildTestRun = {
  projectId: string
  operation: BuildTestOperation
  status: BuildTestStatus
  runId?: string
  output: string
  message?: string
  exitCode?: number | null
}

type FileTreeNode = {
  name: string
  path: string
  type: 'file' | 'directory'
  children: FileTreeNode[]
}

type WorkspaceApi = {
  createProject: (project: {
    name: string
    description: string
    files: ProjectFile[]
    projectType?: string
    framework?: string
  }) => Promise<{
    canceled: boolean
    projectId?: string
  }>
  importProject: () => Promise<{
    canceled: boolean
    project?: ImportedProject
  }>
  listProjectFiles: (projectId: string) => Promise<{
    entries: ProjectFileEntry[]
    truncated: boolean
    warnings: string[]
  }>
  readProjectFile: (request: {
    projectId: string
    relativePath: string
  }) => Promise<{ path: string; content: string; size: number }>
  writeProjectFile: (request: {
    projectId: string
    relativePath: string
    content: string
  }) => Promise<{ path: string; size: number }>
  getBuildTestOperations: (request: {
    projectId: string
  }) => Promise<BuildTestAvailability>
  runBuildTest: (request: {
    projectId: string
    operation: BuildTestOperation
  }) => Promise<
    | { runId: string; cancelled: false }
    | {
        cancelled: true
        reason: 'approval-declined' | 'project-changed'
      }
  >
  startTerminalRun: (request: {
    runId: string
    projectId: string
    command: string
    cwd?: string
    timeoutMs?: number
  }) => Promise<{ runId: string }>
  cancelTerminalRun: (runId: string) => Promise<{ cancelled: boolean }>
  cancelProjectTerminalRuns: (
    projectId: string,
  ) => Promise<{ cancelled: number }>
  cancelProjectAIRequests: (
    projectId: string,
  ) => Promise<{ cancelled: number }>
  startAIRequest: (request: {
    projectId: string
    provider: AIProvider
    model: string
    role: AgentRole
    message: string
  }) => Promise<{ requestId: string }>
  cancelAIRequest: (requestId: string) => Promise<{ cancelled: boolean }>
  getAIConversationHistory: (projectId: string) => Promise<{
    messages: AIConversationMessage[]
  }>
  getAIProviderSettings: () => Promise<{
    providers: AIProviderStatus[]
  }>
  saveAIProviderKey: (request: {
    provider: Exclude<AIProvider, 'local'>
    apiKey: string
  }) => Promise<{ saved: boolean }>
  removeAIProviderKey: (
    provider: Exclude<AIProvider, 'local'>,
  ) => Promise<{ removed: boolean }>
  saveAIProviderModel: (request: {
    provider: Exclude<AIProvider, 'local'>
    model: string
  }) => Promise<{ saved: boolean }>
  saveAILocalProvider: (request: {
    model: string
    baseUrl: string
  }) => Promise<{ saved: boolean }>
  testAIProviderConnection: (provider: AIProvider) => Promise<{
    success: boolean
    code?: string
    message: string
  }>
  onAIStreamEvent: (
    callback: (event: AIStreamEvent) => void,
  ) => () => void
  startOrchestration: (request: {
    projectId: string
    userRequest: string
    provider: AIProvider
    model: string
  }) => Promise<{ runId: string }>
  cancelOrchestration: (runId: string) => Promise<{ cancelled: boolean }>
  subscribeOrchestration: (runId: string) => Promise<{
    run: OrchestrationRun
    events: OrchestrationEvent[]
  }>
  unsubscribeOrchestration: (
    runId: string,
  ) => Promise<{ unsubscribed: boolean }>
  getOrchestrationStatus: (runId: string) => Promise<OrchestrationRun>
  getOrchestrationHistory: (projectId: string) => Promise<{
    runs: OrchestrationRun[]
  }>
  onOrchestrationEvent: (
    callback: (event: OrchestrationEvent) => void,
  ) => () => void
  onTerminalEvent: (
    callback: (event: TerminalEvent) => void,
  ) => () => void
}

type BrowserDirectoryHandle = {
  name: string
  getDirectoryHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<BrowserDirectoryHandle>
  getFileHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<{
    createWritable: () => Promise<{
      write: (content: string) => Promise<void>
      close: () => Promise<void>
    }>
  }>
}

declare global {
  interface Window {
    workspaceApi?: WorkspaceApi
    showDirectoryPicker?: () => Promise<BrowserDirectoryHandle>
  }
}

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const STORAGE_KEY = 'universal-ai-workspace-projects'

const starterProjects: Project[] = [
  {
    id: 'starter-project',
    name: 'Customer Portal',
    description: 'A responsive portal for customers to track orders and support requests.',
    framework: 'React + TypeScript',
    projectType: 'Web application',
    status: 'In progress',
    updatedAt: 'Today',
    tasks: ['Define screens', 'Create data model', 'Build authentication'],
  },
]

function buildFileTree(entries: ProjectFileEntry[]): FileTreeNode[] {
  const root: FileTreeNode[] = []

  for (const entry of entries) {
    const segments = entry.path.split('/')
    let nodes = root
    let currentPath = ''

    segments.forEach((segment, index) => {
      currentPath = currentPath ? `${currentPath}/${segment}` : segment
      const isLeaf = index === segments.length - 1
      let node = nodes.find((candidate) => candidate.name === segment)

      if (!node) {
        node = {
          name: segment,
          path: currentPath,
          type: isLeaf ? entry.type : 'directory',
          children: [],
        }
        nodes.push(node)
      }

      nodes = node.children
    })
  }

  const sortNodes = (nodes: FileTreeNode[]): FileTreeNode[] =>
    nodes
      .sort((left, right) => {
        if (left.type !== right.type) {
          return left.type === 'directory' ? -1 : 1
        }
        return left.name.localeCompare(right.name)
      })
      .map((node) => ({
        ...node,
        children: sortNodes(node.children),
      }))

  return sortNodes(root)
}

function FileExplorer({
  nodes,
  selectedPath,
  onOpen,
  depth = 0,
}: {
  nodes: FileTreeNode[]
  selectedPath: string
  onOpen: (path: string) => void
  depth?: number
}) {
  return (
    <div>
      {nodes.map((node) => (
        <div key={node.path}>
          {node.type === 'directory' ? (
            <div
              className="file-tree-directory"
              style={{ paddingLeft: `${depth * 16}px` }}
            >
              <span aria-hidden="true">▾</span>
              {node.name}
            </div>
          ) : (
            <button
              className={`file-tree-file ${
                selectedPath === node.path ? 'selected' : ''
              }`}
              style={{ paddingLeft: `${depth * 16}px` }}
              onClick={() => onOpen(node.path)}
            >
              {node.name}
            </button>
          )}
          {node.children.length > 0 && (
            <FileExplorer
              nodes={node.children}
              selectedPath={selectedPath}
              onOpen={onOpen}
              depth={depth + 1}
            />
          )}
        </div>
      ))}
    </div>
  )
}

function restoreProjects(): { projects: Project[]; error: string } {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (!stored) return { projects: starterProjects, error: '' }

    const parsed = JSON.parse(stored) as Array<
      Project & { rootPath?: string }
    >
    return {
      projects: Array.isArray(parsed)
        ? parsed.map(({ rootPath, ...project }) => ({
            ...project,
            desktopManaged: Boolean(
              window.workspaceApi && (project.desktopManaged || rootPath),
            ),
          }))
        : starterProjects,
      error: '',
    }
  } catch (error) {
    console.error('Unable to restore workspace projects', error)
    return {
      projects: starterProjects,
      error: 'Saved projects could not be restored. The starter workspace is still available.',
    }
  }
}

function App() {
  const [activeView, setActiveView] = useState<WorkspaceView>('workspace')
  const [restored] = useState(restoreProjects)
  const [projects, setProjects] = useState<Project[]>(restored.projects)
  const [selectedProjectId, setSelectedProjectId] = useState(
    restored.projects[0]?.id ?? '',
  )
  const selectedProjectIdRef = useRef(selectedProjectId)
  const [storageError, setStorageError] = useState(restored.error)
  const [appError, setAppError] = useState('')
  const [installPrompt, setInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [creatingProject, setCreatingProject] = useState(false)
  const [importingProject, setImportingProject] = useState(false)
  const [projectFiles, setProjectFiles] = useState<ProjectFileEntry[]>([])
  const [selectedFilePath, setSelectedFilePath] = useState('')
  const [fileContent, setFileContent] = useState('')
  const [savedFileContent, setSavedFileContent] = useState('')
  const [loadingProjectFiles, setLoadingProjectFiles] = useState(false)
  const [loadingFile, setLoadingFile] = useState(false)
  const [savingFile, setSavingFile] = useState(false)
  const [editorError, setEditorError] = useState('')
  const [terminalCommand, setTerminalCommand] = useState('')
  const [terminalOutput, setTerminalOutput] = useState('')
  const [terminalRunId, setTerminalRunId] = useState('')
  const [terminalRunning, setTerminalRunning] = useState(false)
  const [terminalError, setTerminalError] = useState('')
  const [buildTestAvailability, setBuildTestAvailability] =
    useState<BuildTestAvailability | null>(null)
  const [loadingBuildTestOptions, setLoadingBuildTestOptions] =
    useState(false)
  const [buildTestError, setBuildTestError] = useState('')
  const [buildTestRun, setBuildTestRun] =
    useState<BuildTestRun | null>(null)
  const [projectName, setProjectName] = useState('')
  const [description, setDescription] = useState('')
  const [framework, setFramework] = useState('React + TypeScript')
  const [projectType, setProjectType] = useState('Web application')
  const [providerStatuses, setProviderStatuses] = useState<AIProviderStatus[]>([])
  const [loadingProviderSettings, setLoadingProviderSettings] = useState(false)
  const [providerSettingsError, setProviderSettingsError] = useState('')
  const [providerSettingsNotice, setProviderSettingsNotice] = useState('')
  const [providerModelDrafts, setProviderModelDrafts] = useState<
    Partial<Record<AIProvider, string>>
  >({})
  const [localEndpointDraft, setLocalEndpointDraft] = useState('')
  const [localModelDraft, setLocalModelDraft] = useState('')
  const [providerBusy, setProviderBusy] = useState('')
  const [connectionResults, setConnectionResults] = useState<
    Partial<Record<AIProvider, { success: boolean; message: string }>>
  >({})
  const [chatProvider, setChatProvider] = useState<AIProvider>('openai')
  const [chatRole, setChatRole] = useState<AgentRole>('coder')
  const [chatModel, setChatModel] = useState('')
  const [chatInput, setChatInput] = useState('')
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([])
  const [loadingChatHistory, setLoadingChatHistory] = useState(false)
  const [chatRunning, setChatRunning] = useState(false)
  const [chatError, setChatError] = useState('')
  const folderInputRef = useRef<HTMLInputElement>(null)
  const providerKeyInputRefs = useRef<
    Partial<Record<Exclude<AIProvider, 'local'>, HTMLInputElement | null>>
  >({})
  const terminalRunIdRef = useRef('')
  const activeAIRequestIdRef = useRef('')
  const activeAIProjectIdRef = useRef('')
  const startingAIRequestRef = useRef(false)
  const pendingAIEventsRef = useRef<AIStreamEvent[]>([])
  const terminalAIRequestIdsRef = useRef(new Set<string>())
  const buildTestRunRef = useRef<BuildTestRun | null>(null)
  const buildTestPendingRef = useRef(false)
  const pendingBuildTestEventsRef = useRef(
    new Map<string, TerminalEvent[]>(),
  )

  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ?? projects[0]
  const selectedChatProviderStatus = providerStatuses.find(
    (provider) => provider.provider === chatProvider,
  )
  const effectiveChatModel =
    chatModel ||
    selectedChatProviderStatus?.model ||
    selectedChatProviderStatus?.models[0] ||
    ''

  const fileTree = buildFileTree(projectFiles)
  const fileIsDirty = fileContent !== savedFileContent
  const buildTestActive =
    buildTestRun?.status === 'waiting-for-approval' ||
    buildTestRun?.status === 'running'

  const storeBuildTestRun = (run: BuildTestRun | null) => {
    buildTestRunRef.current = run
    setBuildTestRun(run)
  }

  const refreshProviderSettings = async (): Promise<void> => {
    if (!window.workspaceApi) {
      setProviderStatuses([])
      return
    }
    setLoadingProviderSettings(true)
    setProviderSettingsError('')
    try {
      const result = await window.workspaceApi.getAIProviderSettings()
      setProviderStatuses(result.providers)
      setProviderModelDrafts(
        Object.fromEntries(
          result.providers
            .filter((provider) => provider.model)
            .map((provider) => [provider.provider, provider.model]),
        ),
      )
      const local = result.providers.find(
        (provider) => provider.provider === 'local',
      )
      setLocalEndpointDraft(local?.endpoint ?? '')
      setLocalModelDraft(local?.model ?? '')
    } catch (error) {
      console.error('Unable to load AI provider settings', error)
      setProviderSettingsError(
        error instanceof Error
          ? error.message
          : 'AI provider settings could not be loaded.',
      )
    } finally {
      setLoadingProviderSettings(false)
    }
  }

  const applyAIEvent = (event: AIStreamEvent): void => {
    const requestId = activeAIRequestIdRef.current
    if (
      !requestId ||
      event.requestId !== requestId ||
      activeAIProjectIdRef.current !== selectedProjectIdRef.current ||
      terminalAIRequestIdsRef.current.has(requestId)
    ) {
      return
    }
    setChatMessages((current) =>
      applyAIChatEvent(current, event, requestId, false).messages,
    )
    if (
      event.type === 'complete' ||
      event.type === 'cancelled' ||
      event.type === 'error'
    ) {
      terminalAIRequestIdsRef.current.add(requestId)
      if (terminalAIRequestIdsRef.current.size > 32) {
        const oldest = terminalAIRequestIdsRef.current.values().next().value
        if (oldest) terminalAIRequestIdsRef.current.delete(oldest)
      }
      setChatRunning(false)
      activeAIRequestIdRef.current = ''
    }
  }

  const saveProviderCredential = async (
    provider: Exclude<AIProvider, 'local'>,
  ): Promise<void> => {
    const apiKey = providerKeyInputRefs.current[provider]?.value ?? ''
    if (!apiKey) {
      setProviderSettingsError('Enter an API key before saving.')
      return
    }
    setProviderBusy(provider)
    setProviderSettingsError('')
    setProviderSettingsNotice('')
    try {
      await window.workspaceApi?.saveAIProviderKey({ provider, apiKey })
      if (providerKeyInputRefs.current[provider]) {
        providerKeyInputRefs.current[provider]!.value = ''
      }
      setProviderSettingsNotice(`${provider} credentials were saved securely.`)
      await refreshProviderSettings()
    } catch (error) {
      console.error('Unable to save provider credentials')
      setProviderSettingsError(
        error instanceof Error
          ? error.message
          : 'The provider credential could not be saved.',
      )
    } finally {
      setProviderBusy('')
    }
  }

  const removeProviderCredential = async (
    provider: Exclude<AIProvider, 'local'>,
  ): Promise<void> => {
    setProviderBusy(provider)
    setProviderSettingsError('')
    setProviderSettingsNotice('')
    try {
      await window.workspaceApi?.removeAIProviderKey(provider)
      setProviderSettingsNotice(`${provider} credentials were removed.`)
      await refreshProviderSettings()
    } catch (error) {
      setProviderSettingsError(
        error instanceof Error
          ? error.message
          : 'The provider credential could not be removed.',
      )
    } finally {
      setProviderBusy('')
    }
  }

  const saveProviderModel = async (
    provider: Exclude<AIProvider, 'local'>,
  ): Promise<void> => {
    const model = providerModelDrafts[provider]
    if (!model) return
    setProviderBusy(provider)
    setProviderSettingsError('')
    setProviderSettingsNotice('')
    try {
      await window.workspaceApi?.saveAIProviderModel({ provider, model })
      setProviderSettingsNotice(`${provider} model selection was saved.`)
      await refreshProviderSettings()
    } catch (error) {
      setProviderSettingsError(
        error instanceof Error
          ? error.message
          : 'The provider model could not be saved.',
      )
    } finally {
      setProviderBusy('')
    }
  }

  const saveLocalProvider = async (): Promise<void> => {
    setProviderBusy('local')
    setProviderSettingsError('')
    setProviderSettingsNotice('')
    try {
      await window.workspaceApi?.saveAILocalProvider({
        model: localModelDraft,
        baseUrl: localEndpointDraft,
      })
      setProviderSettingsNotice('Local model configuration was saved.')
      await refreshProviderSettings()
    } catch (error) {
      setProviderSettingsError(
        error instanceof Error
          ? error.message
          : 'The local provider configuration could not be saved.',
      )
    } finally {
      setProviderBusy('')
    }
  }

  const testProviderConnection = async (
    provider: AIProvider,
  ): Promise<void> => {
    setProviderBusy(`test-${provider}`)
    setConnectionResults((current) => ({
      ...current,
      [provider]: undefined,
    }))
    try {
      const result =
        await window.workspaceApi?.testAIProviderConnection(provider)
      if (result) {
        setConnectionResults((current) => ({
          ...current,
          [provider]: {
            success: result.success,
            message: result.message,
          },
        }))
      }
    } catch {
      setConnectionResults((current) => ({
        ...current,
        [provider]: {
          success: false,
          message: 'The connection test could not be completed.',
        },
      }))
    } finally {
      setProviderBusy('')
    }
  }

  const sendChatMessage = async (): Promise<void> => {
    const message = chatInput.trim()
    const projectId = selectedProject?.id
    if (
      !message ||
      !projectId ||
      !effectiveChatModel ||
      chatRunning ||
      loadingChatHistory ||
      startingAIRequestRef.current ||
      !window.workspaceApi
    ) {
      return
    }
    const status = providerStatuses.find(
      (provider) => provider.provider === chatProvider,
    )
    if (
      !status?.configured ||
      (status.credentialRequired && !status.credentialSaved)
    ) {
      setChatError('Configure this provider in AI providers before chatting.')
      return
    }

    setChatError('')
    setChatInput('')
    setChatRunning(true)
    activeAIProjectIdRef.current = projectId
    activeAIRequestIdRef.current = ''
    startingAIRequestRef.current = true
    pendingAIEventsRef.current = []
    const createdAt = new Date().toISOString()
    setChatMessages((current) => [
      ...current,
      {
        id: `user-${crypto.randomUUID()}`,
        role: 'user',
        content: message,
        createdAt,
        provider: chatProvider,
        model: effectiveChatModel,
      },
    ])

    try {
      const result = await window.workspaceApi.startAIRequest({
        projectId,
        provider: chatProvider,
        model: effectiveChatModel,
        role: chatRole,
        message,
      })
      if (selectedProjectIdRef.current !== projectId) {
        await window.workspaceApi.cancelAIRequest(result.requestId)
        return
      }
      activeAIRequestIdRef.current = result.requestId
      setChatMessages((current) => [
        ...current,
        {
          id: result.requestId,
          role: 'assistant',
          content: '',
          createdAt: new Date().toISOString(),
          provider: chatProvider,
          model: chatModel,
          status: 'streaming',
        },
      ])
      startingAIRequestRef.current = false
      const queued = pendingAIEventsRef.current
      pendingAIEventsRef.current = []
      for (const event of queued) applyAIEvent(event)
    } catch (error) {
      startingAIRequestRef.current = false
      pendingAIEventsRef.current = []
      setChatRunning(false)
      setChatError(
        error instanceof Error
          ? error.message
          : 'The AI request could not be started.',
      )
    }
  }

  const cancelAIRequest = async (): Promise<void> => {
    const requestId = activeAIRequestIdRef.current
    if (!requestId || !window.workspaceApi) return
    try {
      await window.workspaceApi.cancelAIRequest(requestId)
    } catch {
      setChatError('The AI request could not be cancelled.')
    }
  }

  const applyBuildTestEvent = (event: TerminalEvent): boolean => {
    const current = buildTestRunRef.current
    if (!current || current.runId !== event.runId) return false

    if (event.type === 'output') {
      storeBuildTestRun({
        ...current,
        output: current.output + (event.text ?? ''),
      })
      return true
    }
    if (event.type === 'output-limit') {
      storeBuildTestRun({
        ...current,
        output: `${current.output}\n[Output limit reached]\n`,
      })
      return true
    }
    if (event.type === 'exit') {
      storeBuildTestRun({
        ...current,
        status: event.code === 0 ? 'passed' : 'failed',
        exitCode: event.code,
        message:
          event.code === 0
            ? `${current.operation === 'build' ? 'Build' : 'Test'} operation passed.`
            : `Process exited with code ${event.code ?? 'unknown'}.`,
      })
      return true
    }
    if (event.type === 'timeout') {
      storeBuildTestRun({
        ...current,
        status: 'timed-out',
        message: event.message ?? 'The operation timed out.',
      })
      return true
    }
    if (event.type === 'cancelled') {
      storeBuildTestRun({
        ...current,
        status: 'cancelled',
        message: event.message ?? 'The operation was cancelled.',
      })
      return true
    }

    storeBuildTestRun({
      ...current,
      status: 'failed',
      message: event.message ?? 'The operation failed to start.',
    })
    return true
  }

  const refreshBuildTestOptions = async (
    projectId: string,
  ): Promise<void> => {
    if (!window.workspaceApi) {
      setBuildTestAvailability(null)
      return
    }
    setLoadingBuildTestOptions(true)
    setBuildTestError('')
    try {
      const result = await window.workspaceApi.getBuildTestOperations({
        projectId,
      })
      if (selectedProjectIdRef.current === projectId) {
        setBuildTestAvailability(result)
      }
    } catch (error) {
      console.error('Unable to discover build and test operations', error)
      if (selectedProjectIdRef.current === projectId) {
        setBuildTestAvailability(null)
        setBuildTestError(
          error instanceof Error
            ? error.message
            : 'Build and test operations could not be discovered.',
        )
      }
    } finally {
      if (selectedProjectIdRef.current === projectId) {
        setLoadingBuildTestOptions(false)
      }
    }
  }

  const startBuildTest = async (
    operation: BuildTestOperation,
  ): Promise<void> => {
    if (
      !selectedProject?.desktopManaged ||
      !window.workspaceApi ||
      terminalRunIdRef.current ||
      buildTestPendingRef.current ||
      buildTestRunRef.current?.status === 'running' ||
      buildTestRunRef.current?.status === 'waiting-for-approval'
    ) {
      return
    }
    if (!buildTestAvailability?.operations[operation].available) {
      setBuildTestError(
        buildTestAvailability?.operations[operation].reason ??
          'This operation is unavailable for the selected project.',
      )
      return
    }

    const initialRun: BuildTestRun = {
      projectId: selectedProject.id,
      operation,
      status: 'waiting-for-approval',
      output: '',
    }
    buildTestPendingRef.current = true
    pendingBuildTestEventsRef.current.clear()
    setBuildTestError('')
    storeBuildTestRun(initialRun)

    try {
      const result = await window.workspaceApi.runBuildTest({
        projectId: selectedProject.id,
        operation,
      })
      if (selectedProjectIdRef.current !== initialRun.projectId) {
        buildTestPendingRef.current = false
        pendingBuildTestEventsRef.current.clear()
        return
      }
      buildTestPendingRef.current = false

      if (result.cancelled) {
        pendingBuildTestEventsRef.current.clear()
        storeBuildTestRun({
          ...initialRun,
          status: 'cancelled',
          message:
            result.reason === 'project-changed'
              ? 'The project changed; nothing was run.'
              : 'Approval was declined; nothing was run.',
        })
        return
      }

      storeBuildTestRun({
        ...initialRun,
        runId: result.runId,
        status: 'running',
      })
      const pendingEvents =
        pendingBuildTestEventsRef.current.get(result.runId) ?? []
      pendingBuildTestEventsRef.current.clear()
      for (const event of pendingEvents) applyBuildTestEvent(event)
    } catch (error) {
      buildTestPendingRef.current = false
      pendingBuildTestEventsRef.current.clear()
      if (selectedProjectIdRef.current !== initialRun.projectId) return
      console.error('Unable to run project build or test', error)
      const message =
        error instanceof Error
          ? error.message
          : 'The project operation could not be started.'
      storeBuildTestRun({
        ...initialRun,
        status: 'failed',
        message,
      })
      setBuildTestError(message)
      await refreshBuildTestOptions(selectedProject.id)
    }
  }

  const cancelBuildTest = async (): Promise<void> => {
    const run = buildTestRunRef.current
    if (!run?.runId || !window.workspaceApi) return
    try {
      await window.workspaceApi.cancelTerminalRun(run.runId)
    } catch (error) {
      console.error('Unable to cancel build or test operation', error)
      setBuildTestError(
        error instanceof Error
          ? error.message
          : 'The operation could not be cancelled.',
      )
    }
  }

  useEffect(() => {
    folderInputRef.current?.setAttribute('webkitdirectory', '')
  }, [])

  useEffect(() => {
    if (
      activeView !== 'providers' &&
      activeView !== 'chat' &&
      activeView !== 'agents'
    ) {
      for (const input of Object.values(providerKeyInputRefs.current)) {
        if (input) input.value = ''
      }
      return
    }
    if (!window.workspaceApi) return
    let cancelled = false
    const keyInputRefs = providerKeyInputRefs.current
    queueMicrotask(() => {
      if (cancelled) return
      setLoadingProviderSettings(true)
      setProviderSettingsError('')
    })
    window.workspaceApi
      .getAIProviderSettings()
      .then((result) => {
        if (cancelled) return
        setProviderStatuses(result.providers)
        setProviderModelDrafts(
          Object.fromEntries(
            result.providers
              .filter((provider) => provider.model)
              .map((provider) => [provider.provider, provider.model]),
          ),
        )
        const local = result.providers.find(
          (provider) => provider.provider === 'local',
        )
        setLocalEndpointDraft(local?.endpoint ?? '')
        setLocalModelDraft(local?.model ?? '')
      })
      .catch((error: unknown) => {
        if (cancelled) return
        console.error('Unable to load AI provider settings', error)
        setProviderSettingsError(
          error instanceof Error
            ? error.message
            : 'AI provider settings could not be loaded.',
        )
      })
      .finally(() => {
        if (!cancelled) setLoadingProviderSettings(false)
      })
    return () => {
      cancelled = true
      for (const input of Object.values(keyInputRefs)) {
        if (input) input.value = ''
      }
    }
  }, [activeView])

  useEffect(() => {
    const projectId = selectedProject?.id ?? ''
    let cancelled = false
    activeAIProjectIdRef.current = projectId
    activeAIRequestIdRef.current = ''
    startingAIRequestRef.current = false
    pendingAIEventsRef.current = []
    terminalAIRequestIdsRef.current.clear()
    queueMicrotask(() => {
      if (cancelled) return
      setChatRunning(false)
      setChatError('')
      setChatMessages([])
    })
    if (!projectId || !window.workspaceApi) {
      queueMicrotask(() => {
        if (!cancelled) setLoadingChatHistory(false)
      })
      return () => {
        cancelled = true
      }
    }

    queueMicrotask(() => {
      if (!cancelled) setLoadingChatHistory(true)
    })
    window.workspaceApi
      .getAIConversationHistory(projectId)
      .then((result) => {
        if (cancelled || selectedProjectIdRef.current !== projectId) return
        setChatMessages(
          result.messages.map((message, index) => ({
            id: `history-${projectId}-${index}-${message.createdAt}`,
            role: message.role,
            content: message.content,
            createdAt: message.createdAt,
            provider: message.provider,
            model: message.model,
            status: 'complete',
          })),
        )
      })
      .catch((error: unknown) => {
        if (cancelled || selectedProjectIdRef.current !== projectId) return
        console.error('Unable to load AI conversation history', error)
        setChatError('Conversation history could not be loaded.')
      })
      .finally(() => {
        if (!cancelled && selectedProjectIdRef.current === projectId) {
          setLoadingChatHistory(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [selectedProject?.id])

  useEffect(() => {
    if (!window.workspaceApi) return
    return window.workspaceApi.onAIStreamEvent((event) => {
      if (startingAIRequestRef.current) {
        pendingAIEventsRef.current.push(event)
        return
      }
      applyAIEvent(event)
    })
  }, [])

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(projects))
    } catch (error) {
      console.error('Unable to save workspace projects', error)
      queueMicrotask(() =>
        setStorageError('Project changes could not be saved in this browser.'),
      )
    }
  }, [projects])

  useEffect(() => {
    let cancelled = false

    if (
      !selectedProject?.desktopManaged ||
      !window.workspaceApi
    ) {
      queueMicrotask(() => {
        setProjectFiles([])
        setSelectedFilePath('')
        setFileContent('')
        setSavedFileContent('')
        setEditorError('')
      })
      return
    }

    queueMicrotask(() => {
      setLoadingProjectFiles(true)
      setEditorError('')
    })
    window.workspaceApi
      .listProjectFiles(selectedProject.id)
      .then((result) => {
        if (cancelled) return
        setProjectFiles(result.entries)
        setSelectedFilePath('')
        setFileContent('')
        setSavedFileContent('')
        if (result.truncated) {
          setEditorError(
            'The project file list was truncated. Some files are not shown.',
          )
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return
        console.error('Unable to list project files', error)
        setProjectFiles([])
        setEditorError(
          error instanceof Error
            ? error.message
            : 'Project files could not be loaded.',
        )
      })
      .finally(() => {
        if (!cancelled) setLoadingProjectFiles(false)
      })

    return () => {
      cancelled = true
    }
  }, [selectedProject?.id, selectedProject?.desktopManaged])

  useEffect(() => {
    let cancelled = false

    if (!selectedProject?.desktopManaged || !window.workspaceApi) {
      queueMicrotask(() => {
        if (cancelled) return
        setBuildTestAvailability(null)
        setBuildTestError('')
        setLoadingBuildTestOptions(false)
      })
      return () => {
        cancelled = true
      }
    }

    queueMicrotask(() => {
      if (cancelled) return
      setBuildTestAvailability(null)
      setBuildTestError('')
      setLoadingBuildTestOptions(true)
    })
    window.workspaceApi
      .getBuildTestOperations({ projectId: selectedProject.id })
      .then((result) => {
        if (!cancelled) setBuildTestAvailability(result)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        console.error('Unable to discover build and test operations', error)
        setBuildTestAvailability(null)
        setBuildTestError(
          error instanceof Error
            ? error.message
            : 'Build and test operations could not be discovered.',
        )
      })
      .finally(() => {
        if (!cancelled) setLoadingBuildTestOptions(false)
      })

    return () => {
      cancelled = true
    }
  }, [selectedProject?.id, selectedProject?.desktopManaged])

  useEffect(() => {
    if (!window.workspaceApi) return

    const unsubscribe = window.workspaceApi.onTerminalEvent((event) => {
      if (applyBuildTestEvent(event)) return

      if (
        buildTestPendingRef.current &&
        terminalRunIdRef.current !== event.runId
      ) {
        const pending =
          pendingBuildTestEventsRef.current.get(event.runId) ?? []
        pending.push(event)
        pendingBuildTestEventsRef.current.set(event.runId, pending)
        return
      }

      if (
        !terminalRunIdRef.current ||
        event.runId !== terminalRunIdRef.current
      ) {
        return
      }

      if (event.type === 'output') {
        setTerminalOutput((current) => current + (event.text ?? ''))
        return
      }

      if (event.type === 'output-limit') {
        setTerminalOutput(
          (current) =>
            `${current}\n[Output limit reached]\n`,
        )
        return
      }

      if (event.type === 'exit') {
        setTerminalRunning(false)
        terminalRunIdRef.current = ''
        setTerminalRunId('')
        setTerminalOutput(
          (current) =>
            `${current}\n[Process exited with code ${event.code ?? 0}]\n`,
        )
        return
      }

      setTerminalRunning(false)
      terminalRunIdRef.current = ''
      setTerminalRunId('')
      setTerminalError(
        event.message ??
          (event.type === 'cancelled'
            ? 'Command cancelled.'
            : 'The terminal command failed.'),
      )
    })

    return unsubscribe
  }, [])

  useEffect(() => {
    const projectId = selectedProjectId
    selectedProjectIdRef.current = selectedProjectId
    buildTestRunRef.current = null
    buildTestPendingRef.current = false
    pendingBuildTestEventsRef.current.clear()
    terminalRunIdRef.current = ''
    return () => {
      if (window.workspaceApi) {
        void window.workspaceApi.cancelProjectTerminalRuns(projectId)
        if (projectId) {
          void window.workspaceApi.cancelProjectAIRequests(projectId)
        }
      }
      queueMicrotask(() => {
        setTerminalOutput('')
        setTerminalRunId('')
        setTerminalRunning(false)
        setTerminalError('')
        setBuildTestRun(null)
        setBuildTestAvailability(null)
        setBuildTestError('')
      })
    }
  }, [selectedProjectId])

  useEffect(() => {
    const handleInstallPrompt = (event: Event) => {
      event.preventDefault()
      setInstallPrompt(event as BeforeInstallPromptEvent)
    }

    window.addEventListener('beforeinstallprompt', handleInstallPrompt)
    return () =>
      window.removeEventListener('beforeinstallprompt', handleInstallPrompt)
  }, [])

  const writeBrowserProject = async (
    name: string,
    files: ProjectFile[],
  ): Promise<void> => {
    if (!window.showDirectoryPicker) {
      throw new Error(
        'Folder creation is not supported by this browser. Use the Windows desktop app or a Chromium browser.',
      )
    }

    const parent = await window.showDirectoryPicker()
    const folderName = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'new-project'
    const projectFolder = await parent.getDirectoryHandle(folderName, {
      create: true,
    })

    for (const file of files) {
      const segments = file.path.split('/')
      let directory = projectFolder
      for (const segment of segments.slice(0, -1)) {
        directory = await directory.getDirectoryHandle(segment, {
          create: true,
        })
      }
      const fileHandle = await directory.getFileHandle(
        segments[segments.length - 1],
        { create: true },
      )
      const writable = await fileHandle.createWritable()
      await writable.write(file.content)
      await writable.close()
    }

  }

  const createProject = async () => {
    const name = projectName.trim()
    const idea = description.trim()

    if (!name || !idea) {
      setAppError('Add a project name and a short description.')
      return
    }

    setCreatingProject(true)
    setAppError('')

    try {
      const files = buildProjectFiles(framework, name, idea)
      let desktopManaged = false
      let projectId: string = crypto.randomUUID()

      if (window.workspaceApi) {
        const result = await window.workspaceApi.createProject({
          name,
          description: idea,
          files,
          projectType,
          framework,
        })
        if (result.canceled) {
          setCreatingProject(false)
          return
        }
        projectId = result.projectId ?? projectId
        desktopManaged = true
      } else {
        await writeBrowserProject(name, files)
      }

      const project: Project = {
        id: projectId,
        name,
        description: idea,
        framework,
        projectType,
        status: 'Ready',
        updatedAt: 'Just now',
        tasks: [
          'Install dependencies',
          'Run the initial build',
          'Implement the first feature',
          'Add tests and validation',
        ],
        desktopManaged,
      }

      setProjects((current) => [project, ...current])
      setSelectedProjectId(project.id)
      setShowCreate(false)
      setProjectName('')
      setDescription('')
    } catch (error) {
      console.error('Unable to create project', error)
      setAppError(
        error instanceof Error
          ? error.message
          : 'The project could not be created.',
      )
    } finally {
      setCreatingProject(false)
    }
  }

  const openProjectFile = async (relativePath: string) => {
    if (
      fileIsDirty &&
      !window.confirm('Discard unsaved changes and open another file?')
    ) {
      return
    }
    if (!selectedProject?.desktopManaged || !window.workspaceApi) return

    setLoadingFile(true)
    setEditorError('')

    try {
      const result = await window.workspaceApi.readProjectFile({
        projectId: selectedProject.id,
        relativePath,
      })
      setSelectedFilePath(result.path)
      setFileContent(result.content)
      setSavedFileContent(result.content)
    } catch (error) {
      console.error('Unable to read project file', error)
      setEditorError(
        error instanceof Error
          ? error.message
          : 'The project file could not be opened.',
      )
    } finally {
      setLoadingFile(false)
    }
  }

  const saveProjectFile = async () => {
    if (
      !selectedProject?.desktopManaged ||
      !selectedFilePath ||
      !window.workspaceApi
    ) {
      return
    }

    setSavingFile(true)
    setEditorError('')

    try {
      await window.workspaceApi.writeProjectFile({
        projectId: selectedProject.id,
        relativePath: selectedFilePath,
        content: fileContent,
      })
      setSavedFileContent(fileContent)
      if (selectedFilePath === 'package.json') {
        await refreshBuildTestOptions(selectedProject.id)
      }
    } catch (error) {
      console.error('Unable to save project file', error)
      setEditorError(
        error instanceof Error
          ? error.message
          : 'The project file could not be saved.',
      )
    } finally {
      setSavingFile(false)
    }
  }

  const startTerminalRun = async () => {
    if (
      buildTestPendingRef.current ||
      buildTestRunRef.current?.status === 'running' ||
      buildTestRunRef.current?.status === 'waiting-for-approval'
    ) {
      return
    }
    const command = terminalCommand.trim()
    if (!command) {
      setTerminalError('Enter a command to run.')
      return
    }
    if (!selectedProject?.desktopManaged || !window.workspaceApi) return

    setTerminalOutput('')
    setTerminalError('')
    setTerminalRunning(true)

    let runId = ''
    try {
      runId = crypto.randomUUID()
      terminalRunIdRef.current = runId
      setTerminalRunId(runId)
      const result = await window.workspaceApi.startTerminalRun({
        runId,
        projectId: selectedProject.id,
        command,
        cwd: '.',
      })
      if (result.runId !== runId) {
        throw new Error('The terminal run ID did not match.')
      }
    } catch (error) {
      console.error('Unable to start terminal command', error)
      setTerminalRunning(false)
      if (terminalRunIdRef.current === runId) {
        terminalRunIdRef.current = ''
        setTerminalRunId('')
      }
      setTerminalError(
        error instanceof Error
          ? error.message
          : 'The terminal command could not start.',
      )
    }
  }

  const cancelTerminalRun = async () => {
    if (!terminalRunIdRef.current || !window.workspaceApi) return

    try {
      await window.workspaceApi.cancelTerminalRun(
        terminalRunIdRef.current,
      )
    } catch (error) {
      console.error('Unable to cancel terminal command', error)
      setTerminalError(
        error instanceof Error
          ? error.message
          : 'The terminal command could not be cancelled.',
      )
    }
  }

  const importBrowserFolder = (files: FileList | null) => {
    if (!files?.length) return

    const firstPath = files[0].webkitRelativePath
    const folderName = firstPath.split('/')[0] || 'Imported project'
    const project: Project = {
      id: crypto.randomUUID(),
      name: folderName,
      description: `Imported folder containing ${files.length} files.`,
      framework: 'To be detected',
      projectType: 'Existing project',
      status: 'Planning',
      updatedAt: 'Just now',
      tasks: [
        'Inspect repository structure',
        'Detect framework and dependencies',
        'Recover technical decisions',
        'Create a continuation plan',
      ],
    }

    setProjects((current) => [project, ...current])
    setSelectedProjectId(project.id)
    setAppError('')
  }

  const importExistingProject = async () => {
    if (!window.workspaceApi) {
      folderInputRef.current?.click()
      return
    }

    setImportingProject(true)
    setAppError('')

    try {
      const result = await window.workspaceApi.importProject()
      if (result.canceled || !result.project) return

      const imported = result.project
      const warningText =
        imported.warnings.length > 0
          ? ` Warning: ${imported.warnings.join(' ')}`
          : ''
      const project: Project = {
        id: imported.id,
        name: imported.name,
        description: `${imported.description}${warningText}`,
        framework: imported.framework,
        projectType: 'Existing project',
        status: 'Planning',
        updatedAt: 'Just now',
        tasks: [
          'Inspect repository structure',
          'Detect framework and dependencies',
          'Recover technical decisions',
          'Create a continuation plan',
        ],
        desktopManaged: true,
        languages: imported.languages,
        fileCount: imported.fileCount,
      }

      setProjects((current) => [project, ...current])
      setSelectedProjectId(project.id)
    } catch (error) {
      console.error('Unable to import project', error)
      setAppError(
        error instanceof Error
          ? error.message
          : 'The project folder could not be imported.',
      )
    } finally {
      setImportingProject(false)
    }
  }

  const installApp = async () => {
    if (!installPrompt) return

    try {
      await installPrompt.prompt()
      const choice = await installPrompt.userChoice
      if (choice.outcome === 'accepted') setInstallPrompt(null)
    } catch (error) {
      console.error('Unable to open the app install prompt', error)
      setAppError('The install prompt could not be opened.')
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">U</span>
          <span>Universal AI</span>
        </div>

        <button className="create-button" onClick={() => setShowCreate(true)}>
          <span aria-hidden="true">＋</span>
          Create project
        </button>

        <nav aria-label="Workspace navigation">
          <button
            className={`nav-item ${activeView === 'workspace' ? 'active' : ''}`}
            onClick={() => setActiveView('workspace')}
          >
            <span aria-hidden="true">⌂</span>
            Workspace
          </button>
          <button
            className={`nav-item ${activeView === 'chat' ? 'active' : ''}`}
            onClick={() => setActiveView('chat')}
          >
            <span aria-hidden="true">✳</span>
            AI chat
          </button>
          <button
            className={`nav-item ${activeView === 'agents' ? 'active' : ''}`}
            onClick={() => setActiveView('agents')}
          >
            <span aria-hidden="true">◎</span>
            Agent workflow
          </button>
          <button
            className={`nav-item ${activeView === 'providers' ? 'active' : ''}`}
            onClick={() => setActiveView('providers')}
          >
            <span aria-hidden="true">⚙</span>
            AI providers
          </button>
        </nav>

        <div className="sidebar-footer">
          <span className="status-dot" />
          Local workspace ready
        </div>
      </aside>

      <main>
        <header className="topbar">
          <div>
            <p className="eyebrow">Universal AI Workspace</p>
            <h1>
              {activeView === 'workspace'
                ? 'Good evening, builder.'
                : activeView === 'chat'
                  ? 'Project chat'
                  : activeView === 'agents'
                    ? 'Agent workflow'
                  : 'AI providers'}
            </h1>
          </div>
          <div className="topbar-actions">
            {installPrompt && (
              <button className="secondary-button" onClick={installApp}>
                Install app
              </button>
            )}
            <div className="avatar" aria-label="User profile">
              YA
            </div>
          </div>
        </header>

        {(storageError || appError || editorError) && (
          <div className="error-banner" role="alert">
            {appError || storageError || editorError}
          </div>
        )}

        {activeView === 'workspace' ? (
          <>
        <section className="hero-panel">
          <div>
            <span className="hero-kicker">Start from an idea</span>
            <h2>What do you want to build?</h2>
            <p>
              Describe the product, then generate a plan, repository, and first
              working version with shared project memory.
            </p>
          </div>
          <button className="primary-button" onClick={() => setShowCreate(true)}>
            Build something new
          </button>
        </section>

        <section className="section">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Your projects</p>
              <h2>Continue where you left off</h2>
            </div>
            <button
              className="text-button"
              onClick={importExistingProject}
              disabled={importingProject}
            >
              {importingProject ? 'Importing…' : 'Import existing folder'}
            </button>
            <input
              ref={folderInputRef}
              className="hidden-input"
              type="file"
              multiple
              onChange={(event) => importBrowserFolder(event.target.files)}
            />
          </div>

          <div className="project-grid">
            {projects.map((project) => (
              <button
                key={project.id}
                className={`project-card ${
                  project.id === selectedProject?.id ? 'selected' : ''
                }`}
                onClick={() => setSelectedProjectId(project.id)}
              >
                <span className={`project-icon ${project.projectType === 'Existing project' ? 'existing' : ''}`}>
                  {project.projectType === 'Existing project' ? '⌘' : '◇'}
                </span>
                <span className="project-card-copy">
                  <strong>{project.name}</strong>
                  <small>
                    {project.framework} · {project.updatedAt}
                  </small>
                </span>
                <span className="project-status">{project.status}</span>
              </button>
            ))}
          </div>
        </section>

        {selectedProject && (
          <section className="workspace-panel">
            <div className="workspace-summary">
              <p className="eyebrow">Current project</p>
              <h2>{selectedProject.name}</h2>
              <p>{selectedProject.description}</p>
              <div className="meta-row">
                <span>{selectedProject.projectType}</span>
                <span>{selectedProject.framework}</span>
              </div>
            </div>

            <div className="task-panel">
              <div className="task-heading">
                <h3>Build plan</h3>
                <span>{selectedProject.tasks.length} tasks</span>
              </div>
              <ol>
                {selectedProject.tasks.map((task, index) => (
                  <li key={task}>
                    <span>{index + 1}</span>
                    {task}
                  </li>
                ))}
              </ol>
              <button
                className="primary-button wide"
                onClick={() => setShowCreate(true)}
              >
                Continue with an agent
              </button>
            </div>
          </section>
        )}

        {selectedProject?.desktopManaged && window.workspaceApi && (
          <section className="editor-panel">
            <div className="editor-heading">
              <div>
                <p className="eyebrow">Project files</p>
                <h2>Explorer and editor</h2>
              </div>
              {fileIsDirty && <span className="unsaved-label">Unsaved</span>}
            </div>
            <div className="editor-layout">
              <aside className="file-explorer" aria-label="Project file explorer">
                {loadingProjectFiles ? (
                  <p className="editor-message">Loading project files…</p>
                ) : fileTree.length > 0 ? (
                  <FileExplorer
                    nodes={fileTree}
                    selectedPath={selectedFilePath}
                    onOpen={openProjectFile}
                  />
                ) : (
                  <p className="editor-message">No project files found.</p>
                )}

              </aside>
              <div className="code-editor">
                <div className="code-editor-toolbar">
                  <strong>{selectedFilePath || 'Select a file'}</strong>
                  <button
                    className="secondary-button"
                    onClick={saveProjectFile}
                    disabled={!selectedFilePath || !fileIsDirty || savingFile}
                  >
                    {savingFile ? 'Saving…' : 'Save'}
                  </button>
                </div>
                <textarea
                  aria-label="Project file editor"
                  value={fileContent}
                  onChange={(event) => setFileContent(event.target.value)}
                  disabled={!selectedFilePath || loadingFile}
                  spellCheck={false}
                />
              </div>
            </div>
            {selectedProject?.desktopManaged && window.workspaceApi && (
              <section className="terminal-panel">
                <div className="terminal-heading">
                  <div>
                    <p className="eyebrow">Local terminal</p>
                    <h2>Run project commands</h2>
                  </div>
                  {terminalRunId && (
                    <span className="terminal-run-id">
                      Run {terminalRunId.slice(0, 8)}
                    </span>
                  )}
                </div>
                <section
                  className="build-test-controls"
                  aria-label="Build and test operations"
                >
                  <div className="build-test-toolbar">
                    <div>
                      <h3>Build and test</h3>
                      <p>
                        Project scripts require desktop approval and run with
                        your OS permissions; this is not a sandbox.
                      </p>
                    </div>
                    <button
                      className="secondary-button"
                      onClick={() =>
                        void refreshBuildTestOptions(selectedProject.id)
                      }
                      disabled={loadingBuildTestOptions || buildTestActive}
                    >
                      {loadingBuildTestOptions ? 'Checking…' : 'Refresh'}
                    </button>
                  </div>
                  <div className="build-test-actions">
                    {(['build', 'test'] as const).map((operation) => {
                      const availability =
                        buildTestAvailability?.operations[operation]
                      const active =
                        buildTestRun?.operation === operation &&
                        buildTestActive
                      return (
                        <button
                          key={operation}
                          className="secondary-button"
                          onClick={() => void startBuildTest(operation)}
                          disabled={
                            loadingBuildTestOptions ||
                            !availability?.available ||
                            terminalRunning ||
                            buildTestActive
                          }
                        >
                          {active
                            ? buildTestRun?.status ===
                              'waiting-for-approval'
                              ? 'Waiting for approval…'
                              : `${operation === 'build' ? 'Building' : 'Testing'}…`
                            : operation === 'build'
                              ? 'Build'
                              : 'Test'}
                        </button>
                      )
                    })}
                  </div>
                  {!loadingBuildTestOptions &&
                    !buildTestAvailability?.supported &&
                    (buildTestAvailability?.reason || !buildTestError) && (
                      <p className="build-test-unavailable">
                        {buildTestAvailability?.reason ??
                          'Build and test discovery is unavailable.'}
                      </p>
                    )}
                  {!loadingBuildTestOptions &&
                    buildTestAvailability?.supported && (
                      <div className="build-test-availability">
                        {(['build', 'test'] as const).map((operation) => {
                          const availability =
                            buildTestAvailability.operations[operation]
                          return availability.available ? null : (
                            <span key={operation}>
                              {operation === 'build' ? 'Build' : 'Test'}{' '}
                              unavailable: {availability.reason}
                            </span>
                          )
                        })}
                      </div>
                    )}
                  {buildTestError && (
                    <p className="terminal-error" role="alert">
                      {buildTestError}
                    </p>
                  )}
                  {buildTestRun && (
                    <div className="build-test-result">
                      <div className="build-test-result-heading">
                        <strong>
                          {buildTestRun.operation === 'build'
                            ? 'Build'
                            : 'Test'}{' '}
                          · {buildTestRun.status.replaceAll('-', ' ')}
                        </strong>
                        {buildTestRun.runId && (
                          <span className="terminal-run-id">
                            Run {buildTestRun.runId.slice(0, 8)}
                          </span>
                        )}
                        {buildTestRun.status === 'running' && (
                          <button
                            className="secondary-button"
                            onClick={() => void cancelBuildTest()}
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                      {buildTestRun.message && (
                        <p
                          className={
                            buildTestRun.status === 'passed'
                              ? 'build-test-success'
                              : 'build-test-message'
                          }
                          role="status"
                        >
                          {buildTestRun.message}
                        </p>
                      )}
                      <pre className="terminal-output" aria-live="polite">
                        {buildTestRun.output ||
                          'Build and test output will appear here.'}
                      </pre>
                    </div>
                  )}
                </section>
                <div className="terminal-command-row">
                  <input
                    value={terminalCommand}
                    onChange={(event) =>
                      setTerminalCommand(event.target.value)
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !terminalRunning) {
                        void startTerminalRun()
                      }
                    }}
                    placeholder="npm run build"
                    disabled={terminalRunning || buildTestActive}
                  />
                  {terminalRunning ? (
                    <button
                      className="secondary-button"
                      onClick={cancelTerminalRun}
                    >
                      Cancel
                    </button>
                  ) : (
                    <button
                      className="primary-button"
                      onClick={startTerminalRun}
                      disabled={buildTestActive}
                    >
                      Run
                    </button>
                  )}
                </div>
                {terminalError && (
                  <p className="terminal-error" role="alert">
                    {terminalError}
                  </p>
                )}
                <pre className="terminal-output" aria-live="polite">
                  {terminalOutput || 'Terminal output will appear here.'}
                </pre>
              </section>
            )}
          </section>
        )}
          </>
        ) : activeView === 'agents' ? (
          <AgentOrchestrationPanel
            projectId={selectedProject?.desktopManaged ? selectedProject.id : undefined}
            projectName={selectedProject?.name}
            providers={providerStatuses}
            api={window.workspaceApi}
          />
        ) : activeView === 'providers' ? (
          <section className="provider-settings-page">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Model connections</p>
                <h2>Choose the models that power your workspace</h2>
              </div>
              {loadingProviderSettings && (
                <span className="provider-muted">Refreshing settings…</span>
              )}
            </div>
            <p className="provider-page-intro">
              Credentials stay in the encrypted desktop secret store. They are
              never shown again after saving.
            </p>
            {!window.workspaceApi && (
              <div className="error-banner" role="status">
                Provider settings are available in the Windows desktop app.
              </div>
            )}
            {providerSettingsError && (
              <p className="provider-error" role="alert">
                {providerSettingsError}
              </p>
            )}
            {providerSettingsNotice && (
              <p className="provider-success" role="status">
                {providerSettingsNotice}
              </p>
            )}
            <div className="provider-grid">
              {AI_PROVIDERS.map((provider) => {
                const status = providerStatuses.find(
                  (item) => item.provider === provider.id,
                )
                const model =
                  providerModelDrafts[provider.id] ??
                  status?.model ??
                  status?.models[0] ??
                  ''
                const busy =
                  providerBusy === provider.id ||
                  providerBusy === `test-${provider.id}`
                const connection = connectionResults[provider.id]
                return (
                  <article className="provider-card" key={provider.id}>
                    <div className="provider-card-heading">
                      <div>
                        <p className="eyebrow">Provider</p>
                        <h3>{provider.label}</h3>
                      </div>
                      <span
                        className={`provider-status ${
                          status?.configured ? 'configured' : ''
                        }`}
                      >
                        {status?.configurationError
                          ? 'Needs attention'
                          : status?.configured
                            ? 'Configured'
                            : 'Not configured'}
                      </span>
                    </div>
                    {status?.configurationError && (
                      <p className="provider-error">
                        {status.configurationError}
                      </p>
                    )}
                    {provider.id === 'local' ? (
                      <>
                        <label className="provider-field">
                          Model identifier
                          <input
                            value={localModelDraft}
                            onChange={(event) =>
                              setLocalModelDraft(event.target.value)
                            }
                            maxLength={128}
                            placeholder="e.g. qwen2.5-coder:7b"
                            autoComplete="off"
                          />
                        </label>
                        <label className="provider-field">
                          Local API base URL
                          <input
                            value={localEndpointDraft}
                            onChange={(event) =>
                              setLocalEndpointDraft(event.target.value)
                            }
                            maxLength={256}
                            placeholder="http://127.0.0.1:11434/v1"
                            autoComplete="url"
                            spellCheck={false}
                          />
                          <small>
                            HTTP loopback only. Use a literal 127.x.x.x or
                            [::1] address and the /v1 path.
                          </small>
                        </label>
                        <p className="provider-credential-status">
                          No cloud API key required
                        </p>
                        <button
                          className="primary-button"
                          onClick={() => void saveLocalProvider()}
                          disabled={
                            !window.workspaceApi ||
                            !localEndpointDraft ||
                            !localModelDraft ||
                            busy
                          }
                        >
                          {providerBusy === 'local'
                            ? 'Saving…'
                            : 'Save local model'}
                        </button>
                      </>
                    ) : (
                      <>
                        <p className="provider-credential-status">
                          API key:{' '}
                          {status?.credentialStatus === 'saved'
                            ? 'Saved'
                            : status?.credentialStatus === 'unavailable'
                              ? 'Status unavailable'
                              : 'Not saved'}
                        </p>
                        <label className="provider-field">
                          Supported model
                          <select
                            value={model}
                            onChange={(event) =>
                              setProviderModelDrafts((current) => ({
                                ...current,
                                [provider.id]: event.target.value,
                              }))
                            }
                          >
                            {status?.models.map((supportedModel) => (
                              <option
                                key={supportedModel}
                                value={supportedModel}
                              >
                                {supportedModel}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          className="secondary-button"
                          onClick={() =>
                            void saveProviderModel(
                              provider.id as Exclude<AIProvider, 'local'>,
                            )
                          }
                          disabled={!window.workspaceApi || !model || busy}
                        >
                          Save model
                        </button>
                        <label className="provider-field">
                          API key
                          <input
                            ref={(element) => {
                              providerKeyInputRefs.current[
                                provider.id as Exclude<AIProvider, 'local'>
                              ] = element
                            }}
                            type="password"
                            autoComplete="new-password"
                            spellCheck={false}
                            placeholder="Enter a new key; saved keys are never displayed"
                            maxLength={4096}
                          />
                        </label>
                        <div className="provider-actions">
                          <button
                            className="primary-button"
                            onClick={() =>
                              void saveProviderCredential(
                                provider.id as Exclude<AIProvider, 'local'>,
                              )
                            }
                            disabled={!window.workspaceApi || busy}
                          >
                            {providerBusy === provider.id
                              ? 'Saving…'
                              : 'Save key'}
                          </button>
                          <button
                            className="secondary-button"
                            onClick={() =>
                              void removeProviderCredential(
                                provider.id as Exclude<AIProvider, 'local'>,
                              )
                            }
                            disabled={
                              !window.workspaceApi ||
                              !status?.credentialSaved ||
                              busy
                            }
                          >
                            Remove key
                          </button>
                        </div>
                      </>
                    )}
                    <div className="provider-test-row">
                      <button
                        className="secondary-button"
                        onClick={() =>
                          void testProviderConnection(provider.id)
                        }
                        disabled={
                          !window.workspaceApi ||
                          !status?.configured ||
                          (status.credentialRequired &&
                            !status.credentialSaved) ||
                          busy
                        }
                      >
                        {providerBusy === `test-${provider.id}`
                          ? 'Testing…'
                          : 'Test connection'}
                      </button>
                      {connection && (
                        <span
                          className={
                            connection.success
                              ? 'provider-success'
                              : 'provider-error'
                          }
                          role="status"
                        >
                          {connection.message}
                        </span>
                      )}
                      {!connection && (
                        <span className="provider-muted">
                          Not tested this session
                        </span>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          </section>
        ) : (
          <section className="chat-page">
            <div className="chat-project-heading">
              <div>
                <p className="eyebrow">Shared project context</p>
                <h2>{selectedProject?.name ?? 'Select a project'}</h2>
                <p>
                  Chat uses the same project context for every role. AI
                  responses are untrusted and never run code or tools.
                </p>
              </div>
              <button
                className="secondary-button"
                onClick={() => setActiveView('providers')}
              >
                Provider settings
              </button>
            </div>

            {!window.workspaceApi && (
              <div className="error-banner" role="status">
                Integrated AI chat is available in the Windows desktop app.
              </div>
            )}
            <div className="chat-toolbar">
              <label>
                Provider
                <select
                  value={chatProvider}
                  disabled={chatRunning}
                  onChange={(event) => {
                    const provider = event.target.value as AIProvider
                    setChatProvider(provider)
                    const status = providerStatuses.find(
                      (item) => item.provider === provider,
                    )
                    setChatModel(
                      status?.model ?? status?.models[0] ?? '',
                    )
                    setChatError('')
                  }}
                >
                  {AI_PROVIDERS.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Model
                {chatProvider === 'local' ? (
                  <input
                    value={effectiveChatModel}
                    readOnly
                    disabled={chatRunning}
                    placeholder="Configure a local model first"
                  />
                ) : (
                  <select
                    value={effectiveChatModel}
                    disabled={chatRunning}
                    onChange={(event) => setChatModel(event.target.value)}
                  >
                    {(
                      providerStatuses.find(
                        (item) => item.provider === chatProvider,
                      )?.models ?? []
                    ).map((model) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                  </select>
                )}
              </label>
              <label>
                Agent role
                <select
                  value={chatRole}
                  disabled={chatRunning}
                  onChange={(event) =>
                    setChatRole(event.target.value as AgentRole)
                  }
                >
                  {AGENT_ROLES.map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="chat-transcript" aria-live="polite">
              {loadingChatHistory ? (
                <p className="chat-empty">Loading conversation…</p>
              ) : chatMessages.length === 0 ? (
                <div className="chat-empty">
                  <span aria-hidden="true">✳</span>
                  <strong>Start with your project</strong>
                  <p>
                    Ask a question or choose a role to plan, code, test,
                    debug, review, document, or work on DevOps.
                  </p>
                </div>
              ) : (
                chatMessages.map((message) => (
                  <article
                    className={`chat-message ${message.role}`}
                    key={message.id}
                  >
                    <div className="chat-message-heading">
                      <strong>
                        {message.role === 'user' ? 'You' : 'AI assistant'}
                      </strong>
                      {message.provider && message.model && (
                        <span>
                          {message.provider} · {message.model}
                        </span>
                      )}
                    </div>
                    <p role={message.status === 'error' ? 'alert' : undefined}>
                      {message.content ||
                        (message.status === 'streaming'
                          ? 'Thinking…'
                          : '')}
                    </p>
                    {message.status === 'streaming' && (
                      <span className="chat-streaming" role="status">
                        Streaming response…
                      </span>
                    )}
                    {message.status === 'cancelled' && (
                      <span className="chat-streaming">Response cancelled.</span>
                    )}
                  </article>
                ))
              )}
            </div>
            {chatError && (
              <p className="provider-error" role="alert">
                {chatError}
              </p>
            )}
            <form
              className="chat-composer"
              onSubmit={(event) => {
                event.preventDefault()
                void sendChatMessage()
              }}
            >
              <label htmlFor="chat-message">Message</label>
              <textarea
                id="chat-message"
                value={chatInput}
                onChange={(event) => setChatInput(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    (event.ctrlKey || event.metaKey) &&
                    !chatRunning
                  ) {
                    event.preventDefault()
                    void sendChatMessage()
                  }
                }}
                placeholder="Ask about the selected project…"
                rows={3}
                disabled={!window.workspaceApi || chatRunning}
              />
              <div className="chat-composer-footer">
                <span>
                  {AI_PROVIDERS.find(
                    (provider) => provider.id === chatProvider,
                  )?.label ?? 'Provider'}{' '}
                  · {effectiveChatModel || 'Select a model'}
                </span>
                {chatRunning ? (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => void cancelAIRequest()}
                  >
                    Cancel response
                  </button>
                ) : (
                  <button
                    className="primary-button"
                    disabled={
                      !window.workspaceApi ||
                      !selectedProject ||
                      !chatInput.trim() ||
                      !effectiveChatModel ||
                      loadingChatHistory
                    }
                  >
                    Send message
                  </button>
                )}
              </div>
            </form>
          </section>
        )}
      </main>

      {showCreate && (
        <div className="modal-backdrop" role="presentation">
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-title"
          >
            <button
              className="modal-close"
              aria-label="Close create project dialog"
              onClick={() => setShowCreate(false)}
            >
              ×
            </button>
            <p className="eyebrow">New project</p>
            <h2 id="create-title">Turn your idea into a project</h2>
            <p className="modal-description">
              The workspace will create a shared plan and track the work across
              agents and sessions.
            </p>

            <label>
              Project name
              <input
                value={projectName}
                onChange={(event) => setProjectName(event.target.value)}
                placeholder="e.g. Research Assistant"
              />
            </label>

            <label>
              Describe what you want to build
              <textarea
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="A mobile-friendly app that..."
                rows={4}
              />
            </label>

            <div className="form-row">
              <label>
                Project type
                <select
                  value={projectType}
                  onChange={(event) => setProjectType(event.target.value)}
                >
                  <option>Web application</option>
                  <option>Mobile application</option>
                  <option>Desktop application</option>
                  <option>Full-stack application</option>
                  <option>AI application</option>
                </select>
              </label>
              <label>
                Starting stack
                <select
                  value={framework}
                  onChange={(event) => setFramework(event.target.value)}
                >
                  <option>React + TypeScript</option>
                  <option>Next.js</option>
                  <option>Python + FastAPI</option>
                  <option>Node.js + Express</option>
                  <option>Flutter</option>
                </select>
              </label>
            </div>

            <button
              className="primary-button wide"
              onClick={createProject}
              disabled={creatingProject}
            >
              {creatingProject ? 'Creating project…' : 'Create project'}
            </button>
          </section>
        </div>
      )}
    </div>
  )
}

export default App
