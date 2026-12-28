import { CLEAN_TEXT } from './hebrewTextProcessing'
import { PUNCTUATION_PRESETS } from './punctuationModes'

export interface CopyCleanChoices {
  copyStripNikkud: boolean
  copyStripTeamim: boolean
  copyStripModernPunctuation: boolean
}

/**
 * The clean-text flags of a copy (0 = copy as-is). Modern punctuation always brings the dibbur
 * hamatchil dash with it - the classic style has no dash after a dibbur hamatchil.
 */
export function copyCleanFlagsOf(choices: CopyCleanChoices): number {
  return (choices.copyStripNikkud ? CLEAN_TEXT.NIKKUD : 0) |
    (choices.copyStripTeamim ? CLEAN_TEXT.TEAMIM : 0) |
    (choices.copyStripModernPunctuation ? CLEAN_TEXT.DIBBUR_HAMATCHIL_DASH | PUNCTUATION_PRESETS.find((p) => p.key === 'classic')!.value : 0)
}
