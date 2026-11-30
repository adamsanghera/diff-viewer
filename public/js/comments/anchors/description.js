/** Threads on a passage of a branch's or a stack's description, rendered above its diff. */
import { $, state } from "../../state.js";
import { markOf, placedThreads } from "../model.js";
import { blockAnchors } from "../../../shared/comments/blocks.js";

export const descriptionBlocks = blockAnchors({ root: () => $("#description-body"), name: "dv-description" });

export const description = {
  kinds: ["description"],
  /** Beside its passage, or with the whole-branch threads under the description while threads are inline. */
  where: (t, { inline }) => (inline ? "branch" : "margin"),
  target: (t) => descriptionBlocks.target(t),
  scrollTarget: (t) => descriptionBlocks.blockByIndex(t.blockIndex) ?? $("#description"),
  paint() {
    descriptionBlocks.paint(
      placedThreads().filter((t) => t.kind === "description"),
      state.comments.active,
      markOf,
    );
  },
};
