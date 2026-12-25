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

/**
 * @typedef {{
 *   projectId: string,
 *   provider: string,
 *   model: string,
 *   role: string,
 *   message: string,
 *   selectedFiles?: string[]
 * }} AIRequest
 */

/**
 * @typedef {{
 *   type: 'start',
 *   requestId: string
 * } | {
 *   type: 'delta',
 *   requestId: string,
 *   text: string
 * } | {
 *   type: 'usage',
 *   requestId: string,
 *   usage: { inputTokens?: number, outputTokens?: number, totalTokens?: number }
 * } | {
 *   type: 'complete',
 *   requestId: string,
 *   finishReason: string
 * } | {
 *   type: 'cancelled',
 *   requestId: string,
 *   reason?: string
 * } | {
 *   type: 'error',
 *   requestId: string,
 *   error: {
 *     code: string,
 *     message: string,
 *     retryable: boolean,
 *     provider?: string,
 *     statusCode?: number
 *   }
 * }} AIStreamEvent
 */

function validateAIRequest(request) {
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request) ||
    Object.keys(request).some(
      (key) =>
        !['projectId', 'provider', 'model', 'role', 'message', 'selectedFiles'].includes(
          key,
        ),
    ) ||
    typeof request.projectId !== 'string' ||
    typeof request.provider !== 'string' ||
    typeof request.model !== 'string' ||
    typeof request.role !== 'string' ||
    typeof request.message !== 'string' ||
    (request.selectedFiles !== undefined &&
      (!Array.isArray(request.selectedFiles) ||
        !request.selectedFiles.every(
          (selectedFile) => typeof selectedFile === 'string',
        )))
  ) {
    throw new TypeError('The AI request is invalid.')
  }
}

function validateProvider(provider) {
  if (!['openai', 'anthropic', 'gemini', 'local'].includes(provider)) {
    throw new TypeError('The AI provider is invalid.')
  }
}

function validateExactObject(request, keys) {
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request) ||
    Object.keys(request).some((key) => !keys.includes(key))
  ) {
    throw new TypeError('The AI provider settings request is invalid.')
  }
}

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
  /**
   * @param {AIRequest} request
   * @returns {Promise<{ requestId: string }>}
   */
  startAIRequest: (request) => {
    validateAIRequest(request)
    return ipcRenderer.invoke('workspace:start-ai-request', request)
  },
  /**
   * @param {string} requestId
   * @returns {Promise<{ cancelled: boolean }>}
   */
  cancelAIRequest: (requestId) => {
    if (typeof requestId !== 'string' || requestId.length === 0) {
      throw new TypeError('The AI request ID is invalid.')
    }
    return ipcRenderer.invoke('workspace:cancel-ai-request', { requestId })
  },
  /**
   * @param {string} projectId
   * @returns {Promise<{ cancelled: number }>}
   */
  cancelProjectAIRequests: (projectId) => {
    if (typeof projectId !== 'string' || projectId.length === 0) {
      throw new TypeError('The AI project ID is invalid.')
    }
    return ipcRenderer.invoke(
      'workspace:cancel-project-ai-requests',
      { projectId },
    )
  },
  getAIConversationHistory: (projectId) => {
    if (typeof projectId !== 'string' || projectId.trim().length === 0) {
      throw new TypeError('The AI project ID is invalid.')
    }
    return ipcRenderer.invoke('workspace:get-ai-conversation-history', {
      projectId,
    })
  },
  getAIProviderSettings: () =>
    ipcRenderer.invoke('workspace:get-ai-provider-settings'),
  saveAIProviderKey: (request) => {
    validateExactObject(request, ['provider', 'apiKey'])
    validateProvider(request.provider)
    if (request.provider === 'local') {
      throw new TypeError('The local provider does not use an API key.')
    }
    if (typeof request.apiKey !== 'string') {
      throw new TypeError('The provider API key is invalid.')
    }
    return ipcRenderer.invoke('workspace:save-ai-provider-key', request)
  },
  removeAIProviderKey: (provider) => {
    validateProvider(provider)
    if (provider === 'local') {
      throw new TypeError('The local provider does not use an API key.')
    }
    return ipcRenderer.invoke('workspace:remove-ai-provider-key', {
      provider,
    })
  },
  saveAIProviderModel: (request) => {
    validateExactObject(request, ['provider', 'model'])
    validateProvider(request.provider)
    if (typeof request.model !== 'string') {
      throw new TypeError('The provider model is invalid.')
    }
    return ipcRenderer.invoke('workspace:save-ai-provider-model', request)
  },
  saveAILocalProvider: (request) => {
    validateExactObject(request, ['model', 'baseUrl'])
    if (
      typeof request.model !== 'string' ||
      typeof request.baseUrl !== 'string'
    ) {
      throw new TypeError('The local provider configuration is invalid.')
    }
    return ipcRenderer.invoke('workspace:save-ai-local-provider', request)
  },
  testAIProviderConnection: (provider) => {
    validateProvider(provider)
    return ipcRenderer.invoke(
      'workspace:test-ai-provider-connection',
      { provider },
    )
  },
  /**
   * @param {(event: AIStreamEvent) => void} callback
   * @returns {() => void}
   */
  onAIStreamEvent: (callback) => {
    if (typeof callback !== 'function') {
      throw new TypeError('An AI event callback is required.')
    }
    const listener = (_event, aiEvent) => callback(aiEvent)
    ipcRenderer.on('workspace:ai-event', listener)
    return () =>
      ipcRenderer.removeListener('workspace:ai-event', listener)
  },
})

contextBridge.exposeInMainWorld('workspaceApi', workspaceApi)
