export const SUPPORTED_FRAMEWORKS = [
  'react-typescript',
  'python-fastapi',
  'node-express',
] as const

export type SupportedFramework = (typeof SUPPORTED_FRAMEWORKS)[number]

export function normalizeProjectName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, 80)
}

export function isSupportedFramework(
  framework: string,
): framework is SupportedFramework {
  return SUPPORTED_FRAMEWORKS.some((supported) => supported === framework)
}

export function createProjectId(): string {
  return globalThis.crypto.randomUUID()
}
