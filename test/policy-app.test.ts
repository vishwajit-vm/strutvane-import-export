/**
 * Where the model's policy comes from when the caller passes none: the running app's
 * `PolicyRegistry` (the container token). The app is stubbed here, because only the lookup is
 * under test; the policy rules themselves run on a real database in `policy.test.ts`.
 */
import type { Actor } from '@strutvane/framework/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { actorAccess } from '../src/access.ts'
import { isImportExportError } from '../src/errors.ts'
import { withModelPolicy } from '../src/policy.ts'
import { Contact } from './helpers/db.ts'

const state = vi.hoisted(() => ({ bound: true, discovered: [] as string[] }))

vi.mock('@strutvane/framework', async (importOriginal) => {
  const real = await importOriginal<typeof import('@strutvane/framework')>()
  const registry = {
    async discover(model: { readonly name: string }) {
      state.discovered.push(model.name)
      return { viewAny: () => false }
    },
  }
  return {
    ...real,
    app: () => ({
      container: {
        has: (token: unknown) => state.bound && token === real.PolicyRegistryToken,
        make: () => registry,
      },
    }),
  }
})

const actor: Actor = { id: 'u1', type: 'user', roles: [], attrs: {} }
const can = { import: true, update: true, export: true }

beforeEach(() => {
  state.bound = true
  state.discovered = []
})

describe("the running app's PolicyRegistry", () => {
  it('is asked for the model when no policies are passed', async () => {
    const access = await withModelPolicy(actorAccess(actor, can), Contact)
    expect(state.discovered).toEqual(['Contact'])
    // Its policy refuses viewAny, create and update: nothing is left of the wide grant.
    expect(access.kind === 'actor' && access.can).toEqual({
      import: false,
      update: false,
      export: false,
    })
  })

  it('an app without one refuses an actor', async () => {
    state.bound = false
    await expect(withModelPolicy(actorAccess(actor, can), Contact)).rejects.toSatisfy((e) =>
      isImportExportError(e, 'policy_required'),
    )
  })
})
