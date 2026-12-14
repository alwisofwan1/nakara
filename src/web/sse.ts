import type { Context } from "hono";
import {
  type SSEStreamingApi,
  streamSSE as honoStreamSSE,
} from "hono/streaming";

/**
 * Hono's streamSSE, keeping `no-transform`: Hono resets Cache-Control to
 * `no-cache`, and a gzip middleware in front (code-server's) then buffers the
 * stream until it closes, so no event or heartbeat reaches the tab.
 */
export const streamSSE = (
  c: Context,
  cb: (stream: SSEStreamingApi) => Promise<void>,
): Response => {
  c.header("X-Accel-Buffering", "no");
  const response = honoStreamSSE(c, cb);
  response.headers.set("Cache-Control", "no-cache, no-transform");
  return response;
};
