import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { AgentSession, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export default function trimContext(pi: ExtensionAPI) {
  let restore: (() => void) | undefined;
  pi.on("session_start", async (_, ctx) => {
    restore?.();
    restore = await installPreview(ctx);
  });
  pi.on("session_shutdown", () => { restore?.(); });

  pi.on("context_with_system", ({ messages }) => {
    for (const message of messages) {
      if (message.role !== "system" || !message.sections) continue;
      delete message.sections.model;
      delete message.sections.cwd;
    }
    return { messages };
  });
}

// Pi Web reads state.systemPrompt before any request hooks run. Resolve the
// owning session synchronously, restoring the shared getter before yielding.
async function installPreview(ctx: ExtensionContext) {
  if (!ctx.hasUI) return;
  const { AgentSession, getPackageDir } = await import("@earendil-works/pi-coding-agent");
  const proto = AgentSession.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "systemPrompt");
  if (!descriptor?.configurable || !descriptor.get) return;
  const original = descriptor.get;
  let session: AgentSession | undefined;
  try {
    Object.defineProperty(proto, "systemPrompt", {
      ...descriptor,
      get(this: AgentSession) {
        if (this.sessionManager === ctx.sessionManager) session = this;
        return original.call(this);
      },
    });
    ctx.getSystemPrompt();
  } finally {
    Object.defineProperty(proto, "systemPrompt", descriptor);
  }
  if (!session) return;
  const owner = session;
  const state = owner.agent.state;
  const saved = Object.getOwnPropertyDescriptor(state, "systemPrompt");
  if (!saved?.configurable) return;
  const { getCurrentSystemMessage, getSystemMessageText } = await import("@earendil-works/pi-ai");
  const renderer = join(getPackageDir(), "dist/core/system-prompt.js");
  const { buildSystemPromptState } = await import(pathToFileURL(renderer).href);
  Object.defineProperty(state, "systemPrompt", {
    ...saved,
    get() {
      const current = getCurrentSystemMessage(state.messages);
      const prompt = current?.sections || current?.content ? current :
        buildSystemPromptState(owner.extensionRunner.createCommandContext().getSystemPromptOptions());
      const sections = { ...prompt.sections };
      delete sections.model;
      delete sections.cwd;
      return getSystemMessageText({ ...prompt, sections });
    },
  });
  return () => Object.defineProperty(state, "systemPrompt", saved);
}
