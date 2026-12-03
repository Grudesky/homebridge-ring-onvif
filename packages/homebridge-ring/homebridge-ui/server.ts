/* eslint-disable no-console */
import {
  HomebridgePluginUiServer,
  RequestError,
} from '@homebridge/plugin-ui-utils'

import {
  InvalidAuthResponseError,
  RingRestClient,
} from 'ring-client-api/rest-client'
import { controlCenterDisplayName, getSystemId } from '../config.ts'
import { networkInterfaces } from 'node:os'
import { readCameraInventory } from './camera-inventory.ts'

interface LoginRequest {
  email: string
  password: string
}

interface TokenRequest {
  email: string
  password: string
  code: string
}

class PluginUiServer extends HomebridgePluginUiServer {
  restClient?: RingRestClient

  constructor() {
    super()

    this.onRequest('/send-code', this.generateCode)
    this.onRequest('/token', this.generateToken)
    this.onRequest('/onvif-cameras', this.getOnvifCameras)

    this.ready()
  }

  getOnvifCameras = async () => {
    try {
      if (!this.homebridgeStoragePath) {
        throw new Error('Homebridge storage path is unavailable')
      }
      const inventory = await readCameraInventory(this.homebridgeStoragePath),
        addresses = [
          ...new Set(
            Object.values(networkInterfaces()).flatMap(
              (entries) =>
                entries
                  ?.filter(
                    (entry) => entry.family === 'IPv4' && !entry.internal,
                  )
                  .map((entry) => entry.address) || [],
            ),
          ),
        ]
      return { ...inventory, addresses }
    } catch (error: unknown) {
      console.error('Unable to load ONVIF camera settings', error)
      throw new RequestError(
        'Camera list unavailable. Start or restart Homebridge with this fork, then retry.',
        error,
      )
    }
  }

  generateCode = async ({ email, password }: LoginRequest) => {
    console.log(`Logging in with email '${email}'`)
    const storagePath = this.homebridgeStoragePath
    this.restClient = new RingRestClient({
      email,
      password,
      controlCenterDisplayName,
      systemId: storagePath ? getSystemId(storagePath) : undefined,
    })

    try {
      const { refresh_token } = await this.restClient.getCurrentAuth()

      // If we get here, 2fa was not required.  I'm not sure this is possible anymore, but it's here just in case
      return { refreshToken: refresh_token }
    } catch (e: any) {
      if (this.restClient.promptFor2fa) {
        console.log(this.restClient.promptFor2fa)
        return { codePrompt: this.restClient.promptFor2fa }
      }

      console.error(e)
      throw new RequestError(e.message, e)
    }
  }

  generateToken = async ({ email, password, code }: TokenRequest) => {
    // use the existing restClient to avoid sending a token again
    this.restClient = this.restClient || new RingRestClient({ email, password })
    console.log(`Getting token for ${email}`)

    try {
      const authResponse = await this.restClient.getAuth(code)

      return { refreshToken: authResponse.refresh_token }
    } catch (e: any) {
      if (e instanceof InvalidAuthResponseError) {
        console.error(e)
        throw new RequestError(e.message, e)
      }

      console.error('Incorrect 2fa Code')
      throw new RequestError('Please check the code and try again', e)
    }
  }
}

function startPluginUiServer() {
  return new PluginUiServer()
}

startPluginUiServer()
