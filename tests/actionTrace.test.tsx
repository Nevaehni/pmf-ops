// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import './setup/renderer'
import { describeTarget, isSecretField } from '../src/renderer/src/lib/actionTrace'

// A recording says what was typed, so that a report needs no description. It
// must never say what was typed into a password, a token or a terminal.

const el = (html: string): Element => {
  document.body.innerHTML = html
  return document.body.querySelector('[data-t]') as Element
}

describe('isSecretField', () => {
  it.each([
    ['a password input', '<input data-t type="password">'],
    ['a field named for a token', '<input data-t name="apiToken">'],
    ['a field labelled passphrase', '<label for="p">Key passphrase</label><input data-t id="p">'],
    ['a field inside a label saying secret', '<label>Client secret <input data-t></label>'],
    ['a one-time code', '<input data-t autocomplete="one-time-code" placeholder="OTP">'],
    ['anything under data-sensitive', '<div data-sensitive><textarea data-t></textarea></div>'],
    ['a terminal', '<div class="xterm"><textarea data-t></textarea></div>'],
    ['a rich editor', '<div data-t contenteditable="true"></div>']
  ])('hides %s', (_, html) => {
    const target = el(html)
    if (target.getAttribute('contenteditable')) Object.defineProperty(target, 'isContentEditable', { value: true })
    expect(isSecretField(target)).toBe(true)
  })

  it.each([
    ['a host field', '<label for="h">Host</label><input data-t id="h">'],
    ['a search box', '<input data-t placeholder="Search servers">'],
    ['the chat composer', '<textarea data-t aria-label="Message"></textarea>']
  ])('records %s', (_, html) => {
    expect(isSecretField(el(html))).toBe(false)
  })
})

describe('describeTarget', () => {
  it('names a control by what the person reads on it', () => {
    expect(describeTarget(el('<button data-t>Connect</button>'))).toBe('button "Connect"')
    expect(describeTarget(el('<button aria-label="Close"><svg data-t></svg></button>'))).toBe('button "Close"')
    expect(describeTarget(el('<label for="h">Host</label><input data-t id="h">'))).toBe('field "Host"')
    expect(describeTarget(el('<div class="xterm"><span data-t>$</span></div>'))).toBe('terminal')
  })
})
