/* eslint-disable no-console */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { RingApi } from 'ring-client-api'
import { useLogger } from 'ring-client-api/util'
import type { CameraSessions } from '../camera-sessions.ts'
import { OnvifBridge } from '../onvif/bridge.ts'
import { validateOnvifConfig, type OnvifConfig } from '../onvif/config.ts'
import { measuredSessions, processMeter, streamCounters } from './metrics.ts'
import { readTokenState, writeTokenState } from './state.ts'
import { syntheticBridge } from './synthetic.ts'

const { values } = parseArgs({
  options: {
    config: { type: 'string' },
    state: { type: 'string', default: join(homedir(), '.ring-onvif-trial') },
    seconds: { type: 'string', default: '60' },
    'list-cameras': { type: 'boolean' },
    'import-token': { type: 'boolean' },
    synthetic: { type: 'boolean' },
    help: { type: 'boolean' },
  },
})

async function main() {
  if (values.help) {
    console.log(
      'Standalone trial (no Homebridge). --synthetic | --list-cameras | --config FILE; --seconds 60; --state DIR; --import-token reads stdin. See STANDALONE.md.',
    )
    return
  }
  const statePath = resolve(values.state),
    seconds = Number(values.seconds)
  if (
    [
      values.synthetic,
      values['list-cameras'],
      values['import-token'],
      Boolean(values.config),
    ].filter(Boolean).length !== 1
  ) {
    throw new Error(
      'Choose exactly one of --synthetic, --list-cameras, --import-token or --config FILE',
    )
  }
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 86400) {
    throw new Error('--seconds must be between 1 and 86400')
  }
  if (values['import-token']) {
    if (process.stdin.isTTY) {
      throw new Error(
        'Pipe a separately generated Ring refresh token into --import-token; do not pass it as an argument',
      )
    }
    const refreshToken = readFileSync(0, 'utf8').trim()
    if (!refreshToken || /\s/.test(refreshToken)) {
      throw new Error('Expected only the Ring refresh token on stdin')
    }
    writeTokenState(statePath, { refreshToken, systemId: randomUUID() })
    console.log(
      'Separate standalone Ring token stored. No Homebridge configuration was accessed.',
    )
    return
  }
  const counters = streamCounters(),
    meter = processMeter(counters),
    managers: CameraSessions[] = [],
    log = {
      info: (message: string) => console.error(message),
      error: (message: string) => console.error(message),
    }
  let api: RingApi | undefined,
    bridge: { close(): Promise<void> } | undefined,
    interval: ReturnType<typeof setInterval> | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    credentialsFailed = false,
    stop = () => {}
  const stopped = new Promise<void>((done) => {
    stop = done
  })
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    useLogger({ logInfo: log.info, logError: log.error })
    if (values.synthetic) {
      const password = process.env.RING_ONVIF_PASSWORD
      if (!password || password.length < 16) {
        throw new Error(
          'Set RING_ONVIF_PASSWORD to a separate password of at least 16 characters',
        )
      }
      const synthetic = await syntheticBridge(password, counters)
      bridge = synthetic
      console.log(
        JSON.stringify({
          event: 'ready',
          mode: 'synthetic',
          pid: process.pid,
          ...synthetic,
        }),
      )
    } else {
      if (!values['list-cameras'] && !values.config) {
        throw new Error(
          'Supply --config FILE or --list-cameras; use --synthetic for an offline trial',
        )
      }
      const state = readTokenState(statePath),
        config: OnvifConfig | undefined = values.config
          ? JSON.parse(readFileSync(values.config, 'utf8'))
          : undefined
      if (config) {
        if (config.enabled !== true) {
          throw new Error(
            'Set enabled: true in the standalone ONVIF configuration',
          )
        }
        validateOnvifConfig(config)
      }
      api = new RingApi({
        refreshToken: state.refreshToken,
        systemId: state.systemId,
        controlCenterDisplayName: 'Ring ONVIF standalone trial',
      })
      api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => {
        try {
          writeTokenState(statePath, {
            ...state,
            refreshToken: newRefreshToken,
          })
        } catch (error) {
          credentialsFailed = true
          console.error(
            'Unable to persist rotated standalone Ring credentials:',
            error instanceof Error ? error.message : 'unknown error',
          )
          process.exitCode = 1
          stop()
        }
      })
      const cameras = await api.getCameras()
      if (credentialsFailed) {
        throw new Error(
          'Standalone Ring credentials could not be saved; trial stopped',
        )
      }
      if (values['list-cameras']) {
        console.log(
          JSON.stringify({
            event: 'cameras',
            cameras: cameras.map(({ id, name, model }) => ({
              cameraId: id,
              name,
              model,
            })),
          }),
        )
        return
      }
      if (!config) throw new Error('Missing ONVIF configuration')
      const live = new OnvifBridge(config, cameras, log, (camera) => {
        const manager = measuredSessions(camera, counters)
        managers.push(manager)
        return manager
      })
      bridge = live
      await live.start()
      console.log(
        JSON.stringify({
          event: 'ready',
          mode: 'ring',
          pid: process.pid,
          selectedCameras: config.cameras.length,
        }),
      )
    }
    // Exclude startup from the first steady-state resource sample.
    meter()
    interval = setInterval(() => console.log(JSON.stringify(meter())), 1000)
    timer = setTimeout(stop, seconds * 1000)
    await stopped
  } finally {
    clearInterval(interval)
    clearTimeout(timer)
    await bridge?.close()
    await Promise.all(managers.map((manager) => manager.close()))
    api?.disconnect()
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
    console.log(JSON.stringify({ ...meter(), event: 'stopped' }))
  }
}

main().catch((error: unknown) => {
  console.error(
    'Standalone trial failed:',
    error instanceof Error ? error.message : 'unknown error',
  )
  process.exitCode = 1
})
