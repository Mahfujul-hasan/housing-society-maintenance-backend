/** The four brand palettes offered in Settings → Appearance (see frontend plan §Theming). */
export const THEME_PALETTES = ['navy-teal', 'forest-sage', 'charcoal-emerald', 'brown-orange', 'premium-emerald', 'sea-salt']
export const THEME_MODES = ['light', 'dark', 'system']
export const LANGUAGES = ['en', 'bn']

export const DEFAULT_PREFERENCES = {
  palette: 'navy-teal',
  mode: 'system',
  language: 'en',
  density: 'comfortable',
  notifications: { inApp: true, email: false, push: false },
}
