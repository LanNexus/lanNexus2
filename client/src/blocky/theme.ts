import type * as Blockly from 'blockly';

const getCssVar = (name: string, fallback: string): string => {
    if (typeof document === 'undefined') {
        return fallback;
    }

    const styles = getComputedStyle(document.documentElement);
    const tokens: Record<string, string> = {
        '--primary': '--color-primary',
        '--primary-foreground': '--color-primary-content',
        '--secondary': '--color-secondary',
        '--accent': '--color-accent',
        '--destructive': '--color-error',
        '--background': '--color-base-100',
        '--card': '--color-base-200',
        '--popover': '--color-base-200',
        '--foreground': '--color-base-content',
        '--ring': '--color-primary',
        '--muted': '--color-base-300',
    };
    const token = tokens[name];
    const appValue = token ? styles.getPropertyValue(token).trim() : '';
    if (appValue) return appValue;
    const value = styles.getPropertyValue(name)
        .trim();

    return value || fallback;
};

const normalizeColor = (value: string, fallback: string): string => {
    if (typeof document === 'undefined') {
        return fallback;
    }

    const swatch = document.createElement('span');
    swatch.style.color = value || fallback;
    document.body.appendChild(swatch);
    const resolved = getComputedStyle(swatch).color;
    document.body.removeChild(swatch);

    // Modern browsers may retain oklch() in computed styles. Blockly's colour
    // parser needs an sRGB colour, so convert through a one-pixel canvas.
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) return fallback;
    context.fillStyle = fallback;
    context.fillStyle = resolved || fallback;
    context.fillRect(0, 0, 1, 1);
    const { data } = context.getImageData(0, 0, 1, 1);
    return `#${Array.from(data.subarray(0, 3), (channel) => channel.toString(16).padStart(2, '0')).join('')}`;
};

const buildBlockStyle = (
    primary: string,
    secondary: string,
    tertiary: string,
    hat: string,
): Blockly.Theme.BlockStyle => ({
    colourPrimary: primary,
    colourSecondary: secondary,
    colourTertiary: tertiary,
    hat: hat,
});

export const createBlocklyTheme = (
    Blockly: typeof import('blockly'),
): Blockly.Theme => {
    const isDark =
        typeof document !== 'undefined' &&
        (document.documentElement.classList.contains('dark') ||
            document.documentElement.getAttribute('data-theme') === 'dark');

    const dracula = {
        background: '#1b1d26',
        foreground: '#e6e6f0',
        card: '#242636',
        popover: '#242636',
        primary: '#8b6bd9',
        primaryFg: '#1b1d26',
        secondary: '#5ac8e6',
        accent: '#ff5fa2',
        destructive: '#ff4d4d',
        ring: '#8b6bd9',
        muted: '#3b3f58',
    };

    const primary = isDark
        ? dracula.primary
        : normalizeColor(getCssVar('--primary', '#111827'), '#111827');
    const primaryFg = isDark
        ? dracula.primaryFg
        : normalizeColor(getCssVar('--primary-foreground', '#ffffff'), '#ffffff');
    const secondary = isDark
        ? dracula.secondary
        : normalizeColor(getCssVar('--secondary', '#e5e7eb'), '#e5e7eb');
    const accent = isDark
        ? dracula.accent
        : normalizeColor(getCssVar('--accent', '#f3f4f6'), '#f3f4f6');
    const destructive = isDark
        ? dracula.destructive
        : normalizeColor(getCssVar('--destructive', '#ef4444'), '#ef4444');
    const background = isDark
        ? dracula.background
        : normalizeColor(getCssVar('--background', '#ffffff'), '#ffffff');
    const card = isDark
        ? dracula.card
        : normalizeColor(getCssVar('--card', '#ffffff'), '#ffffff');
    const popover = isDark
        ? dracula.popover
        : normalizeColor(getCssVar('--popover', '#f8fafc'), '#f8fafc');
    const foreground = isDark
        ? dracula.foreground
        : normalizeColor(getCssVar('--foreground', '#111827'), '#111827');
    const ring = isDark
        ? dracula.ring
        : normalizeColor(getCssVar('--ring', '#94a3b8'), '#94a3b8');
    const muted = isDark
        ? dracula.muted
        : normalizeColor(getCssVar('--muted', '#f3f4f6'), '#f3f4f6');

    return Blockly.Theme.defineTheme('app-blockly-theme', {
        name: 'app-blockly-theme',
        blockStyles: {
            start_block: buildBlockStyle(primary, primaryFg, primary, card),
            run_block: buildBlockStyle(secondary, primary, accent, card),
            run_command: buildBlockStyle(secondary, primary, accent, card),
            create_folder: buildBlockStyle('#3da882', '#6fc4a4', '#2a7a5e', card),
            text_hash_48: buildBlockStyle('#3da882', '#6fc4a4', '#2a7a5e', card),
            create_file: buildBlockStyle('#5b93d4', '#8bb8e8', '#3d6fa8', card),
            create_hex_file: buildBlockStyle('#6c5292', '#a88ed4', '#5a3d8a', card),
            hex_section: buildBlockStyle('#3d2a55', '#7a5aaa', '#2a1a3d', card),
            utf16le_encode: buildBlockStyle('#6c5292', '#a88ed4', '#5a3d8a', card),
            ansi_encode: buildBlockStyle('#6c5292', '#a88ed4', '#5a3d8a', card),
            sign_bytes: buildBlockStyle('#168978', '#5abfae', '#0d6155', card),
            sha1_prefix: buildBlockStyle('#168978', '#5abfae', '#0d6155', card),
            hex_to_bytes: buildBlockStyle('#168978', '#5abfae', '#0d6155', card),
            remove_folder: buildBlockStyle('#3da882', '#6fc4a4', '#2a7a5e', card),
            remove_file: buildBlockStyle('#5b93d4', '#8bb8e8', '#3d6fa8', card),
            copy_file: buildBlockStyle('#5b93d4', '#8bb8e8', '#3d6fa8', card),
            copy_folder: buildBlockStyle('#3da882', '#6fc4a4', '#2a7a5e', card),
            move_file: buildBlockStyle('#5b93d4', '#8bb8e8', '#3d6fa8', card),
            move_folder: buildBlockStyle('#3da882', '#6fc4a4', '#2a7a5e', card),
            find_replace_in_file: buildBlockStyle('#5b93d4', '#8bb8e8', '#3d6fa8', card),
            key_value_pair: buildBlockStyle('#227a3f', '#3daa60', '#155227', card),
            gameexe_variable: buildBlockStyle(accent, secondary, primary, card),
            username_variable: buildBlockStyle(accent, secondary, primary, card),
            gameid_variable: buildBlockStyle(accent, secondary, primary, card),
            gamename_variable: buildBlockStyle(accent, secondary, primary, card),
            installpath_variable: buildBlockStyle(accent, secondary, primary, card),
            gametype_variable: buildBlockStyle(accent, secondary, primary, card),
            gamekey_variable: buildBlockStyle(accent, secondary, primary, card),
            edit_registry: buildBlockStyle('#e05252', '#f08080', '#b33a3a', card),
            delete_registry: buildBlockStyle('#e05252', '#f08080', '#b33a3a', card),
            text_literal: buildBlockStyle('#d7c768', '#f0e6a0', '#b5a64a', card),
            text_compose: buildBlockStyle('#d7c768', '#f0e6a0', '#b5a64a', card),
            text_compose_container: buildBlockStyle('#d7c768', '#f0e6a0', '#b5a64a', card),
            text_compose_item: buildBlockStyle('#d7c768', '#f0e6a0', '#b5a64a', card),
            line_literal: buildBlockStyle('#3d6fa8', '#5b93d4', '#2a4f7a', card),
        },
        categoryStyles: {
            flow_category: {
                colour: accent,
            },
            values_category: {
                colour: accent,
            },
        },
        componentStyles: {
            workspaceBackgroundColour: background,
            toolboxBackgroundColour: card,
            toolboxForegroundColour: foreground,
            flyoutBackgroundColour: popover,
            flyoutForegroundColour: foreground,
            flyoutOpacity: 0.95,
            scrollbarColour: muted,
            scrollbarOpacity: 0,
            insertionMarkerColour: ring,
            insertionMarkerOpacity: 1,
        },
    });
};
