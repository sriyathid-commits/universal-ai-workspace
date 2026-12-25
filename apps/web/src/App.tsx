import { useEffect, useRef, useState } from 'react'
import './App.css'
import { buildProjectFiles, type ProjectFile } from './projectScaffolder'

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
  rootPath?: string
  languages?: string[]
  fileCount?: number
}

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
  rootPath: string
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
    rootPath?: string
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

    const parsed = JSON.parse(stored) as Project[]
    return {
      projects: Array.isArray(parsed) ? parsed : starterProjects,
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
  const [restored] = useState(restoreProjects)
  const [projects, setProjects] = useState<Project[]>(restored.projects)
  const [selectedProjectId, setSelectedProjectId] = useState(
    restored.projects[0]?.id ?? '',
  )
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
  const [projectName, setProjectName] = useState('')
  const [description, setDescription] = useState('')
  const [framework, setFramework] = useState('React + TypeScript')
  const [projectType, setProjectType] = useState('Web application')
  const folderInputRef = useRef<HTMLInputElement>(null)
  const terminalRunIdRef = useRef('')

  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ?? projects[0]

  const fileTree = buildFileTree(projectFiles)
  const fileIsDirty = fileContent !== savedFileContent

  useEffect(() => {
    folderInputRef.current?.setAttribute('webkitdirectory', '')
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
      !selectedProject?.rootPath ||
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
  }, [selectedProject?.id, selectedProject?.rootPath])

  useEffect(() => {
    if (!window.workspaceApi) return

    const unsubscribe = window.workspaceApi.onTerminalEvent((event) => {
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
    return () => {
      if (window.workspaceApi) {
        void window.workspaceApi.cancelProjectTerminalRuns(projectId)
      }
      queueMicrotask(() => {
      setTerminalOutput('')
      setTerminalRunId('')
      setTerminalRunning(false)
      setTerminalError('')
      terminalRunIdRef.current = ''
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
  ): Promise<string> => {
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

    return projectFolder.name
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
      let rootPath = ''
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
        rootPath = result.rootPath ?? ''
      } else {
        rootPath = await writeBrowserProject(name, files)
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
        rootPath,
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
    if (!selectedProject?.rootPath || !window.workspaceApi) return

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
      !selectedProject?.rootPath ||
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
    const command = terminalCommand.trim()
    if (!command) {
      setTerminalError('Enter a command to run.')
      return
    }
    if (!selectedProject?.rootPath || !window.workspaceApi) return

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
        rootPath: imported.rootPath,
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
          <button className="nav-item active">
            <span aria-hidden="true">⌂</span>
            Workspace
          </button>
          <button className="nav-item">
            <span aria-hidden="true">◫</span>
            Projects
          </button>
          <button className="nav-item">
            <span aria-hidden="true">◇</span>
            Agent tasks
          </button>
          <button className="nav-item">
            <span aria-hidden="true">◎</span>
            Memory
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
            <h1>Good evening, builder.</h1>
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

        {selectedProject?.rootPath && window.workspaceApi && (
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
            {selectedProject?.rootPath && window.workspaceApi && (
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
                    disabled={terminalRunning}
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
