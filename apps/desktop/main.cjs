const path = require('node:path')
const fs = require('node:fs/promises')
const { randomUUID } = require('node:crypto')
const { pathToFileURL } = require('node:url')
const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  safeStorage,
  shell,
} = require('electron')

const { createProjectAtParent } = require('./filesystem.cjs')
const {
  assertTrustedIpcSender,
  resolveDevelopmentRendererUrl,
} = require('./ipc-security.cjs')
const {
  isDuplicateProjectRoot,
  scanProject,
} = require('./project-importer.cjs')
const {
  listProjectFiles,
  readProjectFile,
  writeProjectFile,
} = require('./project-files.cjs')
const {
  createBuildTestIpcHandlers,
  createBuildTestService,
} = require('./build-test.cjs')
const {
  createAIManager,
  createAIIpcHandlers,
} = require('./ai-manager.cjs')
const { createAIOrchestrator } = require('./ai-orchestrator.cjs')
const { createAgentRegistry } = require('./ai-agents/registry.cjs')
const {
  containsCredentialLikeContent,
  createAIContextService,
  verifyProjectContextSnapshot,
} = require('./ai-context.cjs')
const {
  createAIOrchestrationIpcHandlers,
  createAIOrchestrationService,
} = require('./ai-orchestration-service.cjs')
const {
  createAISettingsIpcHandlers,
  createAISettingsService,
} = require('./ai-settings.cjs')
const { createAnthropicAdapter } = require('./ai-providers/anthropic.cjs')
const { createGeminiAdapter } = require('./ai-providers/gemini.cjs')
const {
  createLocalOpenAIAdapter,
  normalizeLocalEndpoint,
} = require('./ai-providers/local-openai.cjs')
const { createOpenAIAdapter } = require('./ai-providers/openai.cjs')
const { createAISecretStore } = require('./ai-secret-store.cjs')
const { TerminalRunManager } = require('./terminal-manager.cjs')
const {
  requiresProjectApproval,
} = require('./terminal-runner.cjs')

let workspaceStore
let mainWindow
let allowedRendererUrl
let terminalManager
let buildTestService
let buildTestIpcHandlers
let aiManager
let aiOrchestrator
let aiOrchestrationService
let aiOrchestrationIpcHandlers
let aiIpcHandlers
let aiSettingsIpcHandlers
let orchestrationShutdownStarted = false
let orchestrationShutdownComplete = false

function projectTypeKey(projectType) {
  const types = {
    'Web application': 'web',
    'Mobile application': 'mobile',
    'Desktop application': 'desktop',
    'Full-stack application': 'full-stack',
    'AI application': 'ai',
  }
  return types[projectType] ?? 'unknown'
}

function frameworkKey(framework) {
  const frameworks = {
    'React + TypeScript': 'react-typescript',
    'Python + FastAPI': 'python-fastapi',
    'Node.js + Express': 'node-express',
  }
  return frameworks[framework] ?? 'unknown'
}

async function createProject(event, project) {
  assertTrustedIpcSender(event, {
    mainWebContentsId: mainWindow?.webContents.id,
    allowedRendererUrl,
  })

  const selection = await dialog.showOpenDialog({
    properties: ['openDirectory', 'createDirectory'],
    title: 'Choose where to create the project',
  })
  if (selection.canceled || !selection.filePaths[0]) {
    return { canceled: true }
  }

  const rootPath = await createProjectAtParent(
    selection.filePaths[0],
    project,
  )
  const projectId = randomUUID()
  const now = new Date().toISOString()

  try {
    await workspaceStore.projects.create({
      id: projectId,
      name: project.name.trim(),
      description: project.description ?? '',
      projectType: projectTypeKey(project.projectType),
      framework: frameworkKey(project.framework),
      status: 'planning',
      rootPath,
      createdAt: now,
      updatedAt: now,
    })
  } catch (error) {
    try {
      await fs.rm(rootPath, { recursive: true, force: true })
    } catch (cleanupError) {
      throw new Error(
        'Project persistence failed and the created folder could not be removed.',
        { cause: cleanupError },
      )
    }
    throw error
  }

  return { canceled: false, projectId }
}

async function importProject(event) {
  assertTrustedIpcSender(event, {
    mainWebContentsId: mainWindow?.webContents.id,
    allowedRendererUrl,
  })

  const selection = await dialog.showOpenDialog({
    properties: ['openDirectory'],
    title: 'Choose an existing project folder',
  })
  if (selection.canceled || !selection.filePaths[0]) {
    return { canceled: true }
  }

  const scanned = await scanProject(selection.filePaths[0])
  const existingProjects = await workspaceStore.projects.list()
  if (isDuplicateProjectRoot(existingProjects, scanned.rootPath)) {
    throw new Error('This project folder has already been imported.')
  }

  const now = new Date().toISOString()
  const project = {
    id: randomUUID(),
    name: scanned.name,
    description: `Imported folder containing ${scanned.fileCount} files.${
      scanned.truncated ? ' The scan was truncated.' : ''
    }`,
    projectType: scanned.projectTypeKey,
    framework: scanned.frameworkKey,
    status: 'planning',
    rootPath: scanned.rootPath,
    importedAt: scanned.importedAt,
    gitStatus: scanned.gitStatus,
    languages: scanned.languages,
    manifestInfo: scanned.manifestInfo,
    directoryTree: scanned.directoryTree,
    createdAt: now,
    updatedAt: now,
  }

  await workspaceStore.projects.create(project)

  return {
    canceled: false,
    project: {
      id: project.id,
      name: scanned.name,
      description: project.description,
      framework: scanned.framework,
      projectType: scanned.projectType,
      frameworkKey: scanned.frameworkKey,
      projectTypeKey: scanned.projectTypeKey,
      languages: scanned.languages,
      fileCount: scanned.fileCount,
      truncated: scanned.truncated,
      warnings: scanned.warnings,
      gitStatus: scanned.gitStatus,
      manifestInfo: scanned.manifestInfo,
    },
  }
}

async function listFiles(event, projectId) {
  assertTrustedIpcSender(event, {
    mainWebContentsId: mainWindow?.webContents.id,
    allowedRendererUrl,
  })
  return listProjectFiles(workspaceStore, projectId)
}

async function readFile(event, request) {
  assertTrustedIpcSender(event, {
    mainWebContentsId: mainWindow?.webContents.id,
    allowedRendererUrl,
  })
  return readProjectFile(
    workspaceStore,
    request.projectId,
    request.relativePath,
  )
}

async function writeFile(event, request) {
  assertTrustedIpcSender(event, {
    mainWebContentsId: mainWindow?.webContents.id,
    allowedRendererUrl,
  })
  return writeProjectFile(
    workspaceStore,
    request.projectId,
    request.relativePath,
    request.content,
  )
}

async function startTerminal(event, request) {
  assertTrustedIpcSender(event, {
    mainWebContentsId: mainWindow?.webContents.id,
    allowedRendererUrl,
  })

  if (!request || typeof request !== 'object') {
    throw new Error('Terminal request details are missing.')
  }
  if (
    typeof request.projectId !== 'string' ||
    typeof request.command !== 'string' ||
    typeof request.runId !== 'string'
  ) {
    throw new Error('Terminal project ID and command are required.')
  }

  const project = await workspaceStore.projects.getById(request.projectId)
  if (!project || typeof project.rootPath !== 'string') {
    throw new Error('The project root was not found.')
  }

  let approved = false
  if (requiresProjectApproval(request.command)) {
    const response = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Cancel', 'Run approved command'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'Approve project command',
      message:
        'This command may execute project-defined code or external tools.',
      detail:
        'Only continue if you trust the project and have reviewed the command.',
    })
    if (response.response !== 1) {
      throw new Error('Command execution requires explicit approval.')
    }
    approved = true
  }

  const runId = terminalManager.start({
    runId: request.runId,
    projectId: request.projectId,
    command: request.command,
    projectRoot: project.rootPath,
    cwd: request.cwd ?? '.',
    timeoutMs: request.timeoutMs,
    approved,
  })

  return { runId }
}

async function cancelTerminal(event, runId) {
  assertTrustedIpcSender(event, {
    mainWebContentsId: mainWindow?.webContents.id,
    allowedRendererUrl,
  })
  if (typeof runId !== 'string' || runId.length === 0) {
    throw new Error('A terminal run ID is required.')
  }

  return { cancelled: terminalManager.cancel(runId) }
}

async function cancelProjectTerminal(event, projectId) {
  assertTrustedIpcSender(event, {
    mainWebContentsId: mainWindow?.webContents.id,
    allowedRendererUrl,
  })
  if (typeof projectId !== 'string' || projectId.length === 0) {
    throw new Error('A project ID is required.')
  }
  buildTestService?.cancelProject(projectId)
  return {
    cancelled: terminalManager.cancelProject(projectId),
  }
}

function webEntry() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'web', 'index.html')
  }

  return path.join(__dirname, '..', 'web', 'dist', 'index.html')
}

function createWindow() {
  const startUrl = resolveDevelopmentRendererUrl(
    process.env.ELECTRON_START_URL,
    app.isPackaged,
  )
  allowedRendererUrl = startUrl
    ? startUrl
    : pathToFileURL(webEntry()).href

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 360,
    minHeight: 640,
    backgroundColor: '#080b12',
    title: 'Universal AI Workspace',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      shell.openExternal(url).catch((error) => {
        console.error('Unable to open external URL', error)
      })
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.session.setPermissionRequestHandler(
    (_webContents, _permission, callback) => callback(false),
  )

  const rejectExternalNavigation = (event, url) => {
    if (url !== allowedRendererUrl) event.preventDefault()
  }
  mainWindow.webContents.on('will-navigate', rejectExternalNavigation)
  mainWindow.webContents.on('will-redirect', rejectExternalNavigation)

  if (startUrl) {
    mainWindow.loadURL(startUrl)
  } else {
    mainWindow.loadFile(webEntry())
  }
}

app.setAppUserModelId('com.universalai.workspace')

app.whenReady().then(async () => {
  try {
    const { openDesktopWorkspaceStore } = await import('@universal-ai/storage')
    workspaceStore = openDesktopWorkspaceStore(app.getPath('userData'))
    terminalManager = new TerminalRunManager({
      onEvent: (event) => {
        if (!mainWindow || mainWindow.isDestroyed()) return
        mainWindow.webContents.send('workspace:terminal-event', event)
      },
    })
    buildTestService = createBuildTestService({
      projects: workspaceStore.projects,
      terminalManager,
      showApproval: (options) =>
        dialog.showMessageBox(mainWindow, options),
    })
    buildTestIpcHandlers = createBuildTestIpcHandlers({
      authorize: (event) =>
        assertTrustedIpcSender(event, {
          mainWebContentsId: mainWindow?.webContents.id,
          allowedRendererUrl,
        }),
      service: buildTestService,
    })
    const aiSecretStore = createAISecretStore({
      safeStorage,
      userDataPath: app.getPath('userData'),
    })
    const aiContextService = createAIContextService({
      store: workspaceStore,
    })
    const providerAdapters = [
      createOpenAIAdapter({ secretStore: aiSecretStore }),
      createAnthropicAdapter({ secretStore: aiSecretStore }),
      createGeminiAdapter({ secretStore: aiSecretStore }),
      createLocalOpenAIAdapter({
        getConfigurations: () => workspaceStore.providers.list(),
      }),
    ]
    const orchestrationContracts = await import(
      '@universal-ai/project-core/runtime'
    )
    const agentRegistry = createAgentRegistry({
      contracts: orchestrationContracts,
      verifyProjectContextSnapshot,
    })
    aiManager = createAIManager({
      store: workspaceStore,
      conversationHistory: workspaceStore.conversationHistory,
      secretStore: aiSecretStore,
      contextService: aiContextService,
      verifyProjectContextSnapshot,
      contracts: orchestrationContracts,
      agentRegistry,
      adapters: providerAdapters,
      onEvent: (event, owner) => {
        if (
          !owner ||
          owner.isDestroyed() ||
          owner !== mainWindow?.webContents ||
          owner.getURL() !== allowedRendererUrl
        ) {
          return
        }
        owner.send('workspace:ai-event', event)
      },
    })
    aiOrchestrator = createAIOrchestrator({
      contracts: orchestrationContracts,
      agentRegistry,
      executeAgent: (request, execution) =>
        aiManager.executeAgent({
          request,
          sourceSnapshot: execution.sourceSnapshot,
          provider: execution.provider,
          model: execution.model,
          signal: execution.signal,
          ...(execution.handoff ? { handoff: execution.handoff } : {}),
        }),
    })
    aiOrchestrationService = createAIOrchestrationService({
      store: workspaceStore,
      contextService: aiContextService,
      orchestrator: aiOrchestrator,
      agentRegistry,
      contracts: orchestrationContracts,
      containsCredentialLikeContent,
      canSend: (owner) =>
        !owner.isDestroyed() &&
        owner === mainWindow?.webContents &&
        owner.getURL() === allowedRendererUrl,
      validateProviderConfiguration: async (provider, model) => {
        const configurations = await workspaceStore.providers.list()
        const matching = configurations.filter(
          (config) => config.provider === provider && config.model === model,
        )
        if (matching.length !== 1) return false
        const adapter = providerAdapters.find(
          (candidate) => candidate.name === provider,
        )
        if (!adapter) return false
        const configuration = matching[0]
        try {
          if (provider === 'local') {
            if (typeof configuration.baseUrl !== 'string') return false
            adapter.validateConfiguration({
              provider,
              model,
              baseUrl: configuration.baseUrl,
            })
          } else {
            if (configuration.baseUrl !== undefined) return false
            adapter.validateConfiguration({ provider, model })
            if (!aiSecretStore.hasSecret(provider)) return false
          }
          return (
            typeof adapter.listModels !== 'function' ||
            adapter.listModels().includes(model)
          )
        } catch {
          return false
        }
      },
    })
    await aiOrchestrationService.recoverInterruptedRuns()
    aiOrchestrationIpcHandlers = createAIOrchestrationIpcHandlers({
      authorize: (event) =>
        assertTrustedIpcSender(event, {
          mainWebContentsId: mainWindow?.webContents.id,
          allowedRendererUrl,
        }),
      service: aiOrchestrationService,
    })
    aiIpcHandlers = createAIIpcHandlers({
      authorize: (event) =>
        assertTrustedIpcSender(event, {
          mainWebContentsId: mainWindow?.webContents.id,
          allowedRendererUrl,
        }),
      manager: aiManager,
    })
    aiSettingsIpcHandlers = createAISettingsIpcHandlers({
      authorize: (event) =>
        assertTrustedIpcSender(event, {
          mainWebContentsId: mainWindow?.webContents.id,
          allowedRendererUrl,
        }),
      service: createAISettingsService({
        store: workspaceStore,
        secretStore: aiSecretStore,
        adapters: providerAdapters,
        verifyLocalEndpoint: normalizeLocalEndpoint,
      }),
    })
  } catch (error) {
    console.error('Unable to initialize the workspace database', error)
    dialog.showErrorBox(
      'Universal AI Workspace',
      'The local workspace database could not be opened. The application will now close.',
    )
    app.quit()
    return
  }

  try {
    ipcMain.handle('workspace:create-project', createProject)
    ipcMain.handle('workspace:import-project', importProject)
    ipcMain.handle('workspace:list-project-files', listFiles)
    ipcMain.handle('workspace:read-project-file', readFile)
    ipcMain.handle('workspace:write-project-file', writeFile)
    ipcMain.handle('workspace:start-terminal-run', startTerminal)
    ipcMain.handle('workspace:cancel-terminal-run', cancelTerminal)
    ipcMain.handle(
      'workspace:get-build-test-operations',
      buildTestIpcHandlers.discover,
    )
    ipcMain.handle(
      'workspace:run-build-test',
      buildTestIpcHandlers.run,
    )
    ipcMain.handle(
      'workspace:cancel-project-terminal-runs',
      cancelProjectTerminal,
    )
    ipcMain.handle('workspace:start-ai-request', aiIpcHandlers.start)
    ipcMain.handle('workspace:cancel-ai-request', aiIpcHandlers.cancel)
    ipcMain.handle(
      'workspace:cancel-project-ai-requests',
      aiIpcHandlers.cancelProject,
    )
    ipcMain.handle('workspace:get-ai-conversation-history', aiIpcHandlers.history)
    ipcMain.handle(
      'workspace:start-orchestration',
      aiOrchestrationIpcHandlers.start,
    )
    ipcMain.handle(
      'workspace:cancel-orchestration',
      aiOrchestrationIpcHandlers.cancel,
    )
    ipcMain.handle(
      'workspace:subscribe-orchestration',
      aiOrchestrationIpcHandlers.subscribe,
    )
    ipcMain.handle(
      'workspace:unsubscribe-orchestration',
      aiOrchestrationIpcHandlers.unsubscribe,
    )
    ipcMain.handle(
      'workspace:get-orchestration-status',
      aiOrchestrationIpcHandlers.status,
    )
    ipcMain.handle(
      'workspace:get-orchestration-history',
      aiOrchestrationIpcHandlers.history,
    )
    ipcMain.handle(
      'workspace:get-ai-provider-settings',
      aiSettingsIpcHandlers.getStatus,
    )
    ipcMain.handle(
      'workspace:save-ai-provider-key',
      aiSettingsIpcHandlers.saveCredential,
    )
    ipcMain.handle(
      'workspace:remove-ai-provider-key',
      aiSettingsIpcHandlers.removeCredential,
    )
    ipcMain.handle(
      'workspace:save-ai-provider-model',
      aiSettingsIpcHandlers.saveModel,
    )
    ipcMain.handle(
      'workspace:save-ai-local-provider',
      aiSettingsIpcHandlers.saveLocalConfiguration,
    )
    ipcMain.handle(
      'workspace:test-ai-provider-connection',
      aiSettingsIpcHandlers.testConnection,
    )
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  } catch (error) {
    console.error('Unable to start the desktop application', error)
    dialog.showErrorBox(
      'Universal AI Workspace',
      'The desktop application could not be started. The application will now close.',
    )
    app.quit()
  }
})

app.on('before-quit', (event) => {
  if (aiOrchestrationService && !orchestrationShutdownComplete) {
    event.preventDefault()
    if (orchestrationShutdownStarted) return
    orchestrationShutdownStarted = true
    void aiOrchestrationService.shutdown().then(
      () => {
        orchestrationShutdownComplete = true
        app.quit()
      },
      (error) => {
        console.error('Unable to persist cancelled orchestration runs', error)
        orchestrationShutdownComplete = true
        app.quit()
      },
    )
    return
  }
  try {
    aiOrchestrator?.dispose()
    aiManager?.dispose()
    buildTestService?.cancelAll()
    terminalManager?.stopAll()
    workspaceStore?.close()
  } catch (error) {
    console.error('Unable to close the workspace database', error)
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
