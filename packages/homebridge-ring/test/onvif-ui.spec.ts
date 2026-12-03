import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  readCameraInventory,
  writeCameraInventory,
} from '../homebridge-ui/camera-inventory.ts'

let storagePath: string, server: ChildProcess | undefined

beforeEach(async () => {
  storagePath = await mkdtemp(join(tmpdir(), 'ring-onvif-ui-'))
})

afterEach(async () => {
  if (server) {
    const exited = once(server, 'exit')
    server.disconnect()
    await exited
    server = undefined
  }
  await rm(storagePath, { recursive: true, force: true })
})

async function requestCameraList() {
  if (!server) {
    server = fork(new URL('../homebridge-ui/server.ts', import.meta.url), {
      execArgv: ['--conditions=ring-dev'],
      env: { ...process.env, HOMEBRIDGE_STORAGE_PATH: storagePath },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    })
    const [ready] = await once(server, 'message', {
      signal: AbortSignal.timeout(5000),
    })
    expect(ready).toMatchObject({ action: 'ready' })
  }
  const response = once(server, 'message', {
    signal: AbortSignal.timeout(5000),
  })
  server.send({
    action: 'request',
    requestId: 'camera-list',
    path: '/onvif-cameras',
  })
  return (await response)[0]
}

it('publishes all named cameras without credentials or other Ring data', async () => {
  const cameras = Array.from({ length: 8 }, (_, index) => ({
    id: 7001 + index,
    name: `Fictional camera ${index + 1}`,
    refreshToken: 'fictional-sensitive-value',
  }))
  await writeCameraInventory(storagePath, [{ name: 'Fictional home', cameras }])
  const response = await requestCameraList()
  expect(response).toMatchObject({
    payload: {
      success: true,
      data: {
        cameras: cameras.map((camera) => ({
          cameraId: camera.id,
          name: camera.name,
          location: 'Fictional home',
        })),
        addresses: expect.any(Array),
      },
    },
  })
  expect(JSON.stringify(response)).not.toContain('fictional-sensitive-value')
  await writeCameraInventory(storagePath, [
    { name: 'Fictional home', cameras: [{ id: 7001, name: 'Renamed camera' }] },
  ])
  expect((await readCameraInventory(storagePath)).cameras).toEqual([
    { cameraId: 7001, name: 'Renamed camera', location: 'Fictional home' },
  ])
})

it('reports missing inventory and can retry after Homebridge publishes it', async () => {
  expect(await requestCameraList()).toMatchObject({
    payload: {
      success: false,
      data: { message: expect.stringContaining('restart Homebridge') },
    },
  })
  await writeCameraInventory(storagePath, [])
  expect(await requestCameraList()).toMatchObject({
    payload: { success: true, data: { cameras: [] } },
  })
})

it('rejects malformed camera metadata rather than displaying a partial list', async () => {
  await writeFile(
    join(storagePath, '.ring-camera-inventory.json'),
    JSON.stringify({ updatedAt: 'today', cameras: [{ name: 'Missing ID' }] }),
  )
  expect(await requestCameraList()).toMatchObject({
    payload: { success: false },
  })
})
