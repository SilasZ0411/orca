import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { StructuredAgentArgumentsError } from '../native-chat/agent-launch/structured-agent-arguments-error'

export type DshLaunchArgsInput = {
  homePath?: string
  platform?: NodeJS.Platform
  workspaceCwd?: string
}

export type DshLaunchArgsParts = {
  profile: string | undefined
  patches: string[]
  rest: string[]
}

const FORBIDDEN_PROFILES = new Set(['.', '..', 'node_modules', 'desktop'])

export function dshUserHome(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): string {
  const configured =
    platform === 'win32'
      ? env.USERPROFILE?.trim() || env.HOME?.trim()
      : env.HOME?.trim() || env.USERPROFILE?.trim()
  return configured || homedir()
}

function resolvePatchPath(
  value: string,
  { homePath, workspaceCwd }: DshLaunchArgsInput,
  platform: NodeJS.Platform
): string {
  let expanded = value
  if (value === '~') {
    expanded = homePath ?? value
  } else if (
    homePath &&
    (value.startsWith('~/') || (platform === 'win32' && value.startsWith('~\\')))
  ) {
    expanded = (platform === 'win32' ? win32 : posix).join(homePath, value.slice(2))
  }
  if (platform === 'win32') {
    // A bare \patch.json is root-relative, not absolute; resolve it inside one base directory.
    if (/^[a-zA-Z]:(?![\\/])/.test(expanded)) {
      throw new StructuredAgentArgumentsError('dsh', '--patch', 'unsupportedOption')
    }
    if (/^[a-zA-Z]:[\\/]/.test(expanded) || expanded.startsWith('\\\\')) {
      return expanded
    }
    return win32.resolve(workspaceCwd ?? homePath ?? win32.resolve(), expanded)
  }
  if (posix.isAbsolute(expanded)) {
    return expanded
  }
  return workspaceCwd ? posix.resolve(workspaceCwd, expanded) : posix.resolve(expanded)
}

/** Extracts DSH profile/patch flags without validating them, keeping every other token in order. */
export function readDshLaunchArgs(args: readonly string[]): DshLaunchArgsParts {
  let profile: string | undefined
  const patches: string[] = []
  const rest: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] ?? ''
    const separator = token.indexOf('=')
    const option = separator === -1 ? token : token.slice(0, separator)
    if (option !== '--profile' && option !== '--patch') {
      rest.push(token)
      continue
    }
    let value = separator === -1 ? '' : token.slice(separator + 1)
    if (separator === -1) {
      const next = args[index + 1]
      if (next !== undefined && !next.startsWith('-')) {
        value = next
        index += 1
      }
    }
    if (!value) {
      rest.push(token)
      continue
    }
    if (option === '--profile') {
      profile ??= value
    } else {
      patches.push(value)
    }
  }
  return { profile, patches, rest }
}

/** Filters saved Arguments down to launcher-safe DSH flags and validates the single profile. */
export function parseDshUserLaunchArgs(
  tokens: readonly string[],
  input: DshLaunchArgsInput = {}
): DshLaunchArgsParts {
  const platform = input.platform ?? process.platform
  let profile: string | undefined
  const patches: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (token === '--') {
      break
    }
    if (!token.startsWith('--')) {
      continue
    }
    const separator = token.indexOf('=')
    const option = separator === -1 ? token : token.slice(0, separator)
    if (option !== '--profile' && option !== '--patch') {
      continue
    }
    let rawValue = separator === -1 ? '' : token.slice(separator + 1)
    if (separator === -1) {
      const next = tokens[index + 1]
      if (next !== undefined && !next.startsWith('-')) {
        rawValue = next
        index += 1
      }
    }
    const value = rawValue.trim()
    if (!value) {
      throw new StructuredAgentArgumentsError('dsh', option, 'missingValue')
    }
    if (option === '--profile') {
      if (
        profile !== undefined ||
        value.startsWith('-') ||
        FORBIDDEN_PROFILES.has(value.toLowerCase()) ||
        value.includes('/') ||
        value.includes('\\')
      ) {
        throw new StructuredAgentArgumentsError('dsh', option, 'unsupportedOption')
      }
      profile = value
    } else {
      patches.push(resolvePatchPath(value, input, platform))
    }
  }
  return { profile, patches, rest: [] }
}

/** Canonical user args for the launcher: one profile and ordered patches before any app arg. */
export function resolveDshUserLaunchArgs(
  tokens: readonly string[],
  input: DshLaunchArgsInput = {}
): string[] {
  const { profile, patches } = parseDshUserLaunchArgs(tokens, input)
  return [
    ...(profile ? ['--profile', profile] : []),
    ...patches.flatMap((patch) => ['--patch', patch])
  ]
}

/** Single composition point: the user profile replaces the spec's default and patches precede app args. */
export function mergeDshLaunchArgs(
  baseArgs: readonly string[],
  userArgs: readonly string[],
  input: DshLaunchArgsInput = {}
): string[] {
  const base = readDshLaunchArgs(baseArgs)
  const user = parseDshUserLaunchArgs(userArgs, input)
  return [
    '--profile',
    user.profile ?? base.profile ?? 'acp',
    ...[...user.patches, ...base.patches].flatMap((patch) => ['--patch', patch]),
    ...base.rest
  ]
}
