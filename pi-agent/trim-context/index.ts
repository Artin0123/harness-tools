// Pi can update prompt sections mid-conversation. Filter both the initial
// message and later patches on the request copy, leaving tool declarations intact.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function trimContext(pi: ExtensionAPI) {
  pi.on("context_with_system", ({ messages }) => {
    for (const message of messages) {
      if (message.role !== "system" || !message.sections) continue;
      delete message.sections.model;
      delete message.sections.cwd;
    }
    return { messages };
  });
}
