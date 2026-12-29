import {
  StreamableHTTPServerTransport,
  EventStore,
} from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { ServerFactoryResponse } from "../server.js";

class InMemoryEventStore implements EventStore {
  private events: Map<string, { streamId: string; message: unknown }> = new Map();

  async storeEvent(streamId: string, message: unknown): Promise<string> {
    const eventId = randomUUID();
    this.events.set(eventId, { streamId, message });
    return eventId;
  }

  async replayEventsAfter(
    lastEventId: string,
    { send }: { send: (eventId: string, message: unknown) => Promise<void> }
  ): Promise<string> {
    const entries = Array.from(this.events.entries());
    const startIndex = entries.findIndex(([id]) => id === lastEventId);
    if (startIndex === -1) return lastEventId;
    let lastId = lastEventId;
    for (let i = startIndex + 1; i < entries.length; i++) {
      const [eventId, { message }] = entries[i];
      await send(eventId, message);
      lastId = eventId;
    }
    return lastId;
  }
}

export interface HttpAccess {
  host: string;
  token: string;
  allowedOrigins: string[];
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/**
 * Who may use the HTTP transport, from the environment. These servers run
 * commands, so the default is this machine only, and listening on any other
 * address needs a token.
 */
export function httpAccess(env: NodeJS.ProcessEnv = process.env): HttpAccess {
  const host = env.MCP_HOST || "127.0.0.1";
  const token = env.MCP_AUTH_TOKEN || "";
  if (!LOOPBACK.has(host) && !token) {
    throw new Error(
      `refusing to listen on ${host} without a login: set MCP_AUTH_TOKEN to a long random value ` +
        `and send it as "Authorization: Bearer <token>", or leave MCP_HOST unset to serve this machine only`
    );
  }
  const allowedOrigins = (env.MCP_ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  return { host, token, allowedOrigins };
}

function sameSecret(a: string, b: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/** The host name in a Host header, without its port. */
function hostName(header: string | undefined): string {
  return (header || "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
}

/**
 * Refuses a request from a web page (it carries an Origin) unless that origin
 * is allowed; one that names another host, when no token is set (a page that
 * points its own domain at 127.0.0.1); and one without the token, when it is.
 */
export function guardRequests(access: HttpAccess) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const refuse = (status: number, message: string) => {
      res.status(status).json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null });
    };
    const origin = req.headers.origin;
    if (origin && !access.allowedOrigins.includes(origin)) {
      return refuse(403, "Forbidden: origin not in MCP_ALLOWED_ORIGINS");
    }
    if (req.method === "OPTIONS") return next();
    if (!access.token) {
      if (!LOOPBACK.has(hostName(req.headers.host))) return refuse(403, "Forbidden: unexpected Host header");
      return next();
    }
    const sent = /^Bearer (.+)$/i.exec(req.headers.authorization || "")?.[1] || "";
    if (!sameSecret(sent, access.token)) {
      res.setHeader("WWW-Authenticate", "Bearer");
      return refuse(401, "Unauthorized: send MCP_AUTH_TOKEN as a bearer token");
    }
    next();
  };
}

export async function startStreamableHttp(
  createServer: () => ServerFactoryResponse,
  defaultPort: number,
  serverName: string
): Promise<void> {
  const access = httpAccess();
  const app = express();
  app.use(guardRequests(access));
  app.use(
    cors({
      origin: access.allowedOrigins,
      methods: "GET,POST,DELETE",
      preflightContinue: false,
      optionsSuccessStatus: 204,
      exposedHeaders: ["mcp-session-id", "last-event-id", "mcp-protocol-version"],
    })
  );

  const transports = new Map<string, StreamableHTTPServerTransport>();

  app.post("/mcp", async (req: Request, res: Response) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    let transport: StreamableHTTPServerTransport;

    if (sessionId && transports.has(sessionId)) {
      transport = transports.get(sessionId)!;
    } else if (!sessionId) {
      const { server, cleanup } = createServer();
      const eventStore = new InMemoryEventStore();
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        eventStore,
        onsessioninitialized: (sid: string) => {
          transports.set(sid, transport);
        },
      });
      server.server.onclose = async () => {
        const sid = transport.sessionId;
        if (sid && transports.has(sid)) {
          transports.delete(sid);
          cleanup(sid);
        }
      };
      await server.connect(transport);
      await transport.handleRequest(req, res);
      return;
    } else {
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Bad Request: No valid session ID" },
        id: req?.body?.id,
      });
      return;
    }
    await transport.handleRequest(req, res);
  });

  app.get("/mcp", async (req: Request, res: Response) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId || !transports.has(sessionId)) {
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Bad Request: No valid session ID" },
        id: req?.body?.id,
      });
      return;
    }
    const transport = transports.get(sessionId)!;
    await transport.handleRequest(req, res);
  });

  app.delete("/mcp", async (req: Request, res: Response) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId || !transports.has(sessionId)) {
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Bad Request: No valid session ID" },
        id: req?.body?.id,
      });
      return;
    }
    const transport = transports.get(sessionId)!;
    await transport.handleRequest(req, res);
  });

  const PORT = Number(process.env.PORT) || defaultPort;
  app.listen(PORT, access.host, () => {
    console.error(`${serverName} listening on ${access.host} port ${PORT}`);
  });

  process.on("SIGINT", async () => {
    for (const [sid, transport] of transports) {
      await transport.close();
      transports.delete(sid);
    }
    process.exit(0);
  });
}
