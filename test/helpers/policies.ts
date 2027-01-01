/**
 * Class policies for the suites. Most suites test the grants (PermissionProvider rules, field
 * rules, filters), so they give the model an **open** policy that narrows nothing; the policy's own
 * rules are tested in `policy.test.ts`.
 */
import type { Policy } from '@strutvane/framework'
import type { Access } from '../../src/access.ts'
import type { ModelLike } from '../../src/model/columns.ts'
import { type ModelPolicies, withModelPolicy } from '../../src/policy.ts'

/** A policy that allows every row and every ability: only the grants decide. */
export const OPEN_POLICY: Policy<unknown> = Object.freeze({
  viewAny: () => true,
  view: () => true,
  viewScope: () => true,
  create: () => true,
  update: () => true,
})

/** Policies by model class name; a model not listed has none (deny by default). */
export function policiesOf(byName: Readonly<Record<string, Policy<unknown>>>): ModelPolicies {
  return {
    discover: async (model) => (Object.hasOwn(byName, model.name) ? byName[model.name] : undefined),
  }
}

/** Every model gets {@link OPEN_POLICY}. */
export const OPEN_POLICIES: ModelPolicies = { discover: async () => OPEN_POLICY }

/**
 * An access with the open policy applied for `model`, ready for the engines.
 *
 * @example
 * const access = await openFor(actorAccess(actor, can), Contact)
 */
export async function openFor(access: Access | Promise<Access>, model: ModelLike): Promise<Access> {
  return withModelPolicy(await access, model, OPEN_POLICIES)
}
