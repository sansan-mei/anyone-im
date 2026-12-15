export type VerificationState = 'checking' | 'uncertain' | 'verified'
type Options = {
  ownerId: string
  check: () => Promise<{ user: { id: string } | null }>
  isCurrent: () => boolean
  hold: () => void
  resume: () => void
  invalidate: () => void
  onState: (state: VerificationState) => void
  // Passive triggers (focus/visibility) skip the check while the last successful
  // verification is younger than this. Explicit/online/retry calls always check.
  freshMs?: number
  now?: () => number
}

// A reversible identity hold is not a logout: keep the workspace/cache mounted,
// but allow no protected work until the cookie-authoritative identity is known.
export function createSessionRevalidator(options: Options) {
  let disposed = false
  let flight: Promise<void> | undefined
  const now = options.now ?? (() => Date.now())
  // The caller creates the revalidator right after a successful /session, so start fresh.
  let verifiedAt = now()
  const current = () => !disposed && options.isCurrent()
  return {
    revalidate: (passive = false): Promise<void> => {
      if (!current()) return Promise.resolve()
      if (flight) return flight
      if (passive && options.freshMs && now() - verifiedAt < options.freshMs) return Promise.resolve()
      options.hold()
      options.onState('checking')
      const pending = Promise.resolve().then(options.check).then(session => {
        // Release before publishing: a focus/retry triggered during completion
        // must start a new check, not join an already-settled promise.
        if (flight === pending) flight = undefined
        if (!current()) return
        if (session.user?.id !== options.ownerId) { options.invalidate(); return }
        verifiedAt = now()
        options.resume()
        options.onState('verified')
      }, error => {
        if (flight === pending) flight = undefined
        if (!current()) return
        const failure = error as { status?: number; code?: string } | null
        if (failure?.status === 401 || failure?.code === 'SESSION_CHANGED') options.invalidate()
        else options.onState('uncertain')
      })
      flight = pending
      return pending
    },
    dispose: () => { disposed = true },
  }
}
