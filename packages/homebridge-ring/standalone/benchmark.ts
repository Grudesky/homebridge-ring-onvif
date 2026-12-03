/* eslint-disable no-console */
import { spawn, type ChildProcess } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { defaultFfmpegPath } from '@homebridge/camera-utils'
import { digest } from '../onvif/auth.ts'
import type { processMeter } from './metrics.ts'

type Sample = ReturnType<ReturnType<typeof processMeter>>
interface Ready {
  event: 'ready'
  onvifPort: number
  rtspPort: number
  rtpInputPort: number
}
interface Worker {
  child: ChildProcess
  ready: Ready
  samples: Sample[]
  activity: { active: boolean }
}

const { values } = parseArgs({
    options: { seconds: { type: 'string', default: '8' } },
  }),
  seconds = Number(values.seconds),
  password = 'synthetic-benchmark-only',
  children = new Set<ChildProcess>(),
  workers = new Set<Worker>()

function tracked(command: string, args: string[], env = process.env) {
  const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
  children.add(child)
  child.on('error', (error) =>
    console.error('Benchmark child failed:', error.message),
  )
  child.stderr?.on('data', (data: Buffer) =>
    console.error(data.toString().trim()),
  )
  return child
}

async function stopChild(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  if (
    await Promise.race([
      exited.then(() => true),
      delay(5000, false, { ref: false }),
    ])
  ) {
    return
  }
  child.kill('SIGKILL')
  await exited
  throw new Error(`Benchmark process ${child.pid} required forced termination`)
}

async function startWorker() {
  const child = tracked(
      process.execPath,
      [
        fileURLToPath(new URL('./cli.js', import.meta.url)),
        '--synthetic',
        '--seconds',
        String(seconds + 30),
      ],
      { ...process.env, RING_ONVIF_PASSWORD: password },
    ),
    samples: Sample[] = [],
    activity = { active: false },
    ready = await new Promise<Ready>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Standalone worker did not become ready')),
        15_000,
      )
      timer.unref()
      child.once('error', reject)
      child.once('exit', () =>
        reject(new Error('Standalone worker exited before ready')),
      )
      const lines = createInterface({ input: child.stdout! })
      lines.on('line', (line) => {
        const message: Ready | Sample = JSON.parse(line)
        if (message.event === 'ready') {
          clearTimeout(timer)
          resolve(message)
        } else if (message.event === 'metrics') {
          const sample = message
          samples.push(sample)
          activity.active = sample.activeStreams > 0
        }
      })
    }),
    worker = { child, ready, samples, activity }
  workers.add(worker)
  return worker
}

async function probeOnvif(port: number) {
  const uri = '/onvif/media_service',
    body =
      '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:t="http://www.onvif.org/ver10/media/wsdl"><s:Body><t:GetProfiles/></s:Body></s:Envelope>',
    url = `http://127.0.0.1:${port}${uri}`,
    first = await fetch(url, { method: 'POST', body }),
    challenge = first.headers.get('www-authenticate') || '',
    nonce = /nonce="([^"]+)"/.exec(challenge)?.[1],
    realm = /realm="([^"]+)"/.exec(challenge)?.[1]
  await first.text()
  if (first.status !== 401 || !nonce || !realm) {
    throw new Error('ONVIF did not challenge the unauthenticated request')
  }
  const response = digest(
      `${digest(`protect:${realm}:${password}`)}:${nonce}:00000001:benchmark:auth:${digest(`POST:${uri}`)}`,
    ),
    result = await fetch(url, {
      method: 'POST',
      body,
      headers: {
        authorization: `Digest username="protect", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}", qop=auth, nc=00000001, cnonce="benchmark"`,
      },
    }),
    text = await result.text()
  if (!result.ok || !text.includes('ring_main')) {
    throw new Error('Authenticated ONVIF profile probe failed')
  }
}

function startClient(worker: Worker) {
  const child = tracked(defaultFfmpegPath, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostats',
    '-progress',
    'pipe:1',
    '-rtsp_transport',
    'tcp',
    '-i',
    `rtsp://protect:${password}@127.0.0.1:${worker.ready.rtspPort}/stream`,
    '-an',
    '-c:v',
    'copy',
    '-f',
    'null',
    '-',
  ])
  let frames = 0
  const lines = createInterface({ input: child.stdout! })
  lines.on('line', (line) => {
    if (line.startsWith('frame=')) frames = Number(line.slice(6))
  })
  return { child, frames: () => frames }
}

function average(samples: number[]) {
  if (!samples.length) throw new Error('Benchmark has no measured samples')
  return samples.reduce((total, value) => total + value, 0) / samples.length
}

async function main() {
  if (!Number.isInteger(seconds) || seconds < 4 || seconds > 60) {
    throw new Error('--seconds must be an integer between 4 and 60')
  }
  const input = createSocket('udp4'),
    output = createSocket('udp4'),
    results = []
  let inputBound = false,
    outputBound = false,
    networkError: Error | undefined
  input.on('error', (error) => {
    networkError = error
    console.error('Benchmark input failed:', error.message)
  })
  output.on('error', (error) => {
    networkError = error
    console.error('Benchmark output failed:', error.message)
  })
  input.on('message', (message) => {
    for (const worker of workers) {
      if (worker.activity.active) {
        output.send(message, worker.ready.rtpInputPort, '127.0.0.1')
      }
    }
  })
  try {
    input.bind(0, '127.0.0.1')
    await once(input, 'listening')
    inputBound = true
    output.bind(0, '127.0.0.1')
    await once(output, 'listening')
    outputBound = true
    const encoder = tracked(defaultFfmpegPath, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-re',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=15',
      '-an',
      '-c:v',
      'libx264',
      '-profile:v',
      'baseline',
      '-preset',
      'ultrafast',
      '-tune',
      'zerolatency',
      '-g',
      '15',
      '-keyint_min',
      '15',
      '-b:v',
      '2M',
      '-minrate',
      '2M',
      '-maxrate',
      '2M',
      '-bufsize',
      '2M',
      '-x264-params',
      'repeat-headers=1:nal-hrd=cbr',
      '-payload_type',
      '102',
      '-f',
      'rtp',
      `rtp://127.0.0.1:${input.address().port}?pkt_size=1200`,
    ])
    for (const scenario of [
      { name: 'idle', processes: 1, clients: 0 },
      { name: 'one-consumer', processes: 1, clients: 1 },
      { name: 'two-consumers-shared', processes: 1, clients: 2 },
      { name: 'two-consumers-independent', processes: 2, clients: 2 },
    ]) {
      console.error(`Measuring ${scenario.name}...`)
      const group: Worker[] = [],
        clients = []
      for (let index = 0; index < scenario.processes; index++) {
        const worker = await startWorker()
        group.push(worker)
        await probeOnvif(worker.ready.onvifPort)
      }
      for (let index = 0; index < scenario.clients; index++) {
        clients.push(startClient(group[index % group.length]))
      }
      await delay(4000)
      group.forEach((worker) => {
        worker.samples.length = 0
      })
      await delay(seconds * 1000)
      if (networkError) throw networkError
      if (encoder.exitCode !== null || encoder.signalCode !== null) {
        throw new Error('Synthetic encoder exited unexpectedly')
      }
      if (
        clients.some(
          (client) =>
            !client.frames() ||
            client.child.exitCode !== null ||
            client.child.signalCode !== null,
        )
      ) {
        throw new Error('An RTSP client failed to receive video')
      }
      const last = group.map((worker) => {
        const sample = worker.samples.at(-1)
        if (
          !sample ||
          worker.child.exitCode !== null ||
          worker.child.signalCode !== null
        ) {
          throw new Error('Standalone worker stopped or produced no metrics')
        }
        return sample
      })
      results.push({
        ...scenario,
        seconds,
        activeUpstreams: last.reduce(
          (sum, sample) => sum + sample.activeStreams,
          0,
        ),
        streamStarts: last.reduce(
          (sum, sample) => sum + sample.streamStarts,
          0,
        ),
        cpuPercentOfOneCore: group.reduce(
          (sum, worker) =>
            sum +
            average(worker.samples.map((sample) => sample.cpuPercentOfOneCore)),
          0,
        ),
        summedRssMiB: group.reduce(
          (sum, worker) =>
            sum + average(worker.samples.map((sample) => sample.rssMiB)),
          0,
        ),
        ingressRtpMbps: group.reduce(
          (sum, worker) =>
            sum + average(worker.samples.map((sample) => sample.rtpMbps)),
          0,
        ),
        framesReceived: clients.map((client) => client.frames()),
      })
      if (
        last.reduce((sum, sample) => sum + sample.activeStreams, 0) !==
        (scenario.clients ? scenario.processes : 0)
      ) {
        throw new Error('Unexpected upstream session count')
      }
      for (const client of clients) await stopChild(client.child)
      const releaseDeadline = Date.now() + 3000
      while (
        group.some((worker) => worker.activity.active) &&
        Date.now() < releaseDeadline
      ) {
        await delay(50)
      }
      if (group.some((worker) => worker.activity.active)) {
        throw new Error(
          'An upstream remained active after its RTSP clients closed',
        )
      }
      for (const worker of group) {
        workers.delete(worker)
        await stopChild(worker.child)
      }
    }
    if (
      results[3].ingressRtpMbps < results[2].ingressRtpMbps * 1.7 ||
      results[3].ingressRtpMbps > results[2].ingressRtpMbps * 2.3
    ) {
      throw new Error(
        'Independent upstream traffic was not approximately twice the shared stream',
      )
    }
    console.log(
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          platform: process.platform,
          node: process.version,
          source:
            'Synthetic 640x360 H.264, 15fps, target 2Mbps; authenticated ONVIF/RTSP',
          limitations:
            'Bridge Node processes only. Encoder, sink clients, coordinator and real Homebridge/Ring cloud traffic excluded. RSS sums can double-count shared pages. Independent services model duplicate sessions, not a measured HomeKit connection. No real Ring or Protect compatibility claim.',
          results,
        },
        null,
        2,
      ),
    )
  } finally {
    workers.clear()
    await Promise.all([...children].map(stopChild))
    if (inputBound) input.close()
    if (outputBound) output.close()
  }
}

main().catch((error: unknown) => {
  console.error(
    'Benchmark failed:',
    error instanceof Error ? error.message : 'unknown error',
  )
  process.exitCode = 1
})
