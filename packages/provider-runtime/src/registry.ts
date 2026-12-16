import type { ProviderStatus, TutorProvider } from './types.ts'

export interface ProviderInfo extends ProviderStatus {
  id: string
  label: string
}

/** The installed providers and the one the learner chose. Never switches on its own. */
export class ProviderRegistry {
  readonly #providers: Map<string, TutorProvider>
  #active: string

  constructor(providers: readonly TutorProvider[], active?: string) {
    this.#providers = new Map(providers.map((p) => [p.id, p]))
    if (this.#providers.size !== providers.length) throw new Error('provider ids must be unique')
    const first = active ?? providers[0]?.id
    if (first === undefined || !this.#providers.has(first)) throw new Error(`unknown provider ${first}`)
    this.#active = first
  }

  get active(): TutorProvider {
    return this.#providers.get(this.#active)!
  }

  get(id: string): TutorProvider | undefined {
    return this.#providers.get(id)
  }

  async list(): Promise<ProviderInfo[]> {
    return Promise.all(
      [...this.#providers.values()].map(async (p) => ({ id: p.id, label: p.label, ...(await p.probe()) })),
    )
  }

  /** Switches only to a provider that answers its probe. Returns the status so the caller can explain a refusal. */
  async select(id: string): Promise<ProviderStatus | null> {
    const provider = this.#providers.get(id)
    if (!provider) return null
    const status = await provider.probe()
    if (status.available) this.#active = id
    return status
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.#providers.values()].map((p) => p.dispose?.()))
  }
}
