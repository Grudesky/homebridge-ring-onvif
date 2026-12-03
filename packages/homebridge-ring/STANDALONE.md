# Standalone Ring-to-ONVIF experiment

This is a **separate Node command-line service**, not a second Homebridge
platform. It neither starts Homebridge nor reads or changes its configuration,
pairings or Ring token. It currently lives in this fork's workspace to reuse
the transport code; there is no independently published npm package yet.
The existing Homebridge integration can remain installed and running.

This is a bounded proof of concept, not a production daemon. There is no
standalone web UI, service installer or automatic virtual-network setup.
The named camera picker added to the Homebridge fork is not a standalone UI.

## Build

Clone this repository's `onvif-prototype` branch and build it with the pinned
pnpm version, as described in [ONVIF.md](ONVIF.md). From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm run build
node packages/homebridge-ring/lib/standalone/cli.js --help
```

The checkout and its dependencies must remain in place. These commands do
not install or replace your working Homebridge plugin.

## Offline proof and resource comparison

```sh
node packages/homebridge-ring/lib/standalone/benchmark.js --seconds 8
```

This takes roughly a minute. It generates fictional 640x360 H.264 video at
15fps with a target bitrate of 2Mbps, probes authenticated ONVIF profiles and
uses real FFmpeg RTSP clients. All listeners bind to loopback. It requires no
Ring account, Homebridge instance or Protect console.

It compares:

1. One idle standalone process.
2. One process and one RTSP consumer.
3. One process sharing one upstream between two RTSP consumers.
4. Two independent processes, each with its own upstream and RTSP consumer.

The JSON report includes measured process CPU, average resident memory,
source RTP bitrate, active upstream count and received frame counts. Each
case warms up for four seconds before the requested measurement interval.
The service forwards packets without video transcoding.

**Interpret these numbers carefully:**

- Only bridge Node processes are measured. The synthetic encoder, RTSP sink
  processes and benchmark coordinator are excluded.
- The two consumers model HomeKit plus Protect, but neither a real HomeKit
  client nor Homebridge is used. HAP encryption, audio, Ring authentication,
  push/poll overhead, WebRTC transport and real WAN traffic are not measured.
- Summed RSS can count shared library pages more than once; it is not unique
  physical memory. Short CPU samples depend on host load.
- The counters measure received serialized video RTP, not total network
  bytes including audio, encryption, IP/UDP/TCP and Ring control traffic.
- Passing this experiment does **not** prove Ring permits simultaneous
  independent sessions, Protect adoption or reliable motion recording.
- Synthetic mode does not produce snapshots or Ring motion notifications.
  The live mode uses Ring's actual snapshots and motion events.

For manual offline clients, `--synthetic --seconds 60` prints a `ready` JSON
record with loopback ONVIF/RTSP ports and an RTP input port. Set the separate
`RING_ONVIF_PASSWORD` environment variable first. Feed H.264 RTP to that UDP
input with repeating SPS/PPS; otherwise RTSP cannot negotiate a video stream.
The automatic benchmark supplies this encoder for you.

### Example measurement

On the macOS development host, Node 26, with eight-second measurement
intervals on 2026-12-03 UTC:

| Scenario                         | Bridge CPU, % of one core | Summed RSS, MiB | Upstreams | Video RTP input, Mbps |
| -------------------------------- | ------------------------: | --------------: | --------: | --------------------: |
| One idle process                 |                      0.07 |            59.7 |         0 |                     0 |
| One process, one consumer        |                       2.0 |            77.1 |         1 |                  2.02 |
| One process, two consumers       |                       3.2 |            80.8 |         1 |                  2.01 |
| Two processes, one consumer each |                       4.1 |           153.2 |         2 |                  4.03 |

Both independent consumers received video; all upstreams were released
after their clients closed, and all processes shut down without forced
termination. These are illustrative synthetic results, **not** predictions
of live Ring or Homebridge usage. The clearest result is that independently
receiving the same source duplicates video ingress in this model; actual
Ring session coexistence and WAN usage still need a real-camera trial.

Separate fake-cloud checks exercised the standalone Ring API client, camera
discovery, authenticated JPEG snapshots and ONVIF PullPoint motion while an
isolated Homebridge instance received the same fictional motion event.
Timed operation and camera listing exited naturally after push-receiver
cleanup. These checks used no real Ring account or physical camera.

## Controlled real-camera trial

Do not copy the existing Homebridge refresh token. Generate a **separate**
token with the upstream auth CLI in your own Terminal:

```sh
node packages/ring-client-api/lib/ring-auth-cli.js
```

Never paste credentials, codes or tokens into chat. Copy only the generated
refresh token to the clipboard, then on macOS:

```sh
pbpaste | node packages/homebridge-ring/lib/standalone/cli.js --import-token
```

Clear the clipboard afterward. The service uses its own
`~/.ring-onvif-trial/ring-onvif-token.json`, created with owner-only
permissions, and persists rotated tokens atomically. Use `--state DIR` on
every command to choose a different **dedicated** directory, never your
Homebridge storage. Keep it private and out of Git/backups shared with others.

List camera names and IDs without opening video:

```sh
node packages/homebridge-ring/lib/standalone/cli.js --list-cameras
```

Create a separate configuration file. Its contents are the ONVIF object
itself, **without** an enclosing `"onvif"` or Homebridge platform block.
Example values are fictional; use your server's assigned LAN address and
the actual stream dimensions/frame rate:

```json
{
  "enabled": true,
  "username": "protect",
  "passwordEnv": "RING_ONVIF_PASSWORD",
  "discovery": false,
  "cameras": [
    {
      "cameraId": 1002,
      "address": "192.0.2.10",
      "onvifPort": 8000,
      "rtspPort": 8554,
      "width": 1920,
      "height": 1080,
      "frameRate": 15
    }
  ]
}
```

Set a separate bridge password of at least 16 characters in the named
environment variable. Do not put its actual value in this file, shell
history, logs or chat. Then:

```sh
node packages/homebridge-ring/lib/standalone/cli.js \
  --config /absolute/path/to/onvif-trial.json --seconds 60
```

The trial stops automatically after 60 seconds of ready operation; Ctrl+C
also stops it. `--seconds` accepts 1 through 86400. Only listed camera IDs
are exported, and live video starts only when a client requests it.
Ring's default camera-status polling is not enabled by this CLI; its
independent Ring client still has authentication and push/event overhead.

Standard output includes ready/metrics/stopped JSON records. Metrics contain
CPU as a percentage of one core, RSS in MiB, upstream video RTP Mbps, active
upstreams and cumulative stream starts/packets/bytes. Diagnostics go to
standard error. Listing cameras also outputs their private names and IDs;
do not share that output or real configuration files.

Measure these states separately:

1. Existing Homebridge idle, standalone idle.
2. Protect or an RTSP client watching the selected camera, HomeKit idle.
3. HomeKit watching the **same** camera at the same time.
4. Clients closed: verify the standalone active-stream count returns to zero.

Use Activity Monitor to observe the separate Homebridge/child-bridge process
alongside the standalone PID. The standalone counters cannot measure an
unmodified Homebridge process's Ring sessions. Confirm both video feeds
remain stable, observe recovery after closing each one, and test **repeated**
motion events while streaming. Stop if opening a second session disrupts
HomeKit or Ring notifications.

All [ONVIF limitations and network precautions](ONVIF.md#status-and-limits)
still apply: H.264 video only, no 4K guarantee or saved-clip replay, possible
motion suppression, unverified Protect adoption and unresolved multi-camera
IP/MAC identity requirements. Keep this on a restricted trusted LAN.
