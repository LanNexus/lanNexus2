export interface RconScriptVariableUsage {
  port: boolean;
  password: boolean;
}

export interface RconScriptSettings {
  port: number;
  password: string | null;
}

export function getRconScriptVariableUsage(script: string | null | undefined): RconScriptVariableUsage {
  const source = script ?? '';
  const downloadsConfig = /\bdownloadServerConfig\s*\(/.test(source);
  return {
    port: downloadsConfig || /\breconPort\b/.test(source),
    password: downloadsConfig || /\breconPassword\b/.test(source),
  };
}

export function buildRconScriptInput(
  usage: RconScriptVariableUsage,
  settings: RconScriptSettings | undefined,
): Record<string, number | string | null> {
  return {
    ...(usage.port ? { recon_port: settings?.port ?? null } : {}),
    ...(usage.password ? { recon_password: settings?.password ?? null } : {}),
  };
}