// In-process event bus that feeds the Server-Sent Events stream (/events).
import { EventEmitter } from "node:events";

export type JobEvent = { type: "new" | "analyzed" | "failed"; id: number };

const bus = new EventEmitter();
bus.setMaxListeners(0); // one listener per open browser tab

export function emitJobEvent(e: JobEvent): void {
  bus.emit("job", e);
}

export function onJobEvent(fn: (e: JobEvent) => void): () => void {
  bus.on("job", fn);
  return () => bus.off("job", fn);
}
