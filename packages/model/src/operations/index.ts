import type * as Effect from "effect/Effect"
import type { Refused } from "../errors.ts"
import { AI_OPERATIONS } from "./ai.ts"
import { APP_OPERATIONS } from "./apps.ts"
import { CONNECTION_OPERATIONS } from "./connections.ts"
import { PEOPLE_OPERATIONS } from "./people.ts"
import {
  defineOperation,
  type AnyOperationSpec,
  type OperationMethod,
  type OperationRequest,
} from "./spec.ts"
import { WORKSPACE_OPERATIONS } from "./workspace.ts"

const OPERATION_MAP = {
  ...AI_OPERATIONS,
  ...CONNECTION_OPERATIONS,
  ...APP_OPERATIONS,
  ...PEOPLE_OPERATIONS,
  ...WORKSPACE_OPERATIONS,
} as const

export const OPERATIONS: ReadonlyArray<AnyOperationSpec> = Object.values(OPERATION_MAP)

export const OPERATION_NAMES: ReadonlyArray<OperationName> = Object.keys(OPERATION_MAP).filter(
  (key): key is OperationName => key in OPERATION_MAP,
)

export type OperationName = keyof typeof OPERATION_MAP

export type OperationParams<K extends OperationName> = Parameters<
  (typeof OPERATION_MAP)[K]["request"]
>[0]

export const operationRequest = <K extends OperationName>(
  name: K,
  params: OperationParams<K>,
): Effect.Effect<OperationRequest, Refused> => OPERATION_MAP[name].decodeAndRequest(params)

export { defineOperation }

export type { AnyOperationSpec, OperationMethod, OperationRequest }
