import * as Schema from "effect/Schema"

import { DeviceTarget, deviceTargets } from "@openbelt/model"

export { DeviceTarget, deviceTargets }

export const isDeviceTarget = Schema.is(DeviceTarget)

export type DeviceApp = { name: string; title: string | null; target: DeviceTarget }
