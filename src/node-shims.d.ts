// The few Node APIs the worker uses, so `tsc -p .` type-checks without @types/node.
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: {
      timeout?: number
      windowsHide?: boolean
      maxBuffer?: number
      env?: Record<string, string | undefined>
    },
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ): unknown
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readdirSync(path: string): string[]
  export function readFileSync(path: string, encoding: 'utf8'): string
}

declare module 'node:fs/promises' {
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function writeFile(path: string, text: string, encoding: 'utf8'): Promise<void>
  export function rename(from: string, to: string): Promise<void>
  export function mkdir(path: string, options: { recursive: true }): Promise<string | undefined>
}

declare module 'node:path' {
  const path: {
    join(...parts: string[]): string
    dirname(p: string): string
    isAbsolute(p: string): boolean
  }
  export default path
}

declare module 'node:sqlite' {
  export class DatabaseSync {
    constructor(file: string, options?: { readOnly?: boolean; timeout?: number })
    prepare(sql: string): { all(...params: string[]): Record<string, unknown>[] }
    close(): void
  }
}

declare const process: {
  env: Record<string, string | undefined>
  platform: string
  execPath: string
}

declare const Buffer: {
  from(text: string, encoding: 'utf8'): { toString(encoding: 'base64'): string }
}
