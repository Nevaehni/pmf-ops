// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { effectiveEngine } from '../src/renderer/src/store/aiEngines'
import { useAiEngines } from '../src/renderer/src/store/aiEngines'
import { useApp } from '../src/renderer/src/store/app'
import { useCodexChat } from '../src/renderer/src/store/codexChat'
import { emptyConversation } from '../src/renderer/src/lib/codexChatState'
import { useAiCommand } from '../src/renderer/src/store/aiCommand'
import { AiCommandBar } from '../src/renderer/src/components/terminal/AiCommandBar'
import { onPath } from '../src/main/services/aiCommand'
import type { Tab } from '../src/renderer/src/types'

// The command helper assumed Claude Code unless Settings said otherwise, so a
// person with only Codex was told "Claude Code was not found" on their first
// question, and could only change it in Settings.

describe('which engine answers', () => {
  it('is the chosen one when it is installed, else one that is', () => {
    expect(effectiveEngine(undefined, { claude: false, codex: true })).toBe('codex')
    expect(effectiveEngine('claude', { claude: false, codex: true })).toBe('codex')
    expect(effectiveEngine('codex', { claude: true, codex: true })).toBe('codex')
    expect(effectiveEngine(undefined, { claude: true, codex: true })).toBe('claude')
  })
  it('keeps the choice while nothing is known, or nothing is installed', () => {
    expect(effectiveEngine('codex', null)).toBe('codex')
    expect(effectiveEngine('codex', { claude: false, codex: false })).toBe('codex')
    expect(effectiveEngine(undefined, null)).toBe('claude')
  })
})

describe('finding a CLI on the PATH', () => {
  const dir = mkdtempSync(join(tmpdir(), 'engines-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'codex'), '#!/bin/sh\n')
  chmodSync(join(bin, 'codex'), 0o755)
  writeFileSync(join(bin, 'claude'), 'not executable')
  chmodSync(join(bin, 'claude'), 0o644)
  writeFileSync(join(bin, 'claude.cmd'), '@echo off')

  it('finds an executable file, and not a directory or a plain file', () => {
    expect(onPath('codex', `/nowhere:${bin}`, 'linux')).toBe(true)
    expect(onPath('bin', dir, 'linux')).toBe(false)
    expect(onPath('missing', bin, 'linux')).toBe(false)
  })
  it('on Windows, needs one of PATHEXT’s extensions', () => {
    expect(onPath('claude', bin, 'win32', '.EXE;.CMD')).toBe(true)
    expect(onPath('codex', bin, 'win32', '.EXE;.CMD')).toBe(false)
  })
})

describe('the AI command bar', () => {
  const tab = { id: 'tab-1', kind: 'local', title: 'Local' } as unknown as Tab
  beforeEach(() => {
    useAiEngines.setState({ installed: null, checking: false })
    useApp.getState().setSettings({ aiCommandEngine: undefined, aiCommandChoice: {} })
    useAiCommand.getState().show()
  })

  it('takes the keyboard and, with only Claude Code here, asks it one-shot with the model chosen', async () => {
    const suggest = vi.fn().mockResolvedValue({ ok: true, command: 'ls' })
    stubBridge({
      aiCommand: {
        engines: vi.fn().mockResolvedValue({ claude: true, codex: false }),
        models: vi.fn().mockResolvedValue({ ok: true, models: [{ id: 'sonnet-x', name: 'Sonnet X', efforts: ['low', 'high'] }] }),
        suggest
      }
    })
    render(<AiCommandBar tab={tab} />)
    expect(document.activeElement).toBe(screen.getByPlaceholderText(/Describe the command/))
    const engine = (await screen.findByRole('combobox', { name: /Which of your own AI tools/ })) as HTMLSelectElement
    await waitFor(() => expect(engine.value).toBe('claude'))
    expect([...engine.options].map((o) => o.value)).toEqual(['claude'])
    await waitFor(() => expect(screen.getByRole('option', { name: 'Sonnet X' })).toBeTruthy())
    // Chat mode and improve-prompt are Codex's.
    expect((screen.getByRole('radio', { name: /Chat/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Improve prompt' }) as HTMLButtonElement).disabled).toBe(true)

    await userEvent.selectOptions(screen.getByRole('combobox', { name: /Model/ }), 'sonnet-x')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /effort/i }), 'high')
    await userEvent.type(screen.getByPlaceholderText(/Describe the command/), 'list files{Enter}')
    await waitFor(() => expect(suggest).toHaveBeenCalled())
    expect(suggest.mock.calls[0][0]).toMatchObject({ engine: 'claude', model: 'sonnet-x', effort: 'high', request: 'list files' })
  })

  it('with Codex here, asks the read-only Codex with the terminal it came from, and inserts on Enter', async () => {
    const suggest = vi.fn()
    const command = vi.fn().mockResolvedValue({ ok: true, command: 'ls -la', explanation: 'Lists files.' })
    stubBridge({
      aiCommand: { engines: vi.fn().mockResolvedValue({ claude: true, codex: true }), models: vi.fn().mockResolvedValue({ ok: true, models: [] }), suggest },
      codexHelper: { start: vi.fn().mockResolvedValue({ state: 'ready' }), command }
    })
    render(<AiCommandBar tab={tab} />)
    await waitFor(() => expect((screen.getByRole('radio', { name: /Chat/ }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.queryByRole('combobox', { name: /Which of your own AI tools/ })).toBeNull()
    expect(screen.getByText(/never runs anything itself/)).toBeTruthy()
    // A local terminal has no server for improve-prompt to read.
    expect((screen.getByRole('button', { name: 'Improve prompt' }) as HTMLButtonElement).disabled).toBe(true)

    await userEvent.type(screen.getByPlaceholderText(/Describe the command/), 'list files{Enter}')
    await screen.findByText('ls -la')
    expect(screen.getByText('Lists files.')).toBeTruthy()
    expect(suggest).not.toHaveBeenCalled()
    expect(command.mock.calls[0][0]).toMatchObject({ request: 'list files', improve: false })
    expect(command.mock.calls[0][0].context).toMatchObject({ local: true })
  })

  it('in Chat mode, starts a Chat conversation with where it was asked from, and opens it in Chat', async () => {
    const send = vi.fn(async () => {
      useCodexChat.setState({ conversation: { ...emptyConversation('th-9') } })
      return true
    })
    const newChat = vi.fn()
    const rename = vi.fn(async () => {})
    useCodexChat.setState({ status: { state: 'ready', sessionId: 's' }, send, newChat, rename, init: vi.fn(async () => {}) } as never)
    stubBridge({
      aiCommand: { engines: vi.fn().mockResolvedValue({ claude: false, codex: true }), models: vi.fn().mockResolvedValue({ ok: true, models: [] }), suggest: vi.fn() },
      codexHelper: { start: vi.fn().mockResolvedValue({ state: 'ready' }), command: vi.fn() }
    })
    render(<AiCommandBar tab={tab} />)
    const chat = await screen.findByRole('radio', { name: /Chat/ })
    await waitFor(() => expect((chat as HTMLButtonElement).disabled).toBe(false))
    await userEvent.click(chat)
    expect(screen.getByText(/saved in the Chat tab/)).toBeTruthy()
    await userEvent.type(screen.getByPlaceholderText(/Ask Codex/), 'why is the disk full{Enter}')
    await waitFor(() => expect(send).toHaveBeenCalled())
    expect(newChat).toHaveBeenCalled()
    const [body] = send.mock.calls[0] as unknown as [string]
    // The question first, so the Chat's list shows it; where it came from after.
    expect(body).toMatch(/^why is the disk full\n\n\(Asked from a terminal on the user's own computer/)
    await waitFor(() => expect(rename).toHaveBeenCalledWith('th-9', 'why is the disk full'))
    await userEvent.click(await screen.findByRole('button', { name: /Open in Chat/ }))
    expect(useApp.getState().activity).toBe('chat')
    expect(useAiCommand.getState().open).toBe(false)
    useAiCommand.getState().setMode('command')
  })

  it('says so when neither CLI is installed, instead of failing on the question', async () => {
    const suggest = vi.fn()
    stubBridge({ aiCommand: { engines: vi.fn().mockResolvedValue({ claude: false, codex: false }), models: vi.fn().mockResolvedValue({ ok: true, models: [] }), suggest } })
    render(<AiCommandBar tab={tab} />)
    await screen.findByText(/Neither Claude Code nor Codex was found/)
    await userEvent.type(screen.getByPlaceholderText(/Describe the command/), 'list files{Enter}')
    expect(suggest).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Check again/ })).toBeTruthy()
  })
})
