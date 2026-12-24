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
 *   files: ProjectFile[]
 * }} CreateProjectRequest
 */

/**
 * @typedef {{
 *   canceled: boolean,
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
})

contextBridge.exposeInMainWorld('workspaceApi', workspaceApi)
