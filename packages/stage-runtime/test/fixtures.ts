import type { DeclarativeSceneSpec } from '../src/index.ts'

/** A five-voter partition scene: two SVG groups, a range, a toggle and a semantic emit. */
export function partitionScene(): DeclarativeSceneSpec {
  return {
    kind: 'declarative',
    version: 1,
    title: 'Five voters, one partition',
    alt: 'Five voter nodes in a row. A slider moves the partition line; nodes left of it form one component.',
    state: { split: 2, showLabels: true, n: 5 },
    root: {
      type: 'div',
      direction: 'column',
      gap: 12,
      children: [
        {
          type: 'svg',
          viewBox: [0, 0, 500, 160],
          label: 'Voter row',
          children: [
            { type: 'rect', x: 0, y: 0, width: 500, height: 160, rx: 12, fill: 'quiet' },
            ...[0, 1, 2, 3, 4].map((i) => ({ type: 'circle' as const, cx: 60 + i * 95, cy: 80, r: 24, fill: 'surface' as const, stroke: 'ink' as const, strokeWidth: 2 })),
            { type: 'line', x1: { $state: 'split', scale: 95, offset: 12 }, y1: 20, x2: { $state: 'split', scale: 95, offset: 12 }, y2: 140, stroke: 'accent', strokeWidth: 3 },
            {
              type: 'g',
              show: { $state: 'showLabels', eq: true },
              transform: { translate: [0, 135] },
              children: [{ type: 'text', x: 250, y: 0, anchor: 'middle', text: { $state: 'split', prefix: 'left: ', suffix: ' voters' } }],
            },
            { type: 'path', d: 'M10 10 L 40 10 L 25 30 Z', fill: '#a74527' },
          ],
        },
        {
          type: 'div',
          direction: 'row',
          gap: 8,
          align: 'center',
          children: [
            { type: 'range', text: 'Partition after voter', bind: 'split', min: 1, max: 4, step: 1, emit: 'partition' },
            { type: 'button', text: 'Labels', variant: 'ghost', actions: [{ toggle: 'showLabels' }] },
            { type: 'button', text: 'Record split', actions: [{ emit: { op: 'partition', data: { left: { $state: 'split' }, total: 5 } } }] },
            { type: 'span', text: 'Nothing is graded here.', tone: 'muted', size: 'sm' },
          ],
        },
      ],
    },
  }
}

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
