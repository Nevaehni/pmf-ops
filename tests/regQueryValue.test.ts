import { describe, expect, it } from 'vitest'
import { parseRegValue } from '../src/main/services/vpn/binaries'

// Reported: "Looked in (value not set)\bin\openvpn.exe". A registry key with
// no default value was read as an install directory named "(value not set)".

const out = (value: string, name = '(Default)'): string =>
  `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\OpenVPN\r\n    ${name}    REG_SZ    ${value}\r\n\r\n`

describe('reading one registry value', () => {
  it('returns the value that is there', () => {
    expect(parseRegValue(out('C:\\Program Files\\OpenVPN'))).toBe('C:\\Program Files\\OpenVPN')
    expect(parseRegValue(out('C:\\x\\openvpn.exe', 'exe_path'))).toBe('C:\\x\\openvpn.exe')
  })

  it('treats an unset default value as no value, in any language', () => {
    expect(parseRegValue(out('(value not set)'))).toBeUndefined()
    expect(parseRegValue(out('(waarde niet ingesteld)'))).toBeUndefined()
  })

  it('returns nothing for an answer with no value line', () => {
    expect(parseRegValue('\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\OpenVPN\r\n')).toBeUndefined()
  })
})
