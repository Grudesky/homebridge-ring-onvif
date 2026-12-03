# Homebridge Ring ONVIF

Experimental fork of [dgreif/ring](https://github.com/dgreif/ring) adding an
**opt-in ONVIF/RTSP output alongside HomeKit**, using the same authenticated
Ring client. No Homebridge core changes, Docker or Linux VM are required.

The initial implementation provides authenticated, video-only H.264 RTSP,
ONVIF camera information, snapshots, optional discovery and PullPoint motion
events. HomeKit and RTSP consumers share a reference-counted Ring video session.
The output is disabled by default.

**Not yet verified with physical Ring cameras or UniFi Protect.** Protocol tests
and synthetic video decoding are not evidence of successful Protect adoption,
reliable motion recording, two-camera identity handling or 4K support.
This fork is not an official Ring/Ubiquiti integration or a separately
Homebridge-verified plugin. Ring cloud access remains necessary.

See the [setup, installation and limitations](packages/homebridge-ring/ONVIF.md)
before using this experimental output. Do not install the GitHub repository
directly through npm: it is a workspace and includes a modified API dependency.

For an independent process alongside an unchanged Homebridge installation, see
the [standalone trial and resource experiment](packages/homebridge-ring/STANDALONE.md).
It uses its own Ring credentials and sessions; it does not piggyback on Homebridge.

## Upstream Ring project

This repo contains unofficial packages to enable interaction and automation with the majority of [Ring](https://ring.com/) products

## Troubleshooting Issues

If you are having issues, please look for related articles in the [wiki](https://github.com/dgreif/ring/wiki) and search existing [Issues](https://github.com/dgreif/ring/issues) before opening a new Issue/Discussion

## `ring-client-api`

The [ring-client-api](./packages/ring-client-api/) is a TypeScript package designed to be used by developers to create your own apps/programs which interact with Rings api

## `homebridge-ring`

[homebridge-ring](./packages/homebridge-ring/) allows users to easily integrate Ring products into Apple HomeKit via [homebridge](https://homebridge.io/)

## Examples

See the [examples directory](./packages/examples/) for examples using the `ring-client-api`. For a full project example, see https://github.com/dgreif/ring-client-example

## Credits

I'd like to give a big thanks to a number developers who have put a lot of hard work into analyzing the
Ring api and building similar libraries which were extremely valuable in my creation of this project. Thank you all
for your hard work!

- @davglass - https://github.com/davglass/doorbot - The original node project that proved we can interact with Ring's api
- @jimhigson - https://github.com/jimhigson/ring-api - A promisified api for Ring's original line of products
- @tchellomello - https://github.com/tchellomello/python-ring-doorbell - A python api which is widely used for Ring integrations
- @mrose17 - https://github.com/homespun/homebridge-platform-ring-video-doorbell - The original Ring camera homebridge plugin
- @codahq - Thanks for all your help debugging the Ring api
- @joeyberkovitz - Great discovery work on the Ring Alarm websockets api
