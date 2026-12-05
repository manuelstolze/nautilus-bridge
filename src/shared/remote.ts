// Splits an https://, ssh://, or user@host:path remote into its host and
// repository path, without a trailing `.git`.
export function remoteLocation(remote: string): { host: string; path: string } | undefined {
  const match =
    /^https:\/\/([^/@]+)\/(.+)$/.exec(remote) ??
    /^ssh:\/\/(?:[^/@]+@)?([^/]+)\/(.+)$/.exec(remote) ??
    /^[^/@:\s]+@([^/@:\s]+):(.+)$/.exec(remote);
  if (!match) return undefined;
  return {
    host: match[1].replace(/:\d+$/, "").toLowerCase(),
    path: match[2].replace(/^\/+/, "").replace(/\.git$/, ""),
  };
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

// The host and path of a remote for the web: an https:// remote may carry a
// user, which the web address leaves out, and any remote a trailing slash.
function webLocation(remote: string): { host: string; path: string } | undefined {
  const location = remoteLocation(remote.replace(/^https:\/\/[^/@]+@/, "https://").replace(/\/+$/, ""));
  return location?.path ? location : undefined;
}

// The web address of a remote's repository, https://<host>/<path>, without the
// user, the port, or `.git`; undefined for a remote of unknown form.
export function webBase(remote: string): string | undefined {
  const location = webLocation(remote);
  return location && `https://${location.host}/${location.path}`;
}

// A permalink to a file at a commit: /blob/ on github.com and /-/blob/ on any
// other host, which is taken to be GitLab (ADR 0010).
export function documentLink(remote: string, commit: string, path: string): string | undefined {
  const location = webLocation(remote);
  if (!location) return undefined;
  const blob = toolForHost(location.host) === "gh" ? "blob" : "-/blob";
  const file = path.split("/").map(encodeURIComponent).join("/");
  return `https://${location.host}/${location.path}/${blob}/${encodeURIComponent(commit)}/${file}`;
}
