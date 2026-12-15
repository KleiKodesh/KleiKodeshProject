import { inject, provide, type InjectionKey, type Ref } from 'vue'

/** Saving a .docx of the user's own files, as Word: by hand (the ribbon's File menu, Ctrl+S) or with the ribbon's AutoSave switch on. */
export interface FastDocViewFileSaving {
  /** Edits not in the file yet. */
  unsaved: Readonly<Ref<boolean>>
  save(): void
  saveAs(): void
  autoSave: Readonly<Ref<boolean>>
  setAutoSave(on: boolean): void
}
const FILE_SAVING: InjectionKey<FastDocViewFileSaving> = Symbol('fastDocViewFileSaving')
export const provideFileSaving = (saving: FastDocViewFileSaving) => provide(FILE_SAVING, saving)
/** Null in a notebook (the app's own file: always saved by itself) and in a file only read. */
export const useFileSaving = (): FastDocViewFileSaving | null => inject(FILE_SAVING, null)
