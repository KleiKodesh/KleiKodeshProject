import { inject, type InjectionKey } from 'vue'

/** Provided (true) by the notebooks catalog: its books are notebooks and show the notebook icon. */
export const CATALOG_BOOKS_AS_NOTEBOOKS: InjectionKey<boolean> = Symbol('catalogBooksAsNotebooks')

export const useCatalogBooksAsNotebooks = () => inject(CATALOG_BOOKS_AS_NOTEBOOKS, false)
