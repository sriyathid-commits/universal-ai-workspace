const path = require('node:path')
const fs = require('node:fs/promises')
const { randomUUID } = require('node:crypto')

const {
  isSensitivePath,
  isWithinRoot,
  scanProject,
} = require('./project-importer.cjs')

const MAX_EDITOR_FILE_BYTES = 2 * 1024 * 1024

function validateProjectId(projectId) {
  if (typeof projectId !== 'string' || projectId.trim().length === 0) {
    throw new Error('A project ID is required.')
  }
  return projectId
}

function validateRelativeFilePath(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new Error('A project file path is required.')
  }
  if (
    path.isAbsolute(relativePath) ||
    path.posix.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath)
  ) {
    throw new Error('Absolute project file paths are not allowed.')
  }
  if (relativePath.includes('\0')) {
    throw new Error('A project file path contains an invalid character.')
  }

  const normalized = relativePath.replace(/\\/g, '/')
  const segments = normalized.split('/')
  if (
    segments.some(
      (segment) =>
        segment === '' ||
        segment === '.' ||
        segment === '..',
    )
  ) {
    throw new Error('A project file path is invalid.')
  }

  return normalized
}

async function getProjectRoot(store, projectId) {
  const id = validateProjectId(projectId)
  const project = await store.projects.getById(id)

  if (!project) {
    throw new Error('The project was not found.')
  }
  if (typeof project.rootPath !== 'string' || project.rootPath.length === 0) {
    throw new Error('The project does not have a local root folder.')
  }

  const selectedRoot = path.resolve(project.rootPath)
  let selectedStat
  try {
    selectedStat = await fs.lstat(selectedRoot)
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('The project root folder no longer exists.')
    }
    throw error
  }

  if (selectedStat.isSymbolicLink()) {
    throw new Error('The project root is a symbolic link or junction.')
  }
  if (!selectedStat.isDirectory()) {
    throw new Error('The project root is not a folder.')
  }

  const canonicalRoot = await fs.realpath(selectedRoot)
  return canonicalRoot
}

async function resolveProjectFile(rootPath, relativePath) {
  const normalized = validateRelativeFilePath(relativePath)
  if (isSensitivePath(normalized)) {
    throw new Error('Sensitive project files cannot be opened.')
  }

  const fullPath = path.resolve(rootPath, ...normalized.split('/'))
  if (!isWithinRoot(rootPath, fullPath)) {
    throw new Error('A project file path escapes the project root.')
  }

  let stat
  try {
    stat = await fs.lstat(fullPath)
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('The project file was not found.')
    }
    throw error
  }

  if (stat.isSymbolicLink()) {
    throw new Error('Symbolic links and junctions cannot be opened.')
  }
  if (!stat.isFile()) {
    throw new Error('The selected project path is not a file.')
  }

  const canonicalPath = await fs.realpath(fullPath)
  if (!isWithinRoot(rootPath, canonicalPath)) {
    throw new Error('A project file path escapes the project root.')
  }

  return {
    fullPath,
    canonicalPath,
    stat,
  }
}

function toProjectFileEntries(directoryTree) {
  return directoryTree.map((entry) => {
    const directory = entry.endsWith('/')
    return {
      path: directory ? entry.slice(0, -1) : entry,
      type: directory ? 'directory' : 'file',
    }
  })
}

async function listProjectFiles(store, projectId) {
  const rootPath = await getProjectRoot(store, projectId)
  const scanned = await scanProject(rootPath)
  return {
    entries: toProjectFileEntries(scanned.directoryTree),
    truncated: scanned.truncated,
    warnings: scanned.warnings,
  }
}

async function readProjectFile(store, projectId, relativePath) {
  const rootPath = await getProjectRoot(store, projectId)
  const resolved = await resolveProjectFile(rootPath, relativePath)

  if (resolved.stat.size > MAX_EDITOR_FILE_BYTES) {
    throw new Error('The project file is too large to edit.')
  }

  const buffer = await fs.readFile(resolved.canonicalPath)
  if (buffer.includes(0)) {
    throw new Error('Binary project files cannot be edited.')
  }

  return {
    path: validateRelativeFilePath(relativePath),
    content: buffer.toString('utf8'),
    size: buffer.length,
  }
}

async function writeProjectFile(
  store,
  projectId,
  relativePath,
  content,
) {
  if (typeof content !== 'string') {
    throw new Error('Project file content must be text.')
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_EDITOR_FILE_BYTES) {
    throw new Error('The project file is too large to save.')
  }

  const rootPath = await getProjectRoot(store, projectId)
  const resolved = await resolveProjectFile(rootPath, relativePath)
  const directory = path.dirname(resolved.fullPath)
  const tempPath = path.join(
    directory,
    `.workspace-${process.pid}-${randomUUID()}.tmp`,
  )

  try {
    await fs.writeFile(tempPath, content, {
      encoding: 'utf8',
      flag: 'wx',
    })
    await fs.rename(tempPath, resolved.fullPath)
  } catch (error) {
    try {
      await fs.rm(tempPath, { force: true })
    } catch (cleanupError) {
      throw new Error(
        'Project file save failed and its temporary file could not be removed.',
        { cause: cleanupError },
      )
    }
    throw error
  }

  return {
    path: validateRelativeFilePath(relativePath),
    size: Buffer.byteLength(content, 'utf8'),
  }
}

module.exports = {
  MAX_EDITOR_FILE_BYTES,
  getProjectRoot,
  listProjectFiles,
  readProjectFile,
  resolveProjectFile,
  validateRelativeFilePath,
  writeProjectFile,
}
