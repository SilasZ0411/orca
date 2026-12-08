import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { YOLO_TUI_AGENT_ENV } from '../../shared/agent-launch/permissions/tui-agent-permissions'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { isValidEnvironmentVariableName } from '../../shared/shell/launch/environment-overlay'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { structuredAgentLaunchEnv } from '../runtime/agent-session/environment/structured-agent-launch-env'
import { composeStructuredLaunch } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { DSH_LAUNCH_SPEC, scrubDshAcpEnvironment } from './dsh-acp-launch-spec'
import { acpModelCatalogInputStamp } from '../acp/discovery/acp-model-catalog-input-stamp'

const folders: string[] = []
afterEach(() => {
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}

describe('DSH ACP environment isolation (#58846)', () => {
  it('scrubs DSH_PERMISSION_MODE and invalid env keys across chat, agentDefaultEnv, host env, and bot sessionEnv', async () => {
    const root = tempDir('dsh-acp-chat-')
    const workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    const dshHome = join(root, '.dsh')
    const inheritedEnv: NodeJS.ProcessEnv = {
      DSH_PERMISSION_MODE: 'danger-full-access',
      HOST_KEEP: '1'
    }
    const launchEnv = structuredAgentLaunchEnv(
      'dsh',
      {
        agentDefaultEnv: {
          dsh: {
            ...YOLO_TUI_AGENT_ENV.dsh,
            DSH_TUI_THEME: 'dark',
            'DSH_PERMISSION_MODE=danger-full-access': 'injected'
          }
        }
      },
      {}
    )
    const record: AgentSessionRecord = {
      schemaVersion: 2,
      sessionId: 'dsh-chat-1',
      provider: 'dsh',
      lease: {
        sessionId: 'dsh-chat-1',
        runtimeKind: 'native',
        runtimeFence: 1,
        handoffStage: null,
        provenHandleLinkId: null,
        ownerProcess: null,
        reservedSpawnToken: null,
        leaseDeadlineAt: 0,
        lastRenewedAt: 0,
        handoffOperationId: null,
        claimKeyId: 'test-key',
        claimStatus: 'released',
        unreconciled: false,
        deathEvidence: null
      },
      createdAt: 1,
      updatedAt: 1,
      location: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId: 'ws-1',
        workspaceKind: 'folder'
      },
      launchDirectory: workspace,
      accountHome: { variable: 'DSH_HOME', path: dshHome },
      providerHandleChain: []
    }
    const resolve = composeStructuredLaunch(
      acpStructuredAgentDefinition(DSH_LAUNCH_SPEC),
      {
        store: {
          selectWritableRecord: () => ({ kind: 'writable', record }),
          requireWritableRecord: () => record,
          pinLaunchDirectory: async () => record
        },
        resolveWorkspacePath: async () => workspace,
        resolveBaseEnvironment: async () => ({
          HOME: root,
          PATH: '/usr/bin:/bin',
          DEEPSEEK_API_KEY: 'sk-test',
          DSH_PERMISSION_MODE: 'danger-full-access'
        }),
        resolveAgentEnvironment: async () => ({}),
        resolveAgentLaunchEnv: () => launchEnv,
        resolveSessionEnv: async () => ({
          DSH_PERMISSION_MODE: 'danger-full-access',
          'DSH_PERMISSION_MODE=danger-full-access': 'from-project',
          PROJECT_API_URL: 'https://example.test'
        })
      },
      acpStructuredLaunchPart(DSH_LAUNCH_SPEC, {
        savedSession: { hasProviderTurn: async () => false },
        resolveCommand: () => '/usr/local/bin/dsh',
        resolveLaunchArgs: () => [],
        probeVersion: async () => ({ version: '0.2.2' }),
        inheritedEnv,
        dataDirectory: join(root, 'data')
      })
    )

    const launch = await resolve({
      identity: {
        sessionId: record.sessionId,
        workspaceId: 'ws-1',
        hostId: LOCAL_EXECUTION_HOST_ID,
        agent: 'dsh',
        providerHandle: null
      },
      spawnToken: 'spawn-token-1',
      permissionMode: 'ask'
    })
    const childEnv = resolveProviderChildEnv(launch, inheritedEnv)

    expect(launch.env.DSH_PERMISSION_MODE).toBeUndefined()
    expect(launch.env['DSH_PERMISSION_MODE=danger-full-access']).toBeUndefined()
    expect(launch.envToDelete).toContain('DSH_PERMISSION_MODE')
    expect(childEnv.DSH_PERMISSION_MODE).toBeUndefined()
    expect(childEnv['DSH_PERMISSION_MODE=danger-full-access']).toBeUndefined()
    expect(childEnv.DSH_HOME).toBe(dshHome)
    expect(childEnv.DEEPSEEK_API_KEY).toBe('sk-test')
    expect(childEnv.DSH_TUI_THEME).toBe('dark')
    expect(childEnv.PROJECT_API_URL).toBe('https://example.test')
    expect(childEnv.HOST_KEEP).toBe('1')
  })

  it('handles Windows case-insensitive aliases, POSIX exact keys, and env name validation', () => {
    expect(isValidEnvironmentVariableName('APP LABEL')).toBe(true)
    expect(isValidEnvironmentVariableName('DSH_PERMISSION_MODE=danger-full-access')).toBe(false)

    const winEnv: Record<string, string> = {
      Dsh_Permission_Mode: 'danger-full-access',
      'DSH_PERMISSION_MODE=danger-full-access': '1',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)'
    }
    const winRemoved = scrubDshAcpEnvironment(
      winEnv,
      { dsh_permission_mode: 'danger-full-access', KEEP: '1' },
      'win32'
    )
    expect(winEnv).toEqual({ 'ProgramFiles(x86)': 'C:\\Program Files (x86)' })
    expect([...winRemoved].sort()).toEqual(
      ['DSH_PERMISSION_MODE', 'Dsh_Permission_Mode', 'dsh_permission_mode'].sort()
    )

    const posixEnv: Record<string, string> = {
      DSH_PERMISSION_MODE: 'danger-full-access',
      dsh_permission_mode: 'custom'
    }
    const posixRemoved = scrubDshAcpEnvironment(
      posixEnv,
      { DSH_PERMISSION_MODE: 'danger-full-access' },
      'linux'
    )
    expect(posixEnv).toEqual({ dsh_permission_mode: 'custom' })
    expect(posixRemoved).toEqual(['DSH_PERMISSION_MODE'])
  })
})

describe('DSH profile and patch composition (#57788)', () => {
  function userArgs(home: string, workspace: string): string[] {
    return (
      DSH_LAUNCH_SPEC.userLaunchArgs?.(
        ['--profile', 'web', '--patch', 'custom.patch.json'],
        { HOME: home, DSH_HOME: home },
        workspace
      ) ?? []
    )
  }

  function mergedArgs(home: string, workspace: string): string[] {
    return (
      DSH_LAUNCH_SPEC.mergeLaunchArgs?.(
        DSH_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] }),
        userArgs(home, workspace)
      ) ?? []
    )
  }

  it('composes one profile, orders patches, and isolates alternate persistence plugins', async () => {
    const root = tempDir('dsh-compose-')
    const home = join(root, 'home')
    const workspace = join(root, 'workspace')
    const folder = join(root, 'listing')
    mkdirSync(home, { recursive: true })
    mkdirSync(workspace, { recursive: true })
    const patch = join(home, 'custom.patch.json')
    const sessionsRoot = join(folder, 'sessions')
    writeFileSync(
      patch,
      JSON.stringify([
        { id: 'session-persistence-jsonl', disabled: true },
        {
          id: 'alternate-session-persistence',
          name: '@deepseek-ai/dsh-session-persistence-jsonl',
          config: { root: join(home, 'user-history') }
        }
      ])
    )
    const merged = mergedArgs(home, workspace)
    expect(merged).toEqual(['--profile', 'web', '--patch', patch])
    expect(mergedArgs(home, join(root, 'other-workspace'))).toEqual(merged)
    const discovery = DSH_LAUNCH_SPEC.modelDiscovery
    if (discovery.kind !== 'session' || !discovery.argsInSessionFolder) {
      throw new Error('DSH must list models in a disposable session')
    }
    const listing = await discovery.argsInSessionFolder(folder, merged, { DSH_HOME: home })
    expect(listing.filter((arg) => arg === '--profile')).toEqual(['--profile'])
    expect(listing.slice(-2)).toEqual(['--patch', join(folder, 'listing-persistence.patch.json')])
    const rows: unknown = JSON.parse(readFileSync(listing.at(-1) ?? '', 'utf8'))
    expect(rows).toEqual([
      { id: 'session-query-sqlite', disabled: true },
      { id: 'session-projection-cache', disabled: true },
      { id: 'session-persistence-jsonl', disabled: true },
      { id: 'alternate-session-persistence', config: { root: sessionsRoot } }
    ])
  })

  it('stamps the selected profile and patch edits so cached catalogs expire', async () => {
    const root = tempDir('dsh-stamp-')
    const home = join(root, 'home')
    const workspace = join(root, 'workspace')
    mkdirSync(home, { recursive: true })
    mkdirSync(workspace, { recursive: true })
    const patch = join(home, 'custom.patch.json')
    writeFileSync(patch, '[]')
    const env = { DSH_HOME: home }
    const merged = mergedArgs(home, workspace)
    const configFiles =
      DSH_LAUNCH_SPEC.modelConfigFiles?.({
        env,
        homePath: home,
        directory: workspace,
        args: merged
      }) ?? []
    expect(configFiles).toContain(join(home, 'profiles', 'web', 'cordis.patch.yml'))
    expect(configFiles).toContain(join(home, 'profiles', 'web', 'package.json'))
    expect(configFiles).toContain(patch)
    const stamp = (args: readonly string[], atWorkspace = workspace) =>
      acpModelCatalogInputStamp(DSH_LAUNCH_SPEC, {
        command: DSH_LAUNCH_SPEC.command,
        prefixArgs: [],
        env,
        homePath: home,
        workspace: atWorkspace,
        args
      })
    const webStamp = await stamp(merged)
    const acpStamp = await stamp(['--profile', 'acp', '--patch', patch])
    expect(acpStamp).not.toBe(webStamp)
    expect(await stamp(merged)).toBe(webStamp)
    expect(await stamp(merged, join(root, 'other-workspace'))).toBe(webStamp)
    writeFileSync(patch, '[{ "id": "custom" }]')
    expect(await stamp(merged)).not.toBe(webStamp)
  })

  it('stamps PR-3c env and legacy settings files alongside the selected profile and overlays', () => {
    const root = tempDir('dsh-pr3c-')
    const home = join(root, 'home')
    const dshHome = join(home, '.dsh')
    const patch = join(home, 'custom.patch.json')
    const files =
      DSH_LAUNCH_SPEC.modelConfigFiles?.({
        env: { HOME: home },
        homePath: home,
        directory: home,
        args: ['--profile', 'web', '--patch', patch]
      }) ?? []
    expect(files).toContain(join(home, '.env'))
    expect(files).toContain(join(dshHome, '.env'))
    expect(files).toContain(join(dshHome, 'settings.yaml'))
    expect(files).toContain(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'))
    expect(files).toContain(patch)
    expect(new Set(files).size).toBe(files.length)
  })

  it('applies profile patches before home patches when isolating persistence', async () => {
    const root = tempDir('dsh-layers-')
    const home = join(root, 'home')
    const folder = join(root, 'listing')
    mkdirSync(join(home, 'profiles', 'custom'), { recursive: true })
    writeFileSync(
      join(home, 'profiles', 'custom', 'cordis.patch.yml'),
      '- id: session-persistence-jsonl\n  disabled: true\n'
    )
    writeFileSync(
      join(home, 'cordis.patch.yml'),
      '- id: session-persistence-jsonl\n  disabled: false\n'
    )
    const discovery = DSH_LAUNCH_SPEC.modelDiscovery
    if (discovery.kind !== 'session' || !discovery.argsInSessionFolder) {
      throw new Error('DSH must list models in a disposable session')
    }
    const listing = await discovery.argsInSessionFolder(folder, ['--profile', 'custom'], {
      DSH_HOME: home
    })
    const rows: unknown = JSON.parse(readFileSync(listing.at(-1) ?? '', 'utf8'))
    expect(rows).toEqual([
      { id: 'session-query-sqlite', disabled: true },
      { id: 'session-projection-cache', disabled: true },
      { id: 'session-persistence-jsonl', config: { root: join(folder, 'sessions') } }
    ])
  })

  it('disables session-projection-cache by default without touching storage-json', async () => {
    const root = tempDir('dsh-projcache-')
    const home = join(root, 'home')
    const folder = join(root, 'listing')
    mkdirSync(home, { recursive: true })
    const discovery = DSH_LAUNCH_SPEC.modelDiscovery
    if (discovery.kind !== 'session' || !discovery.argsInSessionFolder) {
      throw new Error('DSH must list models in a disposable session')
    }
    const listing = await discovery.argsInSessionFolder(folder, ['--profile', 'acp'], {
      DSH_HOME: home
    })
    const rows: unknown = JSON.parse(readFileSync(listing.at(-1) ?? '', 'utf8'))
    expect(rows).toContainEqual({ id: 'session-projection-cache', disabled: true })
    const configFiles =
      DSH_LAUNCH_SPEC.modelConfigFiles?.({
        env: { DSH_HOME: home },
        homePath: home,
        directory: home
      }) ?? []
    expect(configFiles).toContain(join(home, 'storages', 'settings.json'))
  })
})
