import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { dshPersistenceOverrides } from './dsh-listing-persistence'

const folders: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-persistence-'))
  folders.push(dir)
  return dir
}

afterEach(() => {
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

describe('dshPersistenceOverrides', () => {
  it('keeps a disabled stock plugin disabled and redirects active alternate insert entries', async () => {
    const root = tempDir()
    const sessionsRoot = join(root, 'sessions')
    const patch = join(root, 'custom.patch.json')
    writeFileSync(
      patch,
      JSON.stringify([
        { id: 'session-persistence-jsonl', disabled: true },
        {
          id: 'alternate-session-persistence',
          name: '@deepseek-ai/dsh-session-persistence-jsonl',
          insert: [
            {
              id: 'nested-jsonl',
              name: '@deepseek-ai/dsh-session-persistence-jsonl',
              config: { root: join(root, 'user-history') }
            }
          ]
        },
        { id: 'alt-sqlite', name: '@deepseek-ai/dsh-session-query-sqlite' }
      ])
    )
    expect(await dshPersistenceOverrides([patch], sessionsRoot)).toEqual([
      { id: 'session-persistence-jsonl', disabled: true },
      { id: 'alternate-session-persistence', config: { root: sessionsRoot } },
      { id: 'nested-jsonl', config: { root: sessionsRoot } },
      { id: 'alt-sqlite', disabled: true }
    ])
  })

  it('resolves scalar and whole-entry YAML aliases without activating duplicate persistence', async () => {
    const root = tempDir()
    const sessionsRoot = join(root, 'sessions')
    const patch = join(root, 'aliases.patch.yml')
    writeFileSync(
      patch,
      [
        '- id: anchor-sqlite',
        "  name: &sqlite '@deepseek-ai/dsh-session-query-sqlite'",
        '- id: alias-name',
        '  name: *sqlite',
        '- id: map-source',
        '  insert:',
        '    - &entry',
        '      id: alias-entry',
        "      name: '@deepseek-ai/dsh-session-query-sqlite'",
        '- id: map-alias',
        '  insert:',
        '    - *entry',
        ''
      ].join('\n')
    )
    expect(await dshPersistenceOverrides([patch], sessionsRoot)).toEqual([
      { id: 'anchor-sqlite', disabled: true },
      { id: 'alias-name', disabled: true },
      { id: 'alias-entry', disabled: true }
    ])
  })

  it('refuses an unreadable composition instead of risking user history', async () => {
    const root = tempDir()
    const patch = join(root, 'broken.patch.yml')
    writeFileSync(patch, '- id: [\n')
    await expect(dshPersistenceOverrides([patch], join(root, 'sessions'))).rejects.toThrow(
      /cannot verify persistence isolation/
    )
  })

  it('inspects !!js tags as text without evaluating them', async () => {
    const root = tempDir()
    const patch = join(root, 'js.patch.yml')
    writeFileSync(patch, '- id: js-example\n  name: !!js "process.exit(1)"\n')
    expect(await dshPersistenceOverrides([patch], join(root, 'sessions'))).toEqual([])
  })

  it('tracks alternate JSONL ids across later id-only patches', async () => {
    const root = tempDir()
    const sessionsRoot = join(root, 'sessions')
    const first = join(root, 'first.patch.yml')
    const second = join(root, 'second.patch.yml')
    writeFileSync(
      first,
      [
        '- id: session-persistence-jsonl',
        '  disabled: true',
        '- id: alternate-session-persistence',
        "  name: '@deepseek-ai/dsh-session-persistence-jsonl'",
        '  disabled: true',
        ''
      ].join('\n')
    )
    writeFileSync(second, '- id: alternate-session-persistence\n  disabled: false\n')
    expect(await dshPersistenceOverrides([first, second], sessionsRoot)).toEqual([
      { id: 'session-persistence-jsonl', disabled: true },
      { id: 'alternate-session-persistence', config: { root: sessionsRoot } }
    ])
  })

  it('disables custom and aliased projection-cache ids even when a later patch enables them', async () => {
    const root = tempDir()
    const patch = join(root, 'projection.patch.yml')
    writeFileSync(
      patch,
      [
        '- id: anchor-cache',
        "  name: &cache '@deepseek-ai/dsh-session-projection-cache'",
        '- id: alias-cache',
        '  name: *cache',
        '- id: alias-entry-source',
        '  insert:',
        '    - &entry',
        '      id: custom-cache',
        "      name: '@deepseek-ai/dsh-session-projection-cache'",
        '- id: alias-entry-user',
        '  insert:',
        '    - *entry',
        '- id: alias-cache',
        '  disabled: false',
        ''
      ].join('\n')
    )
    expect(await dshPersistenceOverrides([patch], join(root, 'sessions'))).toEqual([
      { id: 'anchor-cache', disabled: true },
      { id: 'alias-cache', disabled: true },
      { id: 'custom-cache', disabled: true }
    ])
  })
})
