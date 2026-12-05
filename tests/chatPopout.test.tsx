// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { CHAT_FRAME, useChatPopout } from '../src/renderer/src/store/chatPopout'
import { ChatWindow, ChatPoppedOut } from '../src/renderer/src/components/chat/ChatWindow'
import { useApp } from '../src/renderer/src/store/app'

/** A stand-in for the window `window.open` returns: a real document, and the calls the store makes. */
function fakeWindow(): Window & { closeSpy: ReturnType<typeof vi.fn>; focusSpy: ReturnType<typeof vi.fn> } {
  const doc = document.implementation.createHTMLDocument('')
  const listeners: Record<string, Array<() => void>> = {}
  const closeSpy = vi.fn()
  const focusSpy = vi.fn()
  const win = {
    document: doc,
    closed: false,
    outerWidth: 600,
    outerHeight: 800,
    addEventListener: (type: string, fn: () => void) => void (listeners[type] ??= []).push(fn),
    close: () => {
      closeSpy()
      win.closed = true
      for (const fn of listeners.pagehide ?? []) fn()
    },
    focus: focusSpy,
    closeSpy,
    focusSpy
  }
  return win as unknown as Window & { closeSpy: typeof closeSpy; focusSpy: typeof focusSpy }
}

afterEach(() => {
  useChatPopout.setState({ win: null })
  vi.restoreAllMocks()
})

describe('the Chat popped out into its own window', () => {
  it('opens one window, renders the chat into it, and focuses it rather than opening a second', () => {
    const popout = vi.fn()
    stubBridge({ popout: { setOnTop: popout } })
    const win = fakeWindow()
    const open = vi.spyOn(window, 'open').mockReturnValue(win)

    act(() => useChatPopout.getState().popOut())
    expect(open).toHaveBeenCalledWith('about:blank', CHAT_FRAME, expect.any(String))
    expect(win.document.body.className).toContain('popout-chat')

    render(
      <ChatWindow win={win}>
        <div>the conversation</div>
      </ChatWindow>
    )
    expect(win.document.getElementById('pmf-popout-chat')?.textContent).toBe('the conversation')

    // Pin: kept above other windows, through main, by its frame name.
    // Clicked natively: the window's document has no `defaultView` for
    // testing-library to build an event in, and React listens on the portal.
    const pin = win.document.querySelector<HTMLButtonElement>('#pmf-popout-bar button[aria-pressed]')
    act(() => pin?.click())
    expect(popout).toHaveBeenCalledWith(CHAT_FRAME, true)

    act(() => useChatPopout.getState().popOut())
    expect(open).toHaveBeenCalledTimes(1)
    expect(win.focusSpy).toHaveBeenCalled()
  })

  it('puts it back: closes the window and shows the Chat page again', () => {
    stubBridge({})
    const win = fakeWindow()
    vi.spyOn(window, 'open').mockReturnValue(win)
    act(() => useChatPopout.getState().popOut())
    useApp.getState().setActivity('connections')

    const page = render(<ChatPoppedOut />)
    fireEvent.click(page.getByRole('button', { name: 'Put back' }))

    expect(win.closeSpy).toHaveBeenCalled()
    expect(useChatPopout.getState().win).toBeNull()
    expect(useApp.getState().activity).toBe('chat')
  })

  it('forgets the window when it is closed with its own X', () => {
    stubBridge({})
    const win = fakeWindow()
    vi.spyOn(window, 'open').mockReturnValue(win)
    act(() => useChatPopout.getState().popOut())
    act(() => win.close())
    expect(useChatPopout.getState().win).toBeNull()
  })
})
