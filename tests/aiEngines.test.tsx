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

  it('takes the keyboard, and offers only the CLIs this computer has, defaulting to one of them', async () => {
    const suggest = vi.fn().mockResolvedValue({ ok: true, command: 'ls' })
    stubBridge({
      aiCommand: {
        engines: vi.fn().mockResolvedValue({ claude: false, codex: true }),
        models: vi.fn().mockResolvedValue({ ok: true, models: [{ id: 'gpt-x', name: 'GPT X', efforts: ['low', 'high'] }] }),
        suggest
      }
    })
    render(<AiCommandBar tab={tab} server={undefined} />)
    expect(document.activeElement).toBe(screen.getByPlaceholderText(/Describe the command/))
    const engine = (await screen.findByRole('combobox', { name: /Which of your own AI tools/ })) as HTMLSelectElement
    await waitFor(() => expect(engine.value).toBe('codex'))
    expect([...engine.options].map((o) => o.value)).toEqual(['codex'])
    await waitFor(() => expect(screen.getByRole('option', { name: 'GPT X' })).toBeTruthy())

    await userEvent.selectOptions(screen.getByRole('combobox', { name: /Model/ }), 'gpt-x')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /effort/i }), 'high')
    await userEvent.type(screen.getByPlaceholderText(/Describe the command/), 'list files{Enter}')
    await waitFor(() => expect(suggest).toHaveBeenCalled())
    expect(suggest.mock.calls[0][0]).toMatchObject({ engine: 'codex', model: 'gpt-x', effort: 'high', request: 'list files' })
  })

  it('says so when neither CLI is installed, instead of failing on the question', async () => {
    const suggest = vi.fn()
    stubBridge({ aiCommand: { engines: vi.fn().mockResolvedValue({ claude: false, codex: false }), models: vi.fn().mockResolvedValue({ ok: true, models: [] }), suggest } })
    render(<AiCommandBar tab={tab} server={undefined} />)
    await screen.findByText(/Neither Claude Code nor Codex was found/)
    await userEvent.type(screen.getByPlaceholderText(/Describe the command/), 'list files{Enter}')
    expect(suggest).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Check again/ })).toBeTruthy()
  })
})
