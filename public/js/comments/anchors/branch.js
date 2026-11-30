/** Threads on a whole branch, or a whole stack: they sit under its description, never in the margin. */
import { $ } from "../../state.js";

export const branch = {
  kinds: ["branch"],
  where: () => "branch",
  target: () => null,
  scrollTarget: () => $("#branch-head"),
  paint() {},
};
