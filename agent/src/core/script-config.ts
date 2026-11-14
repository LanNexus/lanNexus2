/** Read only exact own keys from the accepted command's configuration snapshot. */
export function createConfigValueGetter(config: unknown): (key: string) => unknown {
  return (key: string): unknown => {
    if (typeof key !== 'string') throw new Error('getConfigValue requires a string key');
    // Validate on use so legacy scripts without configuration keep working.
    if (config === null || typeof config !== 'object' ||
        (Object.getPrototypeOf(config) !== Object.prototype && Object.getPrototypeOf(config) !== null)) {
      throw new Error('getConfigValue requires server_config to be a plain object');
    }
    if (!Object.hasOwn(config, key)) throw new Error('getConfigValue key is missing from server_config');
    return (config as Record<string, unknown>)[key];
  };
}
