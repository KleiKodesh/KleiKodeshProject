import { describe, expect, it } from 'vitest'
import { scopeCoveredBy, scopeIncludes, scopeMatcher } from './folderSearchScope'

const O = 'D:\\O', X = 'D:\\O\\X', I = 'D:\\O\\X\\I'
describe('a folder search scope', () => {
  it('a searched folder inside a skipped one is searched; a skip in it or equal to it holds', () => {
    const scope = { folders: [O, I], skipped: [X, `${I}\\no`] }
    const paths = [`${O}\\a`, `${X}\\a`, `${I}\\a`, `${I}\\no\\a`]
    expect(paths.map((p) => scopeIncludes(scope, p))).toEqual([true, false, true, false])
    expect(paths.map(scopeMatcher(scope))).toEqual([true, false, true, false])
    expect(scopeIncludes({ folders: [O, I], skipped: [I] }, `${I}\\a`)).toBe(false)
  })
  it('covers only what was read', () => {
    expect(scopeCoveredBy({ folders: [O, I], skipped: [X] }, [{ folders: [O], skipped: [X] }])).toBe(false)
    expect(scopeCoveredBy({ folders: [O, I], skipped: [X] }, [{ folders: [O], skipped: [] }])).toBe(true)
    expect(scopeCoveredBy({ folders: [O], skipped: [X] }, [{ folders: [O, I], skipped: [X] }])).toBe(true)
    expect(scopeCoveredBy({ folders: [I], skipped: [I] }, [])).toBe(true)
  })
})
