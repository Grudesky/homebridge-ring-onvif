import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

export interface TokenState {
  refreshToken: string
  systemId: string
}

export function readTokenState(directory: string): TokenState {
  const state: unknown = JSON.parse(
    readFileSync(join(directory, 'ring-onvif-token.json'), 'utf8'),
  )
  if (
    !state ||
    typeof state !== 'object' ||
    !('refreshToken' in state) ||
    typeof state.refreshToken !== 'string' ||
    !state.refreshToken.trim() ||
    !('systemId' in state) ||
    typeof state.systemId !== 'string' ||
    !state.systemId
  ) {
    throw new Error(
      'Invalid standalone token state; import a separate Ring token',
    )
  }
  return { refreshToken: state.refreshToken, systemId: state.systemId }
}

export function writeTokenState(directory: string, state: TokenState) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, `.token-${randomUUID()}.tmp`)
  try {
    writeFileSync(temporary, JSON.stringify(state), { mode: 0o600, flag: 'wx' })
    renameSync(temporary, join(directory, 'ring-onvif-token.json'))
  } finally {
    rmSync(temporary, { force: true })
  }
}
