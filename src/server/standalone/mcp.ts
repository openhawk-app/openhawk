import type { ToolContext } from "@every-app/sdk/server";
import { ToolError } from "@every-app/sdk/server";
import type { CallToolResult } from "@modelcontextprotocol/server";
import {
  createMcpHandler,
  McpServer,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import { Effect, Struct } from "effect";
import { SecureRandom } from "effect/crypto";

import { TOOL_INSTRUCTIONS } from "../tools/index.ts";
import type { AgentTool } from "../tools/run.ts";

const SERVER = { name: "openhawk", title: "OpenHawk", version: "1.0.0" };

type Caller = Omit<ToolContext, "callId">;

const text = (value: string): CallToolResult => ({
  content: [{ type: "text", text: value }],
});

const succeeded = (value: unknown) =>
  text(typeof value === "string" ? value : JSON.stringify(value));

const failed = (name: string, callId: string, cause: unknown) =>
  cause instanceof ToolError
    ? Effect.succeed({ ...text(cause.message), isError: true })
    : Effect.as(
        Effect.logError("tool call failed", { tool: name, callId, cause }),
        {
          ...text(`Internal error in openhawk (ref ${callId})`),
          isError: true,
        },
      );

const register = <Input>(
  server: McpServer,
  name: string,
  tool: AgentTool<Input>,
  caller: Caller,
) => {
  const { "~standard": standard } = tool.input;
  return server.registerTool(
    name,
    {
      title: tool.title,
      description: tool.description,
      inputSchema: {
        "~standard": {
          ...standard,
          validate: (value: unknown) => standard.validate(value),
        },
      },
      annotations: {
        readOnlyHint: tool.risk === "read",
        destructiveHint: tool.destructive ?? false,
        idempotentHint: tool.idempotent ?? false,
        openWorldHint: tool.openWorld ?? false,
      },
    },
    (input) => {
      const callId = SecureRandom.uuidV4Unsafe();
      return Effect.runPromise(
        Effect.promise(() =>
          Promise.resolve(tool.handler(input, { ...caller, callId })),
        ).pipe(
          Effect.map(succeeded),
          Effect.catchDefect((defect) => failed(name, callId, defect)),
        ),
      );
    },
  );
};

type AgentTools<Inputs> = {
  readonly [Name in keyof Inputs]: AgentTool<Inputs[Name]>;
};

export const serveMcp = <Inputs extends Record<string, unknown>>(
  tools: AgentTools<Inputs>,
  caller: Caller,
): Promise<Response> => {
  const { request } = caller;
  const foreign = originValidationResponse(request, [
    new URL(request.url).hostname,
  ]);
  if (foreign !== undefined) {
    return Promise.resolve(foreign);
  }
  const handler = createMcpHandler(() => {
    const server = new McpServer(SERVER, {
      instructions: TOOL_INSTRUCTIONS,
      capabilities: { tools: { listChanged: false } },
    });
    for (const name of Struct.keys(tools)) {
      register(server, name, tools[name], caller);
    }
    return server;
  });
  return handler.fetch(request);
};
