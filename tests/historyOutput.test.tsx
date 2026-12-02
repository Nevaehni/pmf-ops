// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { HighlightedOutput, highlightLine, outputLanguage } from '../src/renderer/src/lib/outputHighlight'
import { capOutput, MAX_OUTPUT_LINES } from '../src/shared/commandHistory'
import { isBarePrompt } from '../src/renderer/src/lib/commandCapture'

describe('command output in History', () => {
  it('highlights the shapes worth finding, and never builds HTML from the text', () => {
    const { container } = render(<HighlightedOutput text={'Error: cannot open /etc/app.conf at 10.0.0.4:22\n<img src=x onerror=alert(1)>'} />)
    expect(container.querySelector('.hl-err')?.textContent).toBe('Error')
    expect(container.querySelector('.hl-path')?.textContent).toBe('/etc/app.conf')
    expect(container.querySelector('.hl-ip')?.textContent).toBe('10.0.0.4:22')
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('keeps plain text as it is', () => {
    expect(highlightLine('hello world').join('')).toBe('hello world')
  })

  it('opens JSON, YAML and XML with the editor, and everything else as text', () => {
    expect(outputLanguage('{"a": 1}')).toBe('json')
    expect(outputLanguage('a: 1\nb: 2\nc: 3')).toBe('yaml')
    expect(outputLanguage('<config><a/></config>')).toBe('xml')
    expect(outputLanguage('total 12\ndrwxr-xr-x 2 root root')).toBe('text')
  })

  it('caps output and says how much was left out', () => {
    const many = Array.from({ length: MAX_OUTPUT_LINES + 5 }, (_, i) => `line ${i}`).join('\n')
    const kept = capOutput(many)
    expect(kept.split('\n')).toHaveLength(MAX_OUTPUT_LINES + 1)
    expect(kept).toMatch(/5 more lines not kept/)
  })

  it('knows a bare prompt from a line of output', () => {
    expect(isBarePrompt('ada@web:~$ ')).toBe(true)
    expect(isBarePrompt('[root@db ~]#')).toBe(true)
    expect(isBarePrompt('ada@web:~$ ls')).toBe(false)
    expect(isBarePrompt('total 12')).toBe(false)
  })
})
