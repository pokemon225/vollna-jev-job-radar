// In-process event bus that feeds the Server-Sent Events stream (/events).
import { EventEmitter } from "node:events";

// software: Jev's verdict, set on "analyzed" (true/false). Not set on "new" (not analyzed yet)
// or "failed" (unknown; failed jobs stay on the board, so pages treat them like software).
export type JobEvent = { type: "new" | "analyzed" | "failed"; id: number; software?: boolean };

const bus = new EventEmitter();
bus.setMaxListeners(0); // one listener per open browser tab

export function emitJobEvent(e: JobEvent): void {
  bus.emit("job", e);
}

export function onJobEvent(fn: (e: JobEvent) => void): () => void {
  bus.on("job", fn);
  return () => bus.off("job", fn);
}
