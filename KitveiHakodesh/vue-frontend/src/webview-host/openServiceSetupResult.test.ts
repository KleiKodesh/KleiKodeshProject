import { describe, expect, it } from 'vitest'
import { openServiceSetupFailure } from './openServiceSetupResult'

function hostRejection(code: string, detail: string): Error {
  // As JsBridge.cs builds it for a reply with an `error` field.
  const err = new Error(code) as Error & { detail?: string }
  err.detail = detail
  return err
}

describe('openServiceSetupFailure', () => {
  it('keeps the host code and detail from the bridge rejection', () => {
    for (const code of ['SetupMissing', 'SetupAlreadyOpen', 'SetupDeclined', 'SetupFailed']) {
      const result = openServiceSetupFailure(hostRejection(code, 'path X'))
      expect(result).toEqual({ ok: false, error: code, detail: 'path X' })
    }
  })

  it('maps anything else to SetupFailed with the error text', () => {
    const result = openServiceSetupFailure(new Error('bridge not available'))
    expect(result.ok).toBe(false)
    expect(result.error).toBe('SetupFailed')
    expect(result.detail).toContain('bridge not available')
  })
  it('handles a rejection without detail and non-Error throws', () => {
    expect(openServiceSetupFailure(new Error('SetupMissing')).error).toBe('SetupMissing')
    expect(openServiceSetupFailure(null)).toEqual({ ok: false, error: 'SetupFailed', detail: 'null' })
    expect(openServiceSetupFailure('boom')).toEqual({ ok: false, error: 'SetupFailed', detail: 'boom' })
  })
})
