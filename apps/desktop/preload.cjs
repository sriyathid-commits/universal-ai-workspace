const { contextBridge, ipcRenderer } = require('electron')

/**
 * @typedef {{
 *   path: string,
 *   content: string
 * }} ProjectFile
 */

/**
 * @typedef {{
 *   name: string,
 *   description: string,
 *   files: ProjectFile[],
 *   projectType?: string,
 *   framework?: string
 * }} CreateProjectRequest
 */

/**
 * @typedef {{
 *   canceled: boolean,
 *   projectId?: string,
 *   rootPath?: string
 * }} CreateProjectResult
 */

/**
 * @typedef {{
 *   canceled: boolean,
 *   project?: {
 *     id: string,
 *     name: string,
 *     description: string,
 *     framework: string,
 *     projectType: string,
 *     frameworkKey: string,
 *     projectTypeKey: string,
 *     languages: string[],
 *     fileCount: number,
 *     truncated: boolean,
 *     warnings: string[],
 *     rootPath: string
 *     gitStatus: 'repository-directory' | 'repository-file' | 'not-repository',
 *     manifestInfo: {
 *       names: string[],
 *       packageName?: string,
 *       packageVersion?: string,
 *       dependencyCount?: number,
 *       scriptNames?: string[],
 *       pythonRequires?: string,
 *       rustPackageName?: string,
 *       goModule?: string
 *     }
 *   }
 * }} ImportProjectResult
 */

/**
 * @typedef {{
 *   path: string,
 *   type: 'file' | 'directory'
 * }} ProjectFileEntry
 */

/**
 * @typedef {{
 *   entries: ProjectFileEntry[],
 *   truncated: boolean,
 *   warnings: string[]
 * }} ProjectFileListResult
 */

/**
 * @typedef {{
 *   path: string,
 *   content: string,
 *   size: number
 * }} ProjectFileReadResult
 */

/**
 * @typedef {{
 *   runId: string,
 *   type: 'output' | 'output-limit' | 'exit' | 'error' | 'timeout' | 'cancelled',
 *   stream?: 'stdout' | 'stderr',
 *   text?: string,
 *   code?: number | null,
 *   signal?: string | null,
 *   message?: string
 * }} TerminalEvent
 */

/**
 * @typedef {{
 *   supported: boolean,
 *   reason?: string,
 *   operations: {
 *     build: { available: boolean, script?: 'build', reason?: string },
 *     test: { available: boolean, script?: 'test', reason?: string }
 *   }
 * }} BuildTestAvailability
 */

const workspaceApi = Object.freeze({
  /**
   * @param {CreateProjectRequest} project
   * @returns {Promise<CreateProjectResult>}
   */
  createProject: (project) =>
    ipcRenderer.invoke('workspace:create-project', project),
  /**
   * @returns {Promise<ImportProjectResult>}
   */
  importProject: () => ipcRenderer.invoke('workspace:import-project'),
  /**
   * @param {string} projectId
   * @returns {Promise<ProjectFileListResult>}
   */
  listProjectFiles: (projectId) =>
    ipcRenderer.invoke('workspace:list-project-files', projectId),
  /**
   * @param {{ projectId: string, relativePath: string }} request
   * @returns {Promise<ProjectFileReadResult>}
   */
  readProjectFile: (request) =>
    ipcRenderer.invoke('workspace:read-project-file', request),
  /**
   * @param {{ projectId: string, relativePath: string, content: string }} request
   * @returns {Promise<{ path: string, size: number }>}
   */
  writeProjectFile: (request) =>
    ipcRenderer.invoke('workspace:write-project-file', request),
  /**
   * @param {{ projectId: string }} request
   * @returns {Promise<BuildTestAvailability>}
   */
  getBuildTestOperations: (request) =>
    ipcRenderer.invoke(
      'workspace:get-build-test-operations',
      request,
    ),
  /**
   * @param {{ projectId: string, operation: 'build' | 'test' }} request
   * @returns {Promise<
   *   { runId: string, cancelled: false } |
   *   { cancelled: true, reason: 'approval-declined' | 'project-changed' }
   * >}
   */
  runBuildTest: (request) =>
    ipcRenderer.invoke('workspace:run-build-test', request),
  /**
   * @param {{
   *   runId: string,
   *   projectId: string,
   *   command: string,
   *   cwd?: string,
   *   timeoutMs?: number
   * }} request
   * @returns {Promise<{ runId: string }>}
   */
  startTerminalRun: (request) =>
    ipcRenderer.invoke('workspace:start-terminal-run', request),
  /**
   * @param {string} runId
   * @returns {Promise<{ cancelled: boolean }>}
   */
  cancelTerminalRun: (runId) =>
    ipcRenderer.invoke('workspace:cancel-terminal-run', runId),
  /**
   * @param {string} projectId
   * @returns {Promise<{ cancelled: number }>}
   */
  cancelProjectTerminalRuns: (projectId) =>
    ipcRenderer.invoke(
      'workspace:cancel-project-terminal-runs',
      projectId,
    ),
  /**
   * @param {(event: TerminalEvent) => void} callback
   * @returns {() => void}
   */
  onTerminalEvent: (callback) => {
    const listener = (_event, terminalEvent) => callback(terminalEvent)
    ipcRenderer.on('workspace:terminal-event', listener)
    return () =>
      ipcRenderer.removeListener('workspace:terminal-event', listener)
  },
})

contextBridge.exposeInMainWorld('workspaceApi', workspaceApi)
