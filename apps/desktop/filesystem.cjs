const path = require('node:path')
const fs = require('node:fs/promises')

const MAX_PROJECT_NAME_LENGTH = 80
const MAX_PROJECT_FILES = 100
const MAX_FILE_BYTES = 1_000_000
const MAX_TOTAL_BYTES = 10_000_000
const MAX_FILE_PATH_LENGTH = 260

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
])

function projectSlug(name) {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'new-project'
  )
}

function isWindowsReservedName(segment) {
  const baseName = segment.split('.')[0].toUpperCase()
  return WINDOWS_RESERVED_NAMES.has(baseName)
}

function hasControlCharacter(segment) {
  return [...segment].some((character) => {
    const code = character.charCodeAt(0)
    return code <= 31 || code === 127
  })
}

function hasInvalidWindowsCharacter(segment) {
  return [...segment].some((character) =>
    '<>:"|?*'.includes(character),
  )
}

function validateProjectFilePath(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    throw new Error('A project file path is missing.')
  }
  if (
    path.isAbsolute(filePath) ||
    path.posix.isAbsolute(filePath) ||
    path.win32.isAbsolute(filePath)
  ) {
    throw new Error('Absolute project file paths are not allowed.')
  }
  if (filePath.length > MAX_FILE_PATH_LENGTH) {
    throw new Error('A project file path is too long.')
  }
  if (filePath.includes('\0')) {
    throw new Error('A project file path contains an invalid character.')
  }

  const normalized = filePath.replace(/\\/g, '/')
  const segments = normalized.split('/')

  if (
    segments.some(
      (segment) =>
        segment === '' ||
        segment === '.' ||
        segment === '..' ||
        segment.endsWith('.') ||
        segment.endsWith(' ') ||
        hasControlCharacter(segment) ||
        hasInvalidWindowsCharacter(segment),
    )
  ) {
    throw new Error('A project file path contains an invalid segment.')
  }

  if (segments.some(isWindowsReservedName)) {
    throw new Error('A project file path uses a reserved Windows name.')
  }

  return segments
}

function validateProjectRequest(project) {
  if (!project || typeof project !== 'object') {
    throw new Error('Project details are missing.')
  }
  if (typeof project.name !== 'string') {
    throw new Error('A project name is required.')
  }

  const name = project.name.trim()
  if (name.length === 0) {
    throw new Error('A project name is required.')
  }
  if (name.length > MAX_PROJECT_NAME_LENGTH) {
    throw new Error('A project name is too long.')
  }
  if (!Array.isArray(project.files)) {
    throw new Error('Project files are missing.')
  }
  if (project.files.length > MAX_PROJECT_FILES) {
    throw new Error('The project contains too many files.')
  }

  const seenPaths = new Set()
  let totalBytes = 0

  const files = project.files.map((file) => {
    if (!file || typeof file !== 'object') {
      throw new Error('A project file is invalid.')
    }

    const segments = validateProjectFilePath(file.path)
    const normalizedPath = segments.join('/').toLowerCase()
    if (seenPaths.has(normalizedPath)) {
      throw new Error('The project contains duplicate file paths.')
    }
    seenPaths.add(normalizedPath)

    if (typeof file.content !== 'string') {
      throw new Error('A project file content value is invalid.')
    }
    const fileBytes = Buffer.byteLength(file.content, 'utf8')
    if (fileBytes > MAX_FILE_BYTES) {
      throw new Error('A project file is too large.')
    }
    totalBytes += fileBytes
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error('The project contains too much file data.')
    }

    return {
      segments,
      content: file.content,
    }
  })

  return { name, files }
}

function resolveProjectRoot(parentPath, name) {
  if (typeof parentPath !== 'string' || parentPath.length === 0) {
    throw new Error('A project parent folder is required.')
  }

  const parent = path.resolve(parentPath)
  const root = path.resolve(parent, projectSlug(name))

  if (
    root === parent ||
    path.dirname(root) !== parent ||
    path.relative(parent, root).startsWith(`..${path.sep}`)
  ) {
    throw new Error('The project root is outside the selected folder.')
  }

  return { parent, root }
}

async function writeProjectFiles(rootPath, files) {
  for (const file of files) {
    const filePath = path.resolve(rootPath, ...file.segments)
    const relativePath = path.relative(rootPath, filePath)

    if (
      relativePath === '' ||
      relativePath.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativePath)
    ) {
      throw new Error('A project file path escapes the project folder.')
    }

    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, file.content, 'utf8')
  }
}

async function createProjectAtParent(parentPath, project) {
  const validated = validateProjectRequest(project)
  const { parent, root } = resolveProjectRoot(parentPath, validated.name)

  try {
    await fs.access(root)
    throw new Error('A project folder with that name already exists.')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  const temporaryRoot = await fs.mkdtemp(
    path.join(parent, `.${projectSlug(validated.name)}.tmp-`),
  )

  try {
    await writeProjectFiles(temporaryRoot, validated.files)
    await fs.rename(temporaryRoot, root)
  } catch (error) {
    try {
      await fs.rm(temporaryRoot, { recursive: true, force: true })
    } catch (cleanupError) {
      throw new Error(
        'Project creation failed and temporary files could not be removed.',
        { cause: cleanupError },
      )
    }
    throw error
  }

  return root
}

module.exports = {
  MAX_PROJECT_FILES,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  createProjectAtParent,
  projectSlug,
  resolveProjectRoot,
  validateProjectRequest,
  validateProjectFilePath,
}
