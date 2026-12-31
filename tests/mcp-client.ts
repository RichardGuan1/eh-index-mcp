import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { onTestFinished } from "vitest";
import { createServer } from "../src/server.js";
import type { EhBackend } from "../src/server/backend.js";
import { selectTools } from "../src/server/toolsets.js";

export async function connectMcp(backend: Partial<EhBackend> = {}, env?: Record<string, string>) {
  const server = createServer(backend as EhBackend, env && selectTools(env));
  const client = new Client({ name: "test-client", version: "1.0.0" });
  onTestFinished(async () => {
    await Promise.all([client.close(), server.close()]);
  });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
  return client;
}
