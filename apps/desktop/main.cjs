const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron')

const { createProjectAtParent } = require('./filesystem.cjs')
const { assertTrustedIpcSender } = require('./ipc-security.cjs')
const {
  isDuplicateProjectRoot,
  scanProject,
} = require('./project-importer.cjs')

let workspaceStore
let mainWindow
let allowedRendererUrl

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
  return { canceled: false, rootPath }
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
      rootPath: scanned.rootPath,
      gitStatus: scanned.gitStatus,
      manifestInfo: scanned.manifestInfo,
    },
  }
}

function webEntry() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'web', 'index.html')
  }

  return path.join(__dirname, '..', 'web', 'dist', 'index.html')
}

function createWindow() {
  const startUrl = process.env.ELECTRON_START_URL
  allowedRendererUrl = startUrl
    ? new URL(startUrl).href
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

app.on('before-quit', () => {
  try {
    workspaceStore?.close()
  } catch (error) {
    console.error('Unable to close the workspace database', error)
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
