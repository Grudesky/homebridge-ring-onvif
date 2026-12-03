# Experimental ONVIF / RTSP output

Want to leave the existing Homebridge plugin untouched? See the
[standalone CLI trial and synthetic resource comparison](STANDALONE.md).

This fork extends **homebridge-ring**, not Homebridge core. It reuses the
plugin's Ring login, camera objects, snapshots and motion notifications.
Each configured camera exposes an ONVIF endpoint and an RTSP-over-TCP stream
alongside its existing HomeKit accessory.

## Status and limits

- Experimental: physical Ring and Protect 7.3 adoption are **not verified**.
- H.264 video only. Audio, talkback, PTZ, HEVC/4K, recorded-clip import and
  person/vehicle classifications are not implemented.
- The stream is repacketized, not video-transcoded. Configure the **actual**
  H.264 stream dimensions and frame rate, not the camera's advertised maximum.
  Configuration does not change the resolution Ring supplies.
- ONVIF settings are read-only. Unsupported operations return SOAP faults.
- Motion uses ONVIF PullPoint subscriptions, including initial state, renew,
  synchronization and unsubscribe. It does not provide a separate detector.
- Ring video still uses the cloud. An internet or Ring outage interrupts it.
- Ring may suppress new motion notifications while live streaming. Protect
  might hold the stream open even in motion-only recording mode. This can
  prevent later motion events from reaching Protect. Test repeated events;
  one successful recording is not sufficient.
- Starting video after motion can miss the beginning of an event. There is
  no pre-roll buffer or replay of Ring's saved clips in this implementation.
- RTSP clients reconnect after Ring ends a session; recovery depends on the
  client retrying. No continuous-recording reliability claim is made.
- HomeKit and RTSP consumers share one Ring session per enabled camera.
  Closing one consumer does not stop the others. Two-way HomeKit audio still
  uses the original plugin path and needs live coexistence testing.

## Build separately from your working installation

Use a supported Node version (see `package.json`) and the pinned pnpm version.
Do not install this GitHub workspace directly with `npm install owner/repo`.
Both the plugin and its modified workspace `ring-client-api` must be built
and kept together.

```sh
git clone --branch onvif-prototype https://github.com/Grudesky/homebridge-ring-onvif.git
cd homebridge-ring-onvif
pnpm install --frozen-lockfile
pnpm run build
pnpm run lint
pnpm --filter homebridge-ring test
```

For development, the existing `pnpm --filter homebridge-ring dev` command
loads this workspace's plugin and API sources. **Do not run it against a
storage directory used by an already-running Homebridge instance.**
See [development setup](../../.github/DEVELOPMENT.md).

For a controlled trial in an existing Homebridge installation, first back up
its configuration and pairing storage, record the installed upstream plugin
version and confirm which Node/npm installation its service uses. Then stop
that service and replace **only** the Ring plugin with a local directory
installation of this built workspace package. Run this from outside the
workspace, using that service's npm:

```sh
npm install -g /absolute/path/to/homebridge-ring-onvif/packages/homebridge-ring
```

This is a local link, not a standalone distribution: keep the checkout,
its built `lib` directories and `node_modules` in place and readable by the
Homebridge service account. If Homebridge uses a private plugin directory
rather than global npm modules, install the same local package through that
installation's supported mechanism instead; do not guess a global prefix.
Do not install a second copy of the Ring platform alongside the original.
Automatic upstream plugin updates may replace the fork.

Installing into your running service, changing network aliases, or restarting
your real Homebridge are separate, deliberate steps. The build does none
of these automatically.

## Credentials and network

Create a **separate** strong password for the camera bridge; do not use a
Ring, Apple or UniFi password. Supply at least 16 characters through an
environment variable visible to the Homebridge process, such as
`RING_ONVIF_PASSWORD`. For a macOS service, configure this in the service's
environment: setting it in an unrelated Terminal window is not sufficient.
Never commit a real secret or Homebridge configuration.

ONVIF supports HTTP Digest and WS-Security UsernameToken PasswordDigest.
RTSP and JPEG snapshots require HTTP-style Digest authentication. The
unauthenticated clock operation is available for ONVIF authentication bootstrap.
RTSP URLs do not include passwords.

**Media and HTTP are not TLS-encrypted.** Keep this on a trusted LAN or
restricted camera VLAN, allow only the Protect console and intended clients
through the host/network firewall, and never port-forward it to the internet.
Use trusted, synchronized clocks for WS-Security authentication.

Addresses must already be assigned to the host. The bridge does not add
aliases, create virtual interfaces, change firewall rules or request root.
`127.0.0.1` is supported only for isolated local protocol tests; a remote
Protect console cannot use that address.

Start with **one** camera and the Mac's existing reserved LAN address.
For a second camera, the bridge supports a separate assigned IP and/or
separate listener ports, with stable per-camera ONVIF UUID, serial and
reported software MAC. A reported MAC is **not** a distinct physical
network interface: Protect may still deduplicate devices using the actual
network MAC. Two-camera adoption on one Mac is unverified. Do not assume IP
aliases alone solve it; distinct network interfaces or a different hosting
arrangement may be needed after testing.

## Select cameras in Homebridge UI

After installing this fork, restart Homebridge once so it can publish its
camera list. Open the Ring plugin settings and click **ONVIF camera settings**.
The list shows each camera's name, location and Ring ID. Check **Also expose
... via ONVIF** only for the cameras you want to export; all other cameras
retain their existing HomeKit behavior.

Enable experimental output, set the bridge username and password environment
variable name, and fill in each selected camera's assigned server address,
listener ports and actual H.264 stream dimensions/frame rate. Ports are
suggested automatically; addresses and stream format require confirmation.
The picker does not provision network interfaces or inspect/transcode video.
Duplicate listener endpoints are rejected.

Click **Apply to configuration**, then **Save** in Homebridge UI and restart
Homebridge to activate. Applying alone does not save to disk or alter running
camera services. **Back to plugin settings** asks before discarding unapplied
changes. Existing settings and selected cameras missing from the latest list
are retained until explicitly unchecked.

The list comes from the running plugin's most recent successful Ring startup;
restart Homebridge to refresh it after adding/removing cameras or changing
accounts/locations. A missing list has an explicit error and Retry button.
No second Ring login or live video is started to populate the picker. The
local `.ring-camera-inventory.json` cache contains only camera names, IDs,
locations and its update time, not credentials or footage. Do not share it.

## JSON configuration

Add `onvif` to your existing Ring platform. Leave its existing `refreshToken`
and other settings intact. Camera IDs are the numeric Ring camera IDs, not
HomeKit UUIDs. The enabled bridge logs the selected numeric IDs and endpoints;
if an ID is not in the account's configured locations, startup fails explicitly.

Example values below are fictional; the documentation address must be
replaced with the Mac's assigned LAN address:

```json
{
  "onvif": {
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
}
```

The JSON editor remains available for advanced configuration. ONVIF camera
selection is independent of HomeKit's
`hideDeviceIds` / `onlyDeviceTypes`: only explicitly listed numeric IDs are
exported. Keep `disableLogs` off during a trial so errors are visible.

Default is **off**: omitting `onvif` or setting `enabled: false` opens no new
listeners. Non-root ports 1024-65535 are required; listener conflicts, missing
secrets, unassigned addresses and unknown camera IDs fail explicitly.

For the example above:

- ONVIF: `http://192.0.2.10:8000/onvif/device_service`
- RTSP: `rtsp://192.0.2.10:8554/stream`
- Snapshot: `http://192.0.2.10:8000/snapshot.jpg`

Optional discovery listens on UDP 3702 and joins `239.255.255.250` on the
configured interfaces. It must be reachable on the same multicast network.
Leave it off for an initial manual-adoption trial. Discovery contains device
identity and endpoint addresses, but no credentials.

## Protect trial and rollback

1. Verify the RTSP URL in a player using **TCP transport** and the bridge
   credentials. The bridge does not implement RTP-over-UDP.
2. In Protect, enable third-party cameras. Try Advanced Adoption with the
   configured address/ONVIF port, or enable bridge discovery if needed.
   Enter the bridge credentials, not Ring credentials.
3. If adoption works, verify live view, snapshot and recorded playback.
4. Configure motion recording. Trigger at least three separately cleared
   Ring motion events while Protect remains connected. Check that each
   reaches both HomeKit and Protect and produces usable footage.
5. Open/close Apple Home during a Protect recording. Disconnect and reconnect
   an RTSP client. Confirm neither consumer prematurely stops the other.
6. Test session interruption, Homebridge restart and reconnect. Only then try
   the second camera and confirm neither identity replaces the other.

If repeated motion stops arriving, do not consider this a working security
recording solution merely because live view works. Record the observed Ring
and Protect behavior before changing the architecture.

To disable the new output, set `onvif.enabled` to `false` and restart
Homebridge. To return fully to upstream, stop Homebridge and reinstall the
previously recorded published `homebridge-ring` version through the same
plugin-management mechanism. Restore configuration from your backup if needed;
do not delete pairing storage as an incidental rollback step.

## Verification commands

```sh
pnpm --filter homebridge-ring test \
  test/onvif-auth.spec.ts test/onvif-server.spec.ts \
  test/onvif-rtsp.spec.ts test/onvif-stream.spec.ts \
  test/camera-sessions.spec.ts test/onvif-transcoding.spec.ts
node .agents/skills/verify-ring/ring-ctl.ts doctor
node .agents/skills/verify-ring/ring-ctl.ts launch fake --scenario cameras-only
node .agents/skills/verify-ring/ring-ctl.ts emit motion "Cabin Yard"
node .agents/skills/verify-ring/ring-ctl.ts snapshot "Cabin Door"
node .agents/skills/verify-ring/ring-ctl.ts stop
```

Tests use fictional credentials, loopback listeners and generated video.
The FFmpeg integration test actually encodes and decodes synthetic frames
through authenticated RTSP. Fake Homebridge can verify motion and snapshots,
but its Ring backend cannot supply real WebRTC video or validate Protect.
