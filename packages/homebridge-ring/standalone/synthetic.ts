/* eslint-disable no-console */
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { ReplaySubject, Subject } from 'rxjs'
import { RtpPacket } from 'werift'
import { CameraAuth } from '../onvif/auth.ts'
import { OnvifServer } from '../onvif/server.ts'
import { RtspServer } from '../onvif/rtsp.ts'
import { measuredSessions, type streamCounters } from './metrics.ts'

export async function syntheticBridge(
  password: string,
  counters: ReturnType<typeof streamCounters>,
) {
  const input = createSocket('udp4'),
    camera = {
      id: 7001,
      name: 'Synthetic Ring-to-ONVIF camera',
      model: 'Synthetic H.264 source',
      getSnapshot(): Promise<Buffer> {
        return Promise.reject(
          new Error('Synthetic mode does not provide snapshots'),
        )
      },
    },
    packets = new Subject<RtpPacket>(),
    sessions = measuredSessions(
      {
        startLiveCall() {
          const onCallEnded = new ReplaySubject<void>(1)
          let ended = false
          return Promise.resolve({
            onVideoRtp: packets,
            onCallEnded,
            requestKeyFrame() {
              // The external synthetic encoder repeats parameter sets each second.
            },
            stop() {
              if (!ended) {
                ended = true
                onCallEnded.next()
              }
            },
          })
        },
      },
      counters,
    ),
    auth = new CameraAuth('protect', password),
    errors = (message: string) => console.error(message),
    rtsp = new RtspServer(sessions, auth, errors)
  let onvif: OnvifServer | undefined,
    bound = false
  input.on('error', (error) =>
    console.error('Synthetic RTP input failed:', error.message),
  )
  input.on('message', (message) => {
    if (counters.activeStreams) {
      packets.next(RtpPacket.deSerialize(message))
    }
  })
  try {
    input.bind(0, '127.0.0.1')
    await once(input, 'listening')
    bound = true
    await rtsp.listen(0, '127.0.0.1')
    const address = rtsp.address()
    if (!address || typeof address === 'string') {
      throw new Error('Synthetic RTSP listener did not bind')
    }
    const rtspPort = address.port
    onvif = new OnvifServer(
      camera,
      {
        cameraId: 7001,
        address: '127.0.0.1',
        onvifPort: 0,
        rtspPort,
        width: 640,
        height: 360,
        frameRate: 15,
      },
      auth,
      errors,
    )
    await onvif.listen()
    return {
      onvifPort: Number(new URL(onvif.base).port),
      rtspPort,
      rtpInputPort: input.address().port,
      async close() {
        await rtsp.close()
        await onvif?.close()
        await sessions.close()
        input.close()
      },
    }
  } catch (error) {
    await rtsp.close()
    await onvif?.close()
    if (bound) input.close()
    throw error
  }
}
