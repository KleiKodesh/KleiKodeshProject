import { inject, provide, type InjectionKey } from 'vue'

/**
 * The settings page draws its rows Edge-style: hints as grey description text under the
 * label, yes/no choices as an on/off switch. The same row components also render in the
 * setup wizard, which keeps its own look - so the page opts in here instead of the
 * components changing everywhere.
 */
const KEY: InjectionKey<boolean> = Symbol('settingsCardStyle')

export function provideSettingsCardStyle(): void {
  provide(KEY, true)
}

export function useSettingsCardStyle(): boolean {
  return inject(KEY, false)
}
