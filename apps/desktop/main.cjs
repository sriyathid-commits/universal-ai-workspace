const path = require('node:path')
const fs = require('node:fs/promises')
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron')

function projectSlug(name) {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'new-project'
}

function validateProjectFiles(files) {
  if (!Array.isArray(files)) throw new Error('Project files are missing.')

  return files.map((file) => {
    if (
      typeof file.path !== 'string' ||
      typeof file.content !== 'string' ||
      path.isAbsolute(file.path) ||
      file.path.split(/[\\/]/).includes('..')
    ) {
      throw new Error('A project file path is invalid.')
    }
    return file
  })
}

async function writeProjectFiles(rootPath, files) {
  for (const file of validateProjectFiles(files)) {
    const filePath = path.join(rootPath, file.path)
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, file.content, 'utf8')
  }
}

async function createProject(_event, project) {
  if (!project || typeof project.name !== 'string') {
    throw new Error('Project details are missing.')
  }

  const selection = await dialog.showOpenDialog({
    properties: ['openDirectory', 'createDirectory'],
    title: 'Choose where to create the project',
  })
  if (selection.canceled || !selection.filePaths[0]) {
    return { canceled: true }
  }

  const rootPath = path.join(selection.filePaths[0], projectSlug(project.name))
  try {
    await fs.mkdir(rootPath)
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error('A project folder with that name already exists.')
    }
    throw error
  }

  await writeProjectFiles(rootPath, project.files)
  return { canceled: false, rootPath }
}

function webEntry() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'web', 'index.html')
  }

  return path.join(__dirname, '..', 'web', 'dist', 'index.html')
}

function createWindow() {
  const window = new BrowserWindow({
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

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  const startUrl = process.env.ELECTRON_START_URL
  if (startUrl) {
    window.loadURL(startUrl)
  } else {
    window.loadFile(webEntry())
  }
}

app.setAppUserModelId('com.universalai.workspace')

app.whenReady().then(() => {
  ipcMain.handle('workspace:create-project', createProject)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
