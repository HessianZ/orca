import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  browserGuestDrive,
  releaseBrowserGuestDrive
} from '../../../browser/guest-lifecycle/prompts/browser-external-app-guest-state'
import { runWithActiveRpcCaller } from '../../rpc/callers/active-call'
import { DESKTOP_RPC_CALLER, type RpcCallerIdentity } from '../../rpc/callers/rpc-caller-identity'
import { TINY_JPEG_BASE64 } from './browser-screencast-binary-control-test-harness'
import type { BrowserScreencastParams } from './browser-screencast-contracts'
import { RuntimeBrowserScreencasts } from './browser-screencasts'

vi.mock('../../../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: { holdPaintForCapture: () => () => {} }
}))
vi.mock('../../../window/visibility/renderer-publication-throttle', () => ({
  rendererPublicationThrottle: { acquire: () => () => {} }
}))
vi.mock('./browser-screencast-viewer-page-events', () => ({
  watchScreencastViewerPageEvents: () => ({
    pointer: () => ({ cursor: 'default', targetUrl: '' }),
    stop: () => {}
  })
}))

const PAIRED_PERSON: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone-1' }
const MARKED = { agentOpened: false, cdpProxy: true }
const PHONE: BrowserScreencastParams = {
  format: 'jpeg',
  viewportWidth: 390,
  viewportHeight: 844,
  deviceScaleFactor: 2,
  mobile: true
}
const LAPTOP: BrowserScreencastParams = { format: 'jpeg', viewportWidth: 1280, viewportHeight: 800 }
const EMULATION = /^Emulation\.(setDeviceMetricsOverride|clearDeviceMetricsOverride)$/

let page: EventEmitter
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stream and drive marks read only the members the fake page sets.
const guest = (): Electron.WebContents => page as unknown as Electron.WebContents
afterEach(() => {
  page.emit('destroyed')
})

/** A streamed page that records its mark as each viewport command reaches it. */
function streamedPage(): {
  screencasts: RuntimeBrowserScreencasts
  viewportMarks: () => [string, unknown][]
  watch: (
    params: BrowserScreencastParams
  ) => ReturnType<RuntimeBrowserScreencasts['browserScreencast']>
} {
  const sent: [string, unknown][] = []
  let attached = false
  let sessions = 0
  const dbg = Object.assign(new EventEmitter(), {
    attach: () => {
      attached = true
    },
    detach: () => {
      attached = false
    },
    isAttached: () => attached,
    sendCommand: async (method: string): Promise<unknown> => {
      sent.push([method, browserGuestDrive(guest())])
      if (method === 'Target.getTargetInfo') {
        return { targetInfo: { targetId: 'target-1' } }
      }
      if (method === 'Target.attachToTarget') {
        return { sessionId: `lane-${++sessions}` }
      }
      return method === 'Page.captureScreenshot' ? { data: TINY_JPEG_BASE64 } : {}
    }
  })
  page = Object.assign(new EventEmitter(), {
    id: 1300,
    debugger: dbg,
    isDestroyed: () => false,
    isCrashed: () => false,
    isOffscreen: () => false,
    getType: () => 'webview',
    getZoomFactor: () => 1
  })
  const screencasts = new RuntimeBrowserScreencasts(
    { getAvailableAuthoritativeWindowId: () => null },
    {
      resolveBrowserCommandTarget: async () => ({ worktreeId: 'wt-1', browserPageId: 'page-1' }),
      resolveBrowserPageWebContents: () => ({ browserPageId: 'page-1', webContents: guest() })
    },
    {
      resolveClientHostedBrowserPage: async () => undefined,
      describeBrowserTab: () => ({
        browserPageId: 'page-1',
        index: 0,
        url: 'https://example.com',
        title: 'Example',
        active: true
      })
    }
  )
  return {
    screencasts,
    viewportMarks: () => sent.filter(([method]) => EMULATION.test(method)),
    watch: (params) => screencasts.browserScreencast(params, { sendBinary: () => true })
  }
}

describe('a screencast viewer’s viewport marks the page for whoever watches it', () => {
  it('marks a paired viewer’s viewport, its later changes and its clear on leaving', async () => {
    const { watch, viewportMarks } = streamedPage()
    const viewer = await runWithActiveRpcCaller(PAIRED_PERSON, () => watch(PHONE))
    await vi.waitFor(() => expect(viewportMarks()).toHaveLength(1))
    // The desktop user's input clears the mark; then the viewer turns the phone, outside the call
    // that started its stream.
    releaseBrowserGuestDrive(guest())
    await viewer.session.updateViewport({ ...PHONE, viewportWidth: 844, viewportHeight: 390 })
    releaseBrowserGuestDrive(guest())
    viewer.session.stop()
    await vi.waitFor(() => expect(viewportMarks()).toHaveLength(3))
    expect(viewportMarks()).toEqual([
      ['Emulation.setDeviceMetricsOverride', MARKED],
      ['Emulation.setDeviceMetricsOverride', MARKED],
      ['Emulation.clearDeviceMetricsOverride', MARKED]
    ])
  })

  it('leaves the desktop’s viewers unmarked, even after a paired viewer leaves', async () => {
    const { watch, viewportMarks } = streamedPage()
    const desktop = await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () => watch(LAPTOP))
    const paired = await runWithActiveRpcCaller(PAIRED_PERSON, () => watch(PHONE))
    expect(viewportMarks().map(([, mark]) => mark)).toEqual([null, MARKED])
    // The desktop user's input clears the mark; the desktop viewer takes the viewport back.
    releaseBrowserGuestDrive(guest())
    paired.session.stop()
    await vi.waitFor(() => expect(viewportMarks()).toHaveLength(3))
    desktop.session.stop()
    await vi.waitFor(() => expect(viewportMarks()).toHaveLength(4))
    expect(viewportMarks().slice(2)).toEqual([
      ['Emulation.setDeviceMetricsOverride', null],
      ['Emulation.clearDeviceMetricsOverride', null]
    ])
  })
})
