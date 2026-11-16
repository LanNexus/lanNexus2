export const CONFIG_CONTENT_MAX_BYTES = 10 * 1024 * 1024;
// Each legal ASCII byte may be sent as a six-byte JSON Unicode escape.
export const CONFIG_CONTENT_JSON_MAX_BYTES = 6 * CONFIG_CONTENT_MAX_BYTES + 1024;
