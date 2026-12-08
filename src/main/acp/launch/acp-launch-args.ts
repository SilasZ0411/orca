import type { AcpLaunchSpec } from './acp-launch-contract'
import { acpUserLaunchArgs } from './acp-launch-invocation'

/** Launcher args a catalog probe shares with a chat, including a spec's one composition point. */
export async function composedLaunchArgs(
  spec: AcpLaunchSpec,
  env: Readonly<Record<string, string>>,
  resolveLaunchArgs?: () => Promise<readonly string[]> | readonly string[],
  cwd?: string
): Promise<string[]> {
  const userArgs = spec.mergeLaunchArgs
    ? await acpUserLaunchArgs(spec, env, resolveLaunchArgs, cwd)
    : []
  const base = spec.args({ fullAccess: false, pluginDirs: [] })
  return spec.mergeLaunchArgs?.(base, userArgs) ?? base
}
