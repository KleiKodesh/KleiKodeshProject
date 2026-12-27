import { describe, expect, it } from 'vitest'
import { oneSaveAtATime } from './oneSaveAtATime'

describe('one save of a file at a time (VS Code: textFileEditorModel.ts doSave)', () => {
  /** A file whose saves the test ends: written or not, and with what changed meanwhile. */
  function file() {
    const one = { isDirty: true, saves: 0, end: (_isSaved: boolean, _isDirty = !_isSaved) => {} }
    const save = oneSaveAtATime(() => one.isDirty, () => new Promise((done) => {
      one.saves++
      one.end = (isSaved, isDirty = !isSaved) => { one.isDirty = isDirty; done(isSaved) }
    }))
    return { one, save }
  }
  const over = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

  it('a second one joins the first', async () => {
    const { one, save } = file()
    const saved = [save(), save(), save()]
    one.end(true)
    expect([await Promise.all(saved), one.saves]).toEqual([[true, true, true], 1])
  })
  it('what changed meanwhile is saved after it, once for all who asked', async () => {
    const { one, save } = file()
    const first = save(), second = save(), third = save()
    one.end(true, true)
    expect(await first).toBe(true)
    await over()
    expect(one.saves).toBe(2)
    one.end(true)
    expect([await second, await third, one.saves]).toEqual([true, true, 2])
  })
  it('a failed one failed for all who asked, and the next is a new one', async () => {
    const { one, save } = file()
    const saved = [save(), save()]
    one.end(false)
    expect([await Promise.all(saved), one.saves]).toEqual([[false, false], 1])
    void save()
    expect(one.saves).toBe(2)
  })
})
