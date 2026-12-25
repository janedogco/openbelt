import type { Page } from "playwright-core"
import type { CheckStep } from "@openbelt/model"
import {
  fillSaved,
  flowProblem,
  json,
  label,
  LOAD_TIMEOUT_MS,
  Problem,
  reason,
  settle,
  short,
  stepProblem,
  within,
} from "./steps-validate.ts"
import {
  assertAfter,
  BLOCKED_STATUS,
  type DataRequest,
  evalStep,
  expectStatus,
  probe,
  type Ran,
} from "./steps-inspect.ts"
import { actionOf } from "./steps-actions.ts"

export {
  assertAfter,
  BLOCKED_STATUS,
  type DataRequest,
  fillSaved,
  flowProblem,
  label,
  LOAD_TIMEOUT_MS,
  Problem,
  reason,
  settle,
  stepProblem,
  within,
}

export const runStep = async (
  page: Page,
  root: string,
  step: CheckStep,
  requests: () => ReadonlyArray<DataRequest>,
  stop: AbortSignal,
): Promise<Ran> => {
  const name = step.save

  if (step.action === "expect" && step.status !== undefined) {
    const line = await expectStatus(requests, step, step.status, stop)

    return { line, saved: undefined, threw: undefined }
  }

  if (step.action === "eval") return evalStep(page, step)

  const line = await actionOf(page, root, step, stop)

  if (name === undefined) return { line, saved: undefined, threw: undefined }

  const { element } = await probe(page, step.selector ?? "")

  if (element === null)
    throw new Problem(`nothing matches ${step.selector ?? ""} to save as ${name}`)

  const saved = element.text === "" && element.value !== null ? element.value : element.text

  return { line: ` (saved as ${name}: ${json(short(saved, 200))})`, saved, threw: undefined }
}
