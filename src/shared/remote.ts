// Splits an https://, ssh://, or user@host:path remote into its host and
// repository path, without a trailing `.git`.
export function remoteLocation(remote: string): { host: string; path: string } | undefined {
  const match = /^https:\/\/([^/@]+)\/(.+)$/.exec(remote)
    ?? /^ssh:\/\/(?:[^/@]+@)?([^/]+)\/(.+)$/.exec(remote)
    ?? /^[^/@:\s]+@([^/@:\s]+):(.+)$/.exec(remote);
  if (!match) return undefined;
  return { host: match[1].replace(/:\d+$/, "").toLowerCase(), path: match[2].replace(/^\/+/, "").replace(/\.git$/, "") };
}

export type HostTool = "gh" | "glab";

// The tool that reaches a remote's host: gh for github.com, glab for any other
// host (ADR 0010), and undefined for a remote of unknown form.
export function hostTool(remote: string): HostTool | undefined {
  const location = remoteLocation(remote);
  return location && toolForHost(location.host);
}

export function toolForHost(host: string): HostTool {
  return host === "github.com" ? "gh" : "glab";
}
