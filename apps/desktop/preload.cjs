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
})

contextBridge.exposeInMainWorld('workspaceApi', workspaceApi)
