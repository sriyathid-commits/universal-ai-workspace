const path = require('node:path')
const fs = require('node:fs/promises')

const MAX_IMPORT_FILES = 20_000
const MAX_IMPORT_DEPTH = 30
const MAX_SCAN_BYTES = 64 * 1024 * 1024
const MAX_MANIFEST_BYTES = 1024 * 1024

const DEFAULT_IGNORES = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  '.cache',
  '.gradle',
  'coverage',
  'release',
  'target',
])

const SENSITIVE_DIRECTORIES = new Set([
  '.aws',
  '.azure',
  '.gnupg',
  '.ssh',
])

const LANGUAGE_EXTENSIONS = {
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.js': 'JavaScript',
  '.jsx': 'JavaScript',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.py': 'Python',
  '.dart': 'Dart',
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.kts': 'Kotlin',
  '.cs': 'C#',
  '.go': 'Go',
  '.rs': 'Rust',
  '.php': 'PHP',
  '.rb': 'Ruby',
  '.swift': 'Swift',
  '.c': 'C',
  '.h': 'C',
  '.cpp': 'C++',
  '.cc': 'C++',
  '.hpp': 'C++',
}

function globToRegExp(pattern) {
  let expression = '^'

  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index]
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        expression += '.*'
        index += 1
      } else {
        expression += '[^/]*'
      }
    } else if (character === '?') {
      expression += '[^/]'
    } else {
      expression += character.replace(/[\\^$+?.()|[\]{}]/g, '\\$&')
    }
  }

  return new RegExp(`${expression}$`, 'i')
}

function parseGitignore(content) {
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const negated = line.startsWith('!')
      const withoutNegation = negated ? line.slice(1) : line
      const directoryOnly = withoutNegation.endsWith('/')
      const anchored = withoutNegation.startsWith('/')
      const pattern = withoutNegation
        .replace(/^\/+/, '')
        .replace(/\/+$/, '')

      return {
        negated,
        directoryOnly,
        anchored,
        pattern,
        regex: globToRegExp(pattern),
      }
    })
}

function ruleMatches(rule, relativePath, isDirectory) {
  const normalized = relativePath.replace(/\\/g, '/')
  const segments = normalized.split('/')
  const name = segments.at(-1)

  if (rule.directoryOnly && !isDirectory && !normalized.includes('/')) {
    return false
  }

  if (rule.anchored || rule.pattern.includes('/')) {
    return rule.regex.test(normalized)
  }

  return (
    rule.regex.test(name) ||
    segments.some((segment) => rule.regex.test(segment))
  )
}

function createIgnoreMatcher(gitignoreContent) {
  const rules = parseGitignore(gitignoreContent)

  return (relativePath, isDirectory) => {
    let ignored = false

    for (const rule of rules) {
      if (ruleMatches(rule, relativePath, isDirectory)) {
        ignored = !rule.negated
      }
    }

    return ignored
  }
}

function isDefaultIgnored(name) {
  return DEFAULT_IGNORES.has(name.toLowerCase())
}

function isSensitivePath(relativePath) {
  const normalized = relativePath.replace(/\\/g, '/').toLowerCase()
  const segments = normalized.split('/')
  const name = segments.at(-1)

  if (segments.some((segment) => SENSITIVE_DIRECTORIES.has(segment))) {
    return true
  }

  if (
    name === '.env' ||
    name.startsWith('.env.') ||
    name === '.envrc' ||
    name.endsWith('.env') ||
    name === '.npmrc' ||
    name === '.pypirc' ||
    name === '.netrc' ||
    name === 'id_rsa' ||
    name === 'id_dsa' ||
    name === 'id_ecdsa' ||
    name === 'id_ed25519' ||
    name === 'credentials.json' ||
    name === 'application_default_credentials.json' ||
    name === 'client_secrets.json' ||
    name === 'private_key.json' ||
    name === 'secret.json' ||
    name === 'token.json' ||
    name === 'accesstokens.json' ||
    name === 'secrets.json' ||
    name === 'service-account.json' ||
    name === 'credentials'
  ) {
    return true
  }

  return (
    /\.(pem|key|p12|pfx|keystore|jks|secret|secrets)$/i.test(name)
  )
}

function detectLanguage(relativePath) {
  const extension = path.extname(relativePath).toLowerCase()
  return LANGUAGE_EXTENSIONS[extension]
}

function parsePackageJson(content) {
  const parsed = JSON.parse(content)
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed)
  ) {
    throw new SyntaxError('package.json must contain an object.')
  }
  return parsed
}

function detectFramework(manifests, filePaths) {
  const packageJson = manifests.get('package.json')
  const packageData = packageJson
    ? parsePackageJson(packageJson)
    : undefined
  const dependencies = packageData
    ? {
        ...packageData.dependencies,
        ...packageData.devDependencies,
        ...packageData.peerDependencies,
      }
    : {}

  if (dependencies.next) {
    return {
      framework: 'Next.js',
      frameworkKey: 'unknown',
      projectType: 'Web application',
      projectTypeKey: 'web',
    }
  }

  if (dependencies.react) {
    const hasTypeScript =
      filePaths.includes('tsconfig.json') ||
      filePaths.some((filePath) => /\.(ts|tsx)$/i.test(filePath))
    const hasVite = Boolean(dependencies.vite)

    return {
      framework: hasTypeScript
        ? hasVite
          ? 'React + TypeScript + Vite'
          : 'React + TypeScript'
        : hasVite
          ? 'React + Vite'
          : 'React',
      frameworkKey: hasTypeScript ? 'react-typescript' : 'unknown',
      projectType: 'Web application',
      projectTypeKey: 'web',
    }
  }

  if (dependencies.vite) {
    return {
      framework: 'Vite',
      frameworkKey: 'unknown',
      projectType: 'Web application',
      projectTypeKey: 'web',
    }
  }

  if (dependencies.express) {
    return {
      framework: 'Node.js + Express',
      frameworkKey: 'node-express',
      projectType: 'Full-stack application',
      projectTypeKey: 'full-stack',
    }
  }

  if (packageJson) {
    return {
      framework: 'Node.js',
      frameworkKey: 'unknown',
      projectType: 'Full-stack application',
      projectTypeKey: 'full-stack',
    }
  }

  const pythonManifest =
    manifests.get('pyproject.toml') ?? manifests.get('requirements.txt')
  if (pythonManifest) {
    return {
      framework: /fastapi/i.test(pythonManifest)
        ? 'Python + FastAPI'
        : 'Python',
      frameworkKey: /fastapi/i.test(pythonManifest)
        ? 'python-fastapi'
        : 'unknown',
      projectType: /fastapi/i.test(pythonManifest)
        ? 'Full-stack application'
        : 'Unknown',
      projectTypeKey: /fastapi/i.test(pythonManifest)
        ? 'full-stack'
        : 'unknown',
    }
  }

  if (manifests.has('pubspec.yaml')) {
    return {
      framework: 'Flutter',
      frameworkKey: 'unknown',
      projectType: 'Mobile application',
      projectTypeKey: 'mobile',
    }
  }

  if (manifests.has('Cargo.toml')) {
    return {
      framework: 'Rust',
      frameworkKey: 'unknown',
      projectType: 'Unknown',
      projectTypeKey: 'unknown',
    }
  }

  if (manifests.has('go.mod')) {
    return {
      framework: 'Go',
      frameworkKey: 'unknown',
      projectType: 'Unknown',
      projectTypeKey: 'unknown',
    }
  }

  if (manifests.has('pom.xml')) {
    return {
      framework: 'Java',
      frameworkKey: 'unknown',
      projectType: 'Unknown',
      projectTypeKey: 'unknown',
    }
  }

  return {
    framework: 'Unknown',
    frameworkKey: 'unknown',
    projectType: 'Unknown',
    projectTypeKey: 'unknown',
  }
}

function buildManifestInfo(manifests) {
  const info = {
    names: [...manifests.keys()].sort(),
  }

  const packageJson = manifests.get('package.json')
  if (packageJson) {
    const packageData = parsePackageJson(packageJson)
    const dependencies = {
      ...packageData.dependencies,
      ...packageData.devDependencies,
      ...packageData.peerDependencies,
    }
    if (typeof packageData.name === 'string') {
      info.packageName = packageData.name
    }
    if (typeof packageData.version === 'string') {
      info.packageVersion = packageData.version
    }
    info.dependencyCount = Object.keys(dependencies).length
    if (
      typeof packageData.scripts === 'object' &&
      packageData.scripts !== null &&
      !Array.isArray(packageData.scripts)
    ) {
      info.scriptNames = Object.keys(packageData.scripts).sort()
    }
  }

  const pyproject = manifests.get('pyproject.toml')
  if (pyproject) {
    const requires = pyproject.match(/requires-python\s*=\s*"([^"]+)"/i)
    if (requires) info.pythonRequires = requires[1]
  }

  const cargo = manifests.get('Cargo.toml')
  if (cargo) {
    const name = cargo.match(/\[package\][\s\S]*?^name\s*=\s*"([^"]+)"/m)
    if (name) info.rustPackageName = name[1]
  }

  const goMod = manifests.get('go.mod')
  if (goMod) {
    const module = goMod.match(/^module\s+(\S+)/m)
    if (module) info.goModule = module[1]
  }

  return info
}

function addLanguage(languages, language) {
  if (!language) return
  languages.set(language, (languages.get(language) ?? 0) + 1)
}

function canonicalPath(filePath) {
  const resolved = path.resolve(filePath)
  return process.platform === 'win32'
    ? resolved.toLowerCase()
    : resolved
}

function isWithinRoot(rootPath, candidatePath) {
  const relative = path.relative(rootPath, candidatePath)
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== '..' &&
      !path.isAbsolute(relative))
  )
}

function projectRootsEqual(leftPath, rightPath) {
  return canonicalPath(leftPath) === canonicalPath(rightPath)
}

function isDuplicateProjectRoot(existingProjects, rootPath) {
  return existingProjects.some(
    (project) =>
      typeof project.rootPath === 'string' &&
      projectRootsEqual(project.rootPath, rootPath),
  )
}

async function readManifest(rootPath, relativePath, warnings) {
  const fullPath = path.join(rootPath, relativePath)

  try {
    const stat = await fs.lstat(fullPath)
    if (stat.isSymbolicLink()) {
      warnings.push(`Skipped symbolic link or junction: ${relativePath}`)
      return undefined
    }
    if (!stat.isFile()) return undefined
    if (stat.size > MAX_MANIFEST_BYTES) {
      warnings.push(`Skipped oversized manifest: ${relativePath}`)
      return undefined
    }

    const canonical = await fs.realpath(fullPath)
    if (!isWithinRoot(rootPath, canonical)) {
      warnings.push(`Skipped path outside project root: ${relativePath}`)
      return undefined
    }

    return await fs.readFile(canonical, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    warnings.push(`Unreadable file skipped: ${relativePath}`)
    return undefined
  }
}

async function detectGitStatus(rootPath, warnings) {
  const gitPath = path.join(rootPath, '.git')

  try {
    const stat = await fs.lstat(gitPath)
    if (stat.isSymbolicLink()) {
      warnings.push('Skipped symbolic link or junction for .git.')
      return 'not-repository'
    }
    if (stat.isDirectory()) return 'repository-directory'
    if (stat.isFile()) return 'repository-file'
    return 'not-repository'
  } catch (error) {
    if (error.code === 'ENOENT') return 'not-repository'
    warnings.push('Git repository status could not be determined.')
    return 'not-repository'
  }
}

async function scanProject(rootPath, options = {}) {
  const selectedRoot = path.resolve(rootPath)
  const selectedStat = await fs.lstat(selectedRoot)
  if (selectedStat.isSymbolicLink()) {
    throw new Error('The selected project folder is a symbolic link or junction.')
  }
  if (!selectedStat.isDirectory()) {
    throw new Error('The selected import path is not a folder.')
  }

  const root = await fs.realpath(selectedRoot)
  const maxFiles = options.maxFiles ?? MAX_IMPORT_FILES
  const maxDepth = options.maxDepth ?? MAX_IMPORT_DEPTH
  const maxBytes = options.maxBytes ?? MAX_SCAN_BYTES

  const warnings = []
  const gitignoreContent =
    (await readManifest(root, '.gitignore', warnings)) ?? ''
  const isIgnored = createIgnoreMatcher(gitignoreContent)
  const filePaths = []
  const directoryTree = []
  const manifests = new Map()
  const languages = new Map()
  let truncated = false
  let scanBytes = 0

  const manifestNames = new Set([
    'package.json',
    'pyproject.toml',
    'requirements.txt',
    'pubspec.yaml',
    'Cargo.toml',
    'go.mod',
    'pom.xml',
  ])

  const gitStatus = await detectGitStatus(root, warnings)

  async function walk(directory, relativeDirectory, depth) {
    if (depth > maxDepth) {
      truncated = true
      return
    }

    let entries
    try {
      entries = await fs.readdir(directory, { withFileTypes: true })
    } catch {
      warnings.push(
        `Unreadable directory skipped: ${relativeDirectory || '.'}`,
      )
      return
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))

    for (const entry of entries) {
      const relativePath = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name
      const isDirectory = entry.isDirectory()

      if (entry.isSymbolicLink()) {
        warnings.push(
          `Skipped symbolic link or junction: ${relativePath}`,
        )
        continue
      }
      if (
        isDefaultIgnored(entry.name) ||
        isSensitivePath(relativePath) ||
        isIgnored(relativePath, isDirectory)
      ) {
        continue
      }

      const fullPath = path.join(directory, entry.name)
      let stat
      try {
        stat = await fs.lstat(fullPath)
      } catch {
        warnings.push(`Unreadable path skipped: ${relativePath}`)
        continue
      }

      if (stat.isSymbolicLink()) {
        warnings.push(
          `Skipped symbolic link or junction: ${relativePath}`,
        )
        continue
      }

      let canonical
      try {
        canonical = await fs.realpath(fullPath)
      } catch {
        warnings.push(`Unreadable path skipped: ${relativePath}`)
        continue
      }
      if (!isWithinRoot(root, canonical)) {
        warnings.push(`Skipped path outside project root: ${relativePath}`)
        continue
      }

      if (isDirectory && stat.isDirectory()) {
        directoryTree.push(`${relativePath}/`)
        await walk(canonical, relativePath, depth + 1)
        continue
      }

      if (!stat.isFile()) continue
      if (filePaths.length >= maxFiles) {
        truncated = true
        return
      }
      if (scanBytes + stat.size > maxBytes) {
        truncated = true
        return
      }

      scanBytes += stat.size
      filePaths.push(relativePath)
      directoryTree.push(relativePath)
      addLanguage(languages, detectLanguage(relativePath))

      if (
        relativeDirectory === '' &&
        (manifestNames.has(entry.name) ||
          entry.name.toLowerCase().endsWith('.csproj'))
      ) {
        const content = await readManifest(root, relativePath, warnings)
        if (content !== undefined) manifests.set(entry.name, content)
      }
    }
  }

  await walk(root, '', 0)

  let framework
  let manifestInfo
  try {
    framework = detectFramework(manifests, filePaths)
    manifestInfo = buildManifestInfo(manifests)
  } catch (error) {
    if (error instanceof SyntaxError) {
      warnings.push('package.json contains invalid JSON.')
      framework = detectFramework(new Map(), filePaths)
      manifestInfo = {
        names: [...manifests.keys()].filter(
          (name) => name !== 'package.json',
        ),
      }
    } else {
      throw error
    }
  }

  if (filePaths.includes('tsconfig.json')) {
    addLanguage(languages, 'TypeScript')
  }
  if (manifests.has('package.json')) {
    addLanguage(languages, 'JavaScript')
  }
  if (
    manifests.has('pyproject.toml') ||
    manifests.has('requirements.txt')
  ) {
    addLanguage(languages, 'Python')
  }
  if (manifests.has('pubspec.yaml')) {
    addLanguage(languages, 'Dart')
  }
  if (manifests.has('Cargo.toml')) {
    addLanguage(languages, 'Rust')
  }
  if (manifests.has('go.mod')) {
    addLanguage(languages, 'Go')
  }
  if (manifests.has('pom.xml')) {
    addLanguage(languages, 'Java')
  }

  const languagesSorted = [...languages.entries()]
    .sort(([leftName, leftCount], [rightName, rightCount]) => {
      if (leftCount !== rightCount) return rightCount - leftCount
      return leftName.localeCompare(rightName)
    })
    .map(([language]) => language)

  return {
    name: path.basename(root),
    rootPath: root,
    framework: framework.framework,
    frameworkKey: framework.frameworkKey,
    projectType: framework.projectType,
    projectTypeKey: framework.projectTypeKey,
    languages: languagesSorted,
    manifestInfo,
    directoryTree,
    gitStatus,
    importedAt: new Date().toISOString(),
    fileCount: filePaths.length,
    truncated,
    warnings,
  }
}

module.exports = {
  MAX_IMPORT_DEPTH,
  MAX_IMPORT_FILES,
  MAX_MANIFEST_BYTES,
  MAX_SCAN_BYTES,
  createIgnoreMatcher,
  detectFramework,
  isDuplicateProjectRoot,
  isSensitivePath,
  isWithinRoot,
  parseGitignore,
  projectRootsEqual,
  scanProject,
}
