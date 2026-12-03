import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

interface CameraEntry {
  cameraId: number
  name: string
  location: string
}

interface CameraInventory {
  updatedAt: string
  cameras: CameraEntry[]
}

const filename = '.ring-camera-inventory.json'

export async function writeCameraInventory(
  storagePath: string,
  locations: readonly {
    name: string
    cameras: readonly { id: number; name: string }[]
  }[],
) {
  const inventory: CameraInventory = {
      updatedAt: new Date().toISOString(),
      cameras: locations.flatMap((location) =>
        location.cameras.map((camera) => ({
          cameraId: camera.id,
          name: camera.name,
          location: location.name,
        })),
      ),
    },
    path = join(storagePath, filename)
  await writeFile(`${path}.tmp`, JSON.stringify(inventory), { mode: 0o600 })
  await rename(`${path}.tmp`, path)
}

export async function readCameraInventory(storagePath: string) {
  const value: unknown = JSON.parse(
    await readFile(join(storagePath, filename), 'utf8'),
  )
  if (
    !value ||
    typeof value !== 'object' ||
    !('updatedAt' in value) ||
    typeof value.updatedAt !== 'string' ||
    !('cameras' in value) ||
    !Array.isArray(value.cameras) ||
    !value.cameras.every(
      (camera: unknown) =>
        camera !== null &&
        typeof camera === 'object' &&
        'cameraId' in camera &&
        Number.isSafeInteger(camera.cameraId) &&
        'name' in camera &&
        typeof camera.name === 'string' &&
        'location' in camera &&
        typeof camera.location === 'string',
    )
  ) {
    throw new Error(
      'Invalid Ring camera inventory; restart Homebridge to refresh it',
    )
  }
  return value as CameraInventory
}
