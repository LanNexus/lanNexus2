export function composeGameLaunch(hook: string | null | undefined, command: string | null): string | null {
  if (!hook?.trim() || !command?.trim()) return command;
  return `${hook}\n;\n{\n${command}\n}\n`;
}