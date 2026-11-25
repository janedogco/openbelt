// The kernel's waits (events.ts) in their Effect flavors, as platform code writes them: Runtime.away, Runtime.idle, Runtime.tell,
// Runtime.holdingTimeout. One away per event at a time; waits side by side go inside one away block.
export {
  awayE as away,
  holdingTimeoutE as holdingTimeout,
  idleE as idle,
  tellE as tell,
  yieldOnFetch,
} from "./events.ts"
