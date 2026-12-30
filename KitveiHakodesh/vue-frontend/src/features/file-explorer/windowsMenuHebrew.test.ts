import { expect, it } from 'vitest'
import { hebrewLabel } from './windowsMenuHebrew'

const of = (label: string, verb = '') => hebrewLabel({ label, verb })
it('by the command, whatever language Windows is in; by the English text; with a program\'s name', () => {
  expect(of('Eigenschaften', 'properties')).toBe('מאפיינים')
  expect(of('Send to')).toBe('שליחה אל')
  expect(of('Create new library...')).toBe('יצירת ספרייה חדשה...')
  expect(of('Open with Code', 'VSCode')).toBe('פתיחה באמצעות Code')
  expect(of('Scan with Malwarebytes')).toBe('סריקה באמצעות Malwarebytes')
})
it('what is not known, or is in Hebrew already, stays', () => {
  expect(of('File Converter')).toBe('File Converter')
  expect(of('העתק', 'copy')).toBe('העתק')
})
