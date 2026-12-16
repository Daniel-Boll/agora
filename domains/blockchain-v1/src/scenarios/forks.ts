import type { ForkChoiceAnswer, TreeBlock } from '@agora/contracts'
import { blockWork, chooseTip, mine, reorg, toTreeBlock } from '../chain.ts'
import { seededRandom, type Random } from '../crypto.ts'
import { ZERO_HASH } from '../hash-chain.ts'
import { lines, met, sameSet, type ScenarioFamily } from './scenario.ts'

type Reorg = Extract<ForkChoiceAnswer, { mode: 'reorg' }>
type Race = Extract<ForkChoiceAnswer, { mode: 'race' }>

/** Mines a block on `parent`. The random Merkle root stands in for transactions this task does not use. */
export function extend(r: Random, parent: TreeBlock | null, label: string, bits: number): TreeBlock {
  return toTreeBlock(
    label,
    mine({
      height: parent ? parent.header.height + 1 : r.int(100, 900),
      prevHash: parent?.id ?? ZERO_HASH,
      merkleRoot: r.hex(),
      timestamp: (parent?.header.timestamp ?? 1_700_000_000) + r.int(60, 900),
      bits,
    }),
  )
}

function branch(r: Random, parent: TreeBlock, prefix: string, bits: readonly number[]): TreeBlock[] {
  const out: TreeBlock[] = []
  for (const [i, b] of bits.entries()) out.push(extend(r, out.at(-1) ?? parent, `${prefix}${i + 1}`, b))
  return out
}

export const reorgTrace: ScenarioFamily<Reorg> = {
  accepts: (a): a is Reorg => a.kind === 'fork-choice' && a.mode === 'reorg',
  build(seed) {
    const r = seededRandom(seed)
    const b = r.int(3, 5)
    const [p, q, s] = r.shuffle(['A', 'B', 'C'])
    const start = extend(r, null, 'G', b)
    const fork = extend(r, start, 'H', b)
    const tied = r.int(0, 2) === 0
    // In units of 2^b: the current branch has 6, the longest branch only 5, the short branch 6 or 8.
    const current = branch(r, fork, p!, [b + 1, b + 1, b + 1])
    const longest = branch(r, fork, q!, [b, b, b, b, b])
    const short = branch(r, fork, s!, tied ? [b + 2, b + 1] : [b + 2, b + 2])
    const blocks = r.shuffle([start, fork, ...current, ...longest, ...short])
    const currentTip = current.at(-1)!.id

    const tip = chooseTip(blocks, currentTip)
    const moved = reorg(blocks, currentTip, tip)
    const label = (id: string) => blocks.find((x) => x.id === id)?.label ?? 'none'
    return {
      title: 'Which tip should the node follow?',
      alt: lines(
        'Every block meets the target in its own header. A block with a target of n zero bits stands for 2^n hashes of work.',
        [start, fork, ...current, ...longest, ...short].map(
          (x) => `Block ${x.label}: height ${x.header.height}, parent ${label(x.header.prevHash)}, ${x.header.bits} zero bits`,
        ),
        `The node currently follows ${label(currentTip)}, which it saw first. Then it learns about the other branches.`,
        'Say which tip it follows now, which blocks it disconnects and which it connects.',
      ),
      spec: { kind: 'fork-choice', mode: 'reorg', blocks, currentTip },
      reference: { kind: 'fork-choice', mode: 'reorg', tip, ...moved },
      grade(a) {
        const chosen = a.tip === tip
        return {
          findings: {
            'selects-tip': met(chosen),
            'traces-reorg': met(
              chosen && sameSet(a.disconnected, moved.disconnected) && sameSet(a.connected, moved.connected),
            ),
          },
          errorCode:
            a.tip === longest.at(-1)!.id
              ? 'PW_LONGEST_BY_COUNT'
              : tied && a.tip === short.at(-1)!.id
                ? 'PW_TIE_REORGS'
                : null,
        }
      },
    }
  },
}

/** Event indexes where the private branch first ties and first beats the public one. */
function raceMilestones(miners: readonly ('honest' | 'attacker')[]) {
  let lead = 0
  let tie: number | null = null
  for (const [i, miner] of miners.entries()) {
    lead += miner === 'attacker' ? 1 : -1
    if (lead > 0) return { tie, ahead: i }
    if (lead === 0) tie ??= i
  }
  return { tie, ahead: null }
}

export const privateForkRace: ScenarioFamily<Race> = {
  accepts: (a): a is Race => a.kind === 'fork-choice' && a.mode === 'race',
  build(seed) {
    const r = seededRandom(seed)
    const bits = r.int(3, 5)
    const forkPoint = extend(r, null, 'G', bits)
    // Redraw until the branches tie before either outcome, since the tie is what separates the two rules.
    let miners: ('honest' | 'attacker')[]
    do {
      miners = ['honest', 'honest', ...Array.from({ length: r.int(6, 9) }, () => r.pick(['honest', 'attacker'] as const))]
    } while (raceMilestones(miners).tie === null)
    const { tie, ahead } = raceMilestones(miners)

    const heads = { honest: forkPoint, attacker: forkPoint }
    const count = { honest: 0, attacker: 0 }
    const events = miners.map((miner) => {
      const block = extend(r, heads[miner], `${miner === 'honest' ? 'H' : 'X'}${++count[miner]}`, bits)
      heads[miner] = block
      return { miner, block }
    })
    const reversed =
      ahead === null ? [] : events.slice(0, ahead + 1).filter((e) => e.miner === 'honest').map((e) => e.block.id)
    return {
      title: 'When does the hidden branch win?',
      alt: lines(
        `From block G, honest miners publish their blocks while an attacker mines in secret. Every block carries ${blockWork({ bits })} units of work.`,
        'Blocks in the order they were found:',
        events.map((e, i) => `${i}. ${e.miner === 'honest' ? 'honest' : 'attacker (hidden)'}: ${e.block.label}`),
        'After which event can the attacker first publish and make nodes switch? Which honest blocks are undone then? Answer "never" if it cannot happen here.',
      ),
      spec: { kind: 'fork-choice', mode: 'race', forkPoint: forkPoint.id, events },
      reference: { kind: 'fork-choice', mode: 'race', publishAfter: ahead, reversed },
      grade(a) {
        const timed = a.publishAfter === ahead
        return {
          findings: {
            'reorg-threshold': met(timed),
            'reversed-blocks': met(timed && sameSet(a.reversed, reversed)),
          },
          errorCode: !timed && a.publishAfter === tie ? 'PW_TIE_REORGS' : null,
        }
      },
    }
  },
}
