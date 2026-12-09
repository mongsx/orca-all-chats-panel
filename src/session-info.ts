// Worker side: each chat's agent, model and reasoning effort, read from Orca's own session record
// (`agent-session-domain.db`, table `agent_session_records`, keyed by the chat id). Orca updates
// `options.model` and `options.effort` when the owner changes them in the chat (/model or the
// picker), so this is the chat's current setting. The database is opened read-only and only these
// three fields are selected: never the conversation.
import { existsSync } from 'node:fs'
import path from 'node:path'

export type SessionInfo = { agent: string | null; model: string | null; effort: string | null }

export type SessionReader = (chatIds: readonly string[]) => Promise<Map<string, SessionInfo>>

const ID = /^[A-Za-z0-9_-]{1,128}$/
const FIELD = /^[A-Za-z0-9._:\[\]-]{1,80}$/

/** Orca's user data folder on this machine. */
export function orcaUserDataDir(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform
): string | null {
  if (platform === 'win32') return env.APPDATA ? path.join(env.APPDATA, 'orca') : null
  const home = env.HOME
  if (!home) return null
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'orca')
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'orca')
}

function clean(value: unknown): string | null {
  return typeof value === 'string' && FIELD.test(value) ? value : null
}

type SqliteModule = {
  DatabaseSync: new (
    file: string,
    options?: { readOnly?: boolean; timeout?: number }
  ) => {
    prepare(sql: string): { all(...params: string[]): Record<string, unknown>[] }
    close(): void
  }
}

/** A reader over Orca's session database, or one that knows nothing when it cannot be opened. */
export function sessionDbReader(dbFile: string | null): SessionReader {
  return async (chatIds) => {
    const found = new Map<string, SessionInfo>()
    const ids = chatIds.filter((id) => ID.test(id))
    if (!dbFile || ids.length === 0 || !existsSync(dbFile)) return found
    let sqlite: SqliteModule
    try {
      sqlite = (await import('node:sqlite')) as unknown as SqliteModule
    } catch {
      return found
    }
    let db: InstanceType<SqliteModule['DatabaseSync']> | null = null
    try {
      db = new sqlite.DatabaseSync(dbFile, { readOnly: true, timeout: 2000 })
      const rows = db
        .prepare(
          `SELECT session_id AS id,
                  json_extract(record_json, '$.provider') AS agent,
                  json_extract(record_json, '$.options.model') AS model,
                  json_extract(record_json, '$.options.effort') AS effort
             FROM agent_session_records
            WHERE session_id IN (${ids.map(() => '?').join(',')})`
        )
        .all(...ids)
      for (const row of rows) {
        if (typeof row.id !== 'string') continue
        found.set(row.id, { agent: clean(row.agent), model: clean(row.model), effort: clean(row.effort) })
      }
    } catch {
      // A busy, moved or newer-format database leaves these labels out; the list still shows.
    } finally {
      try {
        db?.close()
      } catch {
        // ignore
      }
    }
    return found
  }
}
