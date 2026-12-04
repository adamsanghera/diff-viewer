/**
 * The path this worktree's pages are served under, "" when they sit at the
 * server's root. The server writes it into each page's
 * <meta name="galley-base">, and every request a page makes, and every link
 * it draws to another page, starts with it. Shared modules (/static/) are
 * the exception: one copy serves every worktree. Outside a page, as in
 * node tests, it is "".
 */
export const BASE = globalThis.document?.querySelector('meta[name="galley-base"]')?.content ?? "";
