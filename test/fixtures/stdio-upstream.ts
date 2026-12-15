// A fake upstream run as its own process. Its identity comes from the MOCK_IDENTITY
// env var, which the gateway sets per account (auth: env).
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMockUpstream } from "./mockUpstream.js";

await createMockUpstream(process.env.MOCK_IDENTITY ?? "nobody").connect(new StdioServerTransport());
