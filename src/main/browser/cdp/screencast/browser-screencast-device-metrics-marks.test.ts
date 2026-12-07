import { EventEmitter } from 'node:events'
import type { Debugger, WebContents } from 'electron'
import { afterEach, describe, expect, it } from 'vitest'
import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import {
  DESKTOP_RPC_CALLER,
  type RpcCallerIdentity
} from '../../../runtime/rpc/callers/rpc-caller-identity'
import {
  browserGuestDrive,
  releaseBrowserGuestDrive
} from '../../guest-lifecycle/prompts/browser-external-app-guest-state'
import { sendGuestViewportMetricsCommands } from '../debugger/guest-cdp-command'
import { createBrowserScreencastDeviceMetrics } from './browser-screencast-device-metrics'
import type { BrowserScreencastOptions } from './browser-screencast-stream-types'

const PAIRED_PERSON: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone-1' }
const MARKED = { agentOpened: false, cdpProxy: true }
/** A phone viewer's stream; the device metrics read only its viewport. */
const streamOptions = (): BrowserScreencastOptions => ({
  format: 'jpeg',
  quality: 70,
  maxWidth: 1170,
  maxHeight: 2532,
  everyNthFrame: 1,
  minFrameIntervalMs: 16,
  onFrame: () => true,
  holdPaint: () => () => {},
  viewportWidth: 390,
  viewportHeight: 844,
  deviceScaleFactor: 3,
  mobile: true
})

let nextId = 1200
const guests: EventEmitter[] = []

/** A page whose viewport commands record the page's mark as each one is sent. */
function makePage(): { guest: WebContents; dbg: Debugger; sent: [string, unknown][] } {
  const sent: [string, unknown][] = []
  const sendCommand = async (method: string): Promise<unknown> => {
    sent.push([method, browserGuestDrive(guest)])
    return {}
  }
  const dbg = { isAttached: () => true, sendCommand }
  const page = Object.assign(new EventEmitter(), {
    id: nextId++,
    isDestroyed: () => false,
    isCrashed: () => false,
    isOffscreen: () => false,
    debugger: dbg
  })
  guests.push(page)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the viewport path and drive marks read only these members.
  const guest = page as unknown as WebContents
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the device metrics only check attachment and send commands.
  return { guest, dbg: dbg as unknown as Debugger, sent }
}

afterEach(() => {
  for (const guest of guests.splice(0)) {
    guest.emit('destroyed')
  }
})

describe('a viewport change marks the page for whoever asked for it', () => {
  it('marks a paired device’s viewport batch as it is sent, but not the desktop’s', async () => {
    const paired = makePage()
    await runWithActiveRpcCaller(PAIRED_PERSON, () =>
      sendGuestViewportMetricsCommands(paired.guest, { width: 390 }, { width: 390 })
    )
    expect(paired.sent).toEqual([
      ['Emulation.setDeviceMetricsOverride', MARKED],
      ['Emulation.setVisibleSize', MARKED]
    ])
    const desktop = makePage()
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () =>
      sendGuestViewportMetricsCommands(desktop.guest, { width: 390 }, { width: 390 })
    )
    await sendGuestViewportMetricsCommands(desktop.guest, { width: 390 }, { width: 390 })
    expect(desktop.sent.map(([, mark]) => mark)).toEqual([null, null, null, null])
  })

  it('carries the requester to the stream’s later apply and clear, past the call that asked', async () => {
    const { guest, dbg, sent } = makePage()
    const metrics = await runWithActiveRpcCaller(PAIRED_PERSON, async () =>
      createBrowserScreencastDeviceMetrics(guest, dbg, streamOptions())
    )
    // Applied later, outside the paired device's call.
    await metrics.apply()
    releaseBrowserGuestDrive(guest)
    // A clear with a deadline, as a viewer's sizeless viewport sends it.
    await metrics.clear(Number.MAX_SAFE_INTEGER)
    expect(sent).toEqual([
      ['Emulation.setDeviceMetricsOverride', MARKED],
      ['Emulation.setVisibleSize', MARKED],
      ['Emulation.clearDeviceMetricsOverride', MARKED]
    ])
  })

  it('leaves the desktop’s viewport unmarked, and follows the latest requester', async () => {
    const options = streamOptions()
    const { guest, dbg, sent } = makePage()
    const metrics = await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, async () =>
      createBrowserScreencastDeviceMetrics(guest, dbg, options)
    )
    await metrics.apply()
    await metrics.clear(undefined, DESKTOP_RPC_CALLER)
    expect(sent.map(([, mark]) => mark)).toEqual([null, null, null])
    // A paired viewer asks for another viewport, then the desktop's own viewer leaves.
    metrics.setRequester(PAIRED_PERSON)
    options.viewportWidth = 400
    await metrics.apply()
    releaseBrowserGuestDrive(guest)
    await metrics.clear(Number.MAX_SAFE_INTEGER, DESKTOP_RPC_CALLER)
    expect(sent.slice(3)).toEqual([
      ['Emulation.setDeviceMetricsOverride', MARKED],
      ['Emulation.setVisibleSize', MARKED],
      ['Emulation.clearDeviceMetricsOverride', null]
    ])
  })
})
