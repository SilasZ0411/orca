import { describe, expect, it } from 'vitest'
import { argumentProblemOf } from '../native-chat/agent-launch/structured-agent-arguments-error'
import {
  mergeDshLaunchArgs,
  resolveDshUserLaunchArgs,
  type DshLaunchArgsInput
} from './dsh-user-launch-args'

const LINUX: DshLaunchArgsInput = {
  homePath: '/home/dev',
  platform: 'linux',
  workspaceCwd: '/work'
}

function problemOf(tokens: readonly string[], input: DshLaunchArgsInput = LINUX) {
  try {
    resolveDshUserLaunchArgs(tokens, input)
  } catch (error) {
    return argumentProblemOf(error)
  }
  return undefined
}

describe('resolveDshUserLaunchArgs', () => {
  it('emits one profile and ordered absolute patches, stopping at -- and dropping other tokens', () => {
    expect(
      resolveDshUserLaunchArgs(
        [
          '--profile=proxy',
          '--patch',
          'one.json',
          '--patch=~/two.json',
          '--tui-only',
          'value',
          'operand',
          '--',
          '--profile',
          'ignored'
        ],
        LINUX
      )
    ).toEqual(['--profile', 'proxy', '--patch', '/work/one.json', '--patch', '/home/dev/two.json'])
  })

  it('resolves ~ and relative patches with Windows paths on win32', () => {
    expect(
      resolveDshUserLaunchArgs(['--patch', '~\\cfg.json', '--patch', 'cfg\\two.json'], {
        homePath: 'C:\\Users\\Dev',
        platform: 'win32',
        workspaceCwd: 'C:\\work'
      })
    ).toEqual(['--patch', 'C:\\Users\\Dev\\cfg.json', '--patch', 'C:\\work\\cfg\\two.json'])
  })

  it.each([
    [['--profile=desktop'], 'unsupportedOption'],
    [['--profile', 'desktop'], 'unsupportedOption'],
    [['--profile=..'], 'unsupportedOption'],
    [['--profile=node_modules'], 'unsupportedOption'],
    [['--profile=Desktop'], 'unsupportedOption'],
    [['--profile', 'NODE_MODULES'], 'unsupportedOption'],
    [['--profile=-custom'], 'unsupportedOption'],
    [['--profile=a/b'], 'unsupportedOption'],
    [['--profile=a\\b'], 'unsupportedOption'],
    [['--profile='], 'missingValue'],
    [['--profile'], 'missingValue'],
    [['--patch='], 'missingValue'],
    [['--patch'], 'missingValue']
  ])('rejects %j with %s', (tokens, problem) => {
    expect(problemOf(tokens)).toEqual({
      agent: 'dsh',
      option: tokens[0]?.startsWith('--profile') ? '--profile' : '--patch',
      problem
    })
  })

  it('resolves drive-rooted Windows patches inside one base and rejects drive-relative ones', () => {
    const input: DshLaunchArgsInput = {
      homePath: 'C:\\Users\\Dev',
      platform: 'win32',
      workspaceCwd: 'E:\\work'
    }
    expect(resolveDshUserLaunchArgs(['--patch', '\\patch.json'], input)).toEqual([
      '--patch',
      'E:\\patch.json'
    ])
    expect(problemOf(['--patch', 'D:relative.json'], input)).toEqual({
      agent: 'dsh',
      option: '--patch',
      problem: 'unsupportedOption'
    })
  })

  it('rejects a second profile even when the name agrees', () => {
    expect(problemOf(['--profile', 'web', '--profile', 'web'])).toEqual({
      agent: 'dsh',
      option: '--profile',
      problem: 'unsupportedOption'
    })
  })
})

describe('mergeDshLaunchArgs validation parity', () => {
  it.each([
    [['--profile=Desktop']],
    [['--profile', 'NODE_MODULES']],
    [['--profile=-custom']],
    [['--profile=.']],
    [['--profile=a/b']],
    [['--profile', 'web', '--profile', 'other']]
  ])('rejects %j with the same structured refusal', (userArgs) => {
    expect(() => mergeDshLaunchArgs(['--profile', 'acp'], userArgs)).toThrow(
      /structured chat cannot use/
    )
  })
})

describe('mergeDshLaunchArgs', () => {
  it('replaces the default profile and keeps user patches ahead of app args', () => {
    expect(
      mergeDshLaunchArgs(
        ['--profile', 'acp'],
        ['--profile', 'web', '--patch', '/p1', '--patch', '/p2'],
        LINUX
      )
    ).toEqual(['--profile', 'web', '--patch', '/p1', '--patch', '/p2'])
  })

  it('never falls back to acp for an accepted profile', () => {
    expect(
      mergeDshLaunchArgs(
        ['--profile', 'acp'],
        resolveDshUserLaunchArgs(['--profile=custom'], LINUX)
      )
    ).toEqual(['--profile', 'custom'])
  })

  it('keeps the base profile for patch-only users and preserves other base args', () => {
    expect(
      mergeDshLaunchArgs(['--profile', 'acp', '--app-flag'], ['--patch', '/p'], LINUX)
    ).toEqual(['--profile', 'acp', '--patch', '/p', '--app-flag'])
  })
})
