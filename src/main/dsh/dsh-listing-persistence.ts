import { readFile } from 'node:fs/promises'
import { isAlias, isMap, isScalar, parseDocument, visit } from 'yaml'
import type { Document, YAMLMap } from 'yaml'

export const DSH_JSONL_ID = 'session-persistence-jsonl'
export const DSH_SQLITE_ID = 'session-query-sqlite'
export const DSH_PROJECTION_CACHE_ID = 'session-projection-cache'

const JSONL_PLUGIN = '@deepseek-ai/dsh-session-persistence-jsonl'
const SQLITE_PLUGIN = '@deepseek-ai/dsh-session-query-sqlite'
const PROJECTION_CACHE_PLUGIN = '@deepseek-ai/dsh-session-projection-cache'

export type DshPersistenceOverride = {
  id: string
  disabled?: boolean
  config?: { root: string }
}

/** Aliases are resolved as AST nodes; !!js tags remain opaque text and are never evaluated. */
function deref(node: unknown, document: Document): unknown {
  let current = node
  const seen = new Set<unknown>()
  while (isAlias(current)) {
    if (seen.has(current)) {
      return undefined
    }
    seen.add(current)
    const resolved = current.resolve(document)
    if (resolved === undefined || resolved === null) {
      return undefined
    }
    current = resolved
  }
  return current
}

function scalarText(value: unknown, document: Document): string | undefined {
  const node = deref(value, document)
  return isScalar(node) && typeof node.value === 'string' ? node.value : undefined
}

function isDisabled(value: unknown, document: Document): boolean {
  const node = deref(value, document)
  return isScalar(node) && (node.value === true || node.value === 'true')
}

function field(entry: YAMLMap, name: string, document: Document): unknown {
  for (const pair of entry.items) {
    if (scalarText(pair.key, document) === name) {
      return pair.value
    }
  }
  return undefined
}

async function readPatchNodes(path: string): Promise<Document | undefined> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw new Error(`DSH listing cannot verify persistence isolation in ${path}`, { cause: error })
  }
  const document = parseDocument(text)
  if (document.errors.length > 0) {
    throw new Error(
      `DSH listing cannot verify persistence isolation in ${path}: ${document.errors[0]?.message}`,
      { cause: document.errors[0] }
    )
  }
  return document
}

/** Overrides every configured persistence plugin so a catalog listing cannot touch user history. */
export async function dshPersistenceOverrides(
  paths: readonly string[],
  sessionsRoot: string
): Promise<DshPersistenceOverride[]> {
  const overrides = new Map<string, DshPersistenceOverride>()
  const knownJsonlIds = new Set([DSH_JSONL_ID])
  const knownDisabledIds = new Set([DSH_SQLITE_ID, DSH_PROJECTION_CACHE_ID])
  const disabledById = new Map<string, boolean>()
  for (const path of paths) {
    const document = await readPatchNodes(path)
    if (!document) {
      continue
    }
    visit(document, (_key, node) => {
      const entry = deref(node, document)
      if (!isMap(entry)) {
        return
      }
      const id = scalarText(field(entry, 'id', document), document)
      if (!id) {
        return
      }
      const name =
        scalarText(field(entry, 'name', document), document) ??
        scalarText(field(entry, 'plugin', document), document)
      const jsonl = name === JSONL_PLUGIN || knownJsonlIds.has(id)
      const alwaysDisabled =
        name === SQLITE_PLUGIN || name === PROJECTION_CACHE_PLUGIN || knownDisabledIds.has(id)
      if (!jsonl && !alwaysDisabled) {
        return
      }
      if (jsonl) {
        knownJsonlIds.add(id)
      }
      if (alwaysDisabled) {
        knownDisabledIds.add(id)
      }
      const disabledField = field(entry, 'disabled', document)
      const disabled =
        disabledField === undefined
          ? (disabledById.get(id) ?? false)
          : isDisabled(disabledField, document)
      disabledById.set(id, disabled)
      if (alwaysDisabled) {
        overrides.set(id, { id, disabled: true })
      } else {
        overrides.set(
          id,
          disabled ? { id, disabled: true } : { id, config: { root: sessionsRoot } }
        )
      }
    })
  }
  return [...overrides.values()]
}
