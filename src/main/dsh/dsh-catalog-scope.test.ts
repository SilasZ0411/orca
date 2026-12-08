import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { agentModelCatalogFingerprint } from '../native-chat/agent-model-catalog/agent-model-catalog-fingerprint'
import { DSH_LAUNCH_SPEC } from './dsh-acp-launch-spec'

const folders: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-catalog-scope-'))
  folders.push(dir)
  return dir
}

afterEach(() => {
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

describe('DSH catalog scope with relative --patch overlays', () => {
  it('keeps one account fingerprint and one input stamp across workspaces', async () => {
    const root = tempDir()
    const home = join(root, 'home')
    const first = join(root, 'first-workspace')
    const second = join(root, 'second-workspace')
    for (const dir of [home, first, second]) {
      mkdirSync(dir, { recursive: true })
    }
    writeFileSync(join(first, 'overlay.json'), '[]')
    writeFileSync(join(second, 'overlay.json'), '[{ "id": "other" }]')
    const env = { HOME: home, DSH_HOME: home, PATH: '/usr/bin' }
    const probe = createAcpModelCatalogProbe(DSH_LAUNCH_SPEC, {
      dataDirectory: root,
      homePath: home,
      resolveEnvironment: async () => env,
      resolveCommand: () => '/usr/bin/dsh',
      resolveLaunchArgs: () => ['--patch', 'overlay.json']
    })
    if (!probe.resolve) {
      throw new Error('catalog probe must expose resolve')
    }
    const accountHome = { variable: 'DSH_HOME', path: home }
    const fingerprint = agentModelCatalogFingerprint({
      agent: 'dsh',
      accountHomeVariable: accountHome.variable,
      accountHomePath: accountHome.path,
      wslDistro: null
    })
    const a = await probe.resolve(accountHome, first, 'snapshot')
    const b = await probe.resolve(accountHome, second, 'snapshot')
    expect(a?.inputStamp).toBeDefined()
    expect(a?.inputStamp).toBe(b?.inputStamp)
    expect(
      agentModelCatalogFingerprint({
        agent: 'dsh',
        accountHomeVariable: accountHome.variable,
        accountHomePath: accountHome.path,
        wslDistro: null
      })
    ).toBe(fingerprint)
  })
})
