export type ThemeMode = 'light' | 'dark';

export interface ThemeTokens {
  readonly colors: {
    readonly background: string;
    readonly backgroundSoft: string;
    readonly surface: string;
    readonly surfaceRaised: string;
    readonly surfaceMuted: string;
    readonly text: string;
    readonly textSoft: string;
    readonly textFaint: string;
    readonly border: string;
    readonly borderStrong: string;
    readonly sidebar: string;
    readonly sidebarSoft: string;
    readonly sidebarText: string;
    readonly sidebarMuted: string;
    readonly accent: string;
    readonly accentStrong: string;
    readonly accentSoft: string;
    readonly accentBlue: string;
    readonly success: string;
    readonly successBackground: string;
    readonly warning: string;
    readonly warningBackground: string;
    readonly danger: string;
    readonly dangerBackground: string;
  };
  readonly radius: {
    readonly small: string;
    readonly medium: string;
    readonly large: string;
    readonly extraLarge: string;
  };
  readonly shadows: {
    readonly small: string;
    readonly card: string;
    readonly popover: string;
  };
}

export const lightTheme = {
  colors: {
    background: '#f4f5fb',
    backgroundSoft: '#f8f8fd',
    surface: '#ffffff',
    surfaceRaised: '#ffffff',
    surfaceMuted: '#f8f8fc',
    text: '#17192d',
    textSoft: '#656a82',
    textFaint: '#62677b',
    border: '#ececf4',
    borderStrong: '#dedfed',
    sidebar: '#111329',
    sidebarSoft: '#1a1c3b',
    sidebarText: '#d7d9ec',
    sidebarMuted: '#888cae',
    accent: '#7757ee',
    accentStrong: '#6944e5',
    accentSoft: '#f0ebff',
    accentBlue: '#5e9cf7',
    success: '#0b7957',
    successBackground: '#e6f7f1',
    warning: '#8f5200',
    warningBackground: '#fff4df',
    danger: '#b83d5a',
    dangerBackground: '#fff0f2',
  },
  radius: { small: '10px', medium: '15px', large: '20px', extraLarge: '25px' },
  shadows: {
    small: '0 2px 8px rgba(35, 33, 80, .035), 0 1px 2px rgba(35, 33, 80, .035)',
    card: '0 8px 28px rgba(37, 34, 88, .045), 0 1px 3px rgba(37, 34, 88, .035)',
    popover: '0 18px 55px rgba(17, 19, 41, .18), 0 2px 8px rgba(17, 19, 41, .08)',
  },
} as const satisfies ThemeTokens;

export const darkTheme = {
  colors: {
    background: '#101224',
    backgroundSoft: '#15172b',
    surface: '#191c32',
    surfaceRaised: '#1d2038',
    surfaceMuted: '#20233b',
    text: '#f2f3ff',
    textSoft: '#b0b5d1',
    textFaint: '#a1a6c0',
    border: '#2b2e49',
    borderStrong: '#3a3d5b',
    sidebar: '#111329',
    sidebarSoft: '#1a1c3b',
    sidebarText: '#d7d9ec',
    sidebarMuted: '#888cae',
    accent: '#a18aff',
    accentStrong: '#8c6fff',
    accentSoft: '#302951',
    accentBlue: '#74b5ff',
    success: '#55cba1',
    successBackground: '#17392f',
    warning: '#e4b46b',
    warningBackground: '#40321e',
    danger: '#f08da0',
    dangerBackground: '#422630',
  },
  radius: { small: '10px', medium: '15px', large: '20px', extraLarge: '25px' },
  shadows: {
    small: '0 2px 8px rgba(0, 0, 0, .14)',
    card: '0 8px 28px rgba(0, 0, 0, .17)',
    popover: '0 18px 55px rgba(0, 0, 0, .42)',
  },
} as const satisfies ThemeTokens;

export function getThemeTokens(mode: ThemeMode): ThemeTokens {
  return mode === 'dark' ? darkTheme : lightTheme;
}

/** Convert the typed theme contract into CSS custom properties for a UI host. */
export function toCssVariables(theme: ThemeTokens): Readonly<Record<string, string>> {
  const { colors, radius, shadows } = theme;
  return Object.freeze({
    '--bg': colors.background,
    '--bg-soft': colors.backgroundSoft,
    '--surface': colors.surface,
    '--surface-raised': colors.surfaceRaised,
    '--surface-muted': colors.surfaceMuted,
    '--text': colors.text,
    '--text-soft': colors.textSoft,
    '--text-faint': colors.textFaint,
    '--line': colors.border,
    '--line-strong': colors.borderStrong,
    '--sidebar': colors.sidebar,
    '--sidebar-soft': colors.sidebarSoft,
    '--sidebar-text': colors.sidebarText,
    '--sidebar-muted': colors.sidebarMuted,
    '--accent': colors.accent,
    '--accent-strong': colors.accentStrong,
    '--accent-soft': colors.accentSoft,
    '--accent-blue': colors.accentBlue,
    '--success': colors.success,
    '--success-bg': colors.successBackground,
    '--warning': colors.warning,
    '--warning-bg': colors.warningBackground,
    '--danger': colors.danger,
    '--danger-bg': colors.dangerBackground,
    '--radius-sm': radius.small,
    '--radius-md': radius.medium,
    '--radius-lg': radius.large,
    '--radius-xl': radius.extraLarge,
    '--shadow-sm': shadows.small,
    '--shadow-card': shadows.card,
    '--shadow-pop': shadows.popover,
  });
}
