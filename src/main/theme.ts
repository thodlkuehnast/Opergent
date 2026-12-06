// Light or dark colors: those of the system, or the ones chosen in the
// Settings. Electron tells the page through prefers-color-scheme, so the
// styles of the page, the scroll bars and the fields follow at once.

import { nativeTheme, type BrowserWindow } from 'electron'
import type { ThemeChoice } from '../shared/types'

/** The background of the window before the page shows, as --bg in styles.css. */
const BACKGROUND = { light: '#f5f6f8', dark: '#14171c' }

/** The background of the window for the colors in use now. */
export function windowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light
}

/** Uses the chosen colors, in the window too when there is one. */
export function applyTheme(theme: ThemeChoice, window?: BrowserWindow | null): void {
  nativeTheme.themeSource = theme
  if (window && !window.isDestroyed()) window.setBackgroundColor(windowBackground())
}
