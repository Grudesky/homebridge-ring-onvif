import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { ReplaySubject, Subject } from 'rxjs'
import { RtpPacket } from 'werift'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { measuredSessions, streamCounters } from '../standalone/metrics.ts'
import { readTokenState, writeTokenState } from '../standalone/state.ts'

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ring-onvif-standalone-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

it('stores and rotates only its own token with owner-only permissions', async () => {
  const state = {
      refreshToken: 'fictional-initial-token',
      systemId: 'fictional-standalone-device',
    },
    path = join(directory, 'ring-onvif-token.json')
  writeTokenState(directory, state)
  expect(readTokenState(directory)).toEqual(state)
  writeTokenState(directory, {
    ...state,
    refreshToken: 'fictional-rotated-token',
  })
  expect(readTokenState(directory)).toEqual({
    ...state,
    refreshToken: 'fictional-rotated-token',
  })
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  expect(await readdir(directory)).toEqual(['ring-onvif-token.json'])
  expect(await readFile(path, 'utf8')).not.toContain('fictional-initial-token')
})

it('counts upstream video once for shared consumers and releases it after the last consumer', async () => {
  const counters = streamCounters(),
    onVideoRtp = new Subject<RtpPacket>(),
    onCallEnded = new ReplaySubject<void>(1),
    sessions = measuredSessions(
      {
        startLiveCall: () =>
          Promise.resolve({
            onVideoRtp,
            onCallEnded,
            stop: () => onCallEnded.next(),
          }),
      },
      counters,
    ),
    [first, second] = await Promise.all([
      sessions.acquire(),
      sessions.acquire(),
    ])
  try {
    onVideoRtp.next(
      RtpPacket.deSerialize(
        Buffer.from('80660001000000010000000165aabb', 'hex'),
      ),
    )
    expect(counters).toEqual({
      activeStreams: 1,
      streamStarts: 1,
      rtpBytes: 15,
      rtpPackets: 1,
    })
    first.release()
    expect(counters.activeStreams).toBe(1)
    second.release()
    expect(counters.activeStreams).toBe(0)
    expect(onVideoRtp.observed).toBe(false)
  } finally {
    await sessions.close()
  }
})

it('runs the actual standalone CLI offline and stops without a Homebridge or token directory', async () => {
  const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '--conditions=ring-dev',
        fileURLToPath(new URL('../standalone/cli.ts', import.meta.url)),
        '--synthetic',
        '--seconds',
        '1',
        '--state',
        join(directory, 'unused-state'),
      ],
      {
        env: {
          ...process.env,
          RING_ONVIF_PASSWORD: 'fictional-standalone-password',
        },
        timeout: 10_000,
      },
    ),
    events = stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  expect(events[0]).toMatchObject({
    event: 'ready',
    mode: 'synthetic',
    rtspPort: expect.any(Number),
    onvifPort: expect.any(Number),
    rtpInputPort: expect.any(Number),
  })
  expect(events.at(-1)).toMatchObject({
    event: 'stopped',
    activeStreams: 0,
    streamStarts: 0,
    rtpBytes: 0,
  })
  expect(await readdir(directory)).toEqual([])
}, 15_000)

it('rejects conflicting synthetic and Ring modes before accessing credentials', async () => {
  await expect(
    promisify(execFile)(
      process.execPath,
      [
        '--conditions=ring-dev',
        fileURLToPath(new URL('../standalone/cli.ts', import.meta.url)),
        '--synthetic',
        '--list-cameras',
        '--state',
        directory,
      ],
      { timeout: 10_000 },
    ),
  ).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringContaining('Choose exactly one'),
  })
  expect(await readdir(directory)).toEqual([])
}, 15_000)
