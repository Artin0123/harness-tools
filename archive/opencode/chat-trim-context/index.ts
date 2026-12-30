// chat-trim-context — OpenCode v2 plugin. Strips built-in host instructions
// that have no config switch (date, environment, temp-dir) from the chat
// agent's system prompt before each model request.
//
// Filters the structured `metadata.experimental.instructions` entries by stable
// instruction key (`core/date`, `core/environment`, `core/temp-dir`) and
// rejoins the remaining entries. Model identity (`-opencode.prompt.identity`)
// and MCP guidance (`core/mcp-guidance`, emitted only when MCP tools are
// enabled) are left to OpenCode's own switches.
// Mechanism and version evidence: ../../docs/spec.md §2.
const define = <T>(plugin: T): T => plugin

const STRIP_KEYS = new Set([
  "core/date",
  "core/environment",
  "core/temp-dir",
])

export default define({
  id: "chat.trim-context",
  async setup(ctx: any) {
    if (typeof ctx?.session?.hook !== "function") return; // inert if the hook surface is absent (never guess)
    for (const name of ["context", "compaction", "generate"] as const) {
      await ctx.session.hook(name, (event) => {
        if (event.agent !== "chat") return
        event.system = event.system.flatMap((part, index) => {
          if (index === 0 || part.type !== "text") return [part]
          const instructions = part?.metadata?.experimental?.instructions
          if (!Array.isArray(instructions)) return [part]
          const kept = instructions.filter(
            (entry: any) => typeof entry?.key === "string" && !STRIP_KEYS.has(entry.key),
          )
          const text = kept.map((entry: any) => entry.text).join("\n\n").trim()
          if (!text) return []
          return [{
            ...part,
            text,
            metadata: {
              ...part.metadata,
              experimental: { ...part.metadata.experimental, instructions: kept },
            },
          }]
        })
      })
    }
  },
})
