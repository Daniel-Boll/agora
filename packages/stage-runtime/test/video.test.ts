import { describe, expect, it } from 'vitest'
import { VideoCheckpointSpec, assertNoLeak, toPublicVideoSpec, type VideoCheckpointSpec as Spec } from '../src/index.ts'

const spec: Spec = {
  kind: 'video-checkpoint',
  title: 'Leader election under partition',
  alt: 'Five servers split two and three; the clip pauses before showing which side elects a leader.',
  posterUrl: '/api/media/raft-partition/poster.webp',
  captionsVtt: 'WEBVTT\n\n00:00.000 --> 00:04.000\nFive servers, one term.\n',
  transcript: 'Five servers share term 7. The network splits two from three.',
  preCheckpointSrc: '/api/media/raft-partition/pre.mp4',
  postCheckpointSrc: '/api/media/raft-partition/post.mp4',
  postTranscript: 'Only the three-node side can gather a majority of the original five.',
  checkpointSec: 18,
  durationSec: 42,
  question: 'Which side can elect a leader, and why?',
}

describe('toPublicVideoSpec', () => {
  it('withholds the post-checkpoint source and transcript until unlocked', () => {
    const locked = toPublicVideoSpec(spec, false)
    expect(locked.unlocked).toBe(false)
    expect('postCheckpointSrc' in locked).toBe(false)
    expect('postTranscript' in locked).toBe(false)
    const wire = JSON.stringify(locked)
    expect(wire).not.toContain('post.mp4')
    expect(wire).not.toContain('three-node side')
    expect(locked.preCheckpointSrc).toBe(spec.preCheckpointSrc)
  })

  it('treats only the boolean true as unlocked', () => {
    expect(toPublicVideoSpec(spec, 'yes' as unknown as boolean).unlocked).toBe(false)
    expect(toPublicVideoSpec(spec, 1 as unknown as boolean).unlocked).toBe(false)
  })

  it('releases the post segment after prediction lock', () => {
    const open = toPublicVideoSpec(spec, true)
    expect(open.unlocked).toBe(true)
    if (open.unlocked) expect(open.postCheckpointSrc).toBe(spec.postCheckpointSrc)
  })

  it('detects a leaked locked payload on the client', () => {
    expect(() => assertNoLeak(toPublicVideoSpec(spec, false))).not.toThrow()
    expect(() => assertNoLeak({ ...toPublicVideoSpec(spec, false), postCheckpointSrc: '/x.mp4' })).toThrow()
  })
})

describe('VideoCheckpointSpec', () => {
  it('rejects URLs, traversal and a checkpoint outside the clip', () => {
    expect(VideoCheckpointSpec.safeParse({ ...spec, preCheckpointSrc: 'https://cdn.example/x.mp4' }).success).toBe(false)
    expect(VideoCheckpointSpec.safeParse({ ...spec, preCheckpointSrc: '//cdn.example/x.mp4' }).success).toBe(false)
    expect(VideoCheckpointSpec.safeParse({ ...spec, posterUrl: '/api/media/../secret' }).success).toBe(false)
    expect(VideoCheckpointSpec.safeParse({ ...spec, checkpointSec: 42 }).success).toBe(false)
    expect(VideoCheckpointSpec.safeParse({ ...spec, postCheckpointSrc: spec.preCheckpointSrc }).success).toBe(false)
    expect(VideoCheckpointSpec.safeParse({ ...spec, extra: 1 }).success).toBe(false)
  })
})
