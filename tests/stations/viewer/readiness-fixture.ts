// A readiness report shaped like the change owner's example: 27
// repositories, 5 ready, 15 partly ready, and 7 not checked. Every checked
// repository passes README, and 7 of the 20 pass the Agent skills check.

import { READINESS_CHECK_NAMES, type ReadinessReport, type ReadinessStatus } from "../../../src/shared/readiness-file.ts";

// Each checked repository's marks in report order: 1 passes, 0 fails.
const CHECKED: Array<[string, string]> = [
  ["herdr-config", "1111000"],
  ["nautilus-bridge", "1111111"],
  ["nautilus-charts", "1111111"],
  ["nautilus-library", "1111110"],
  ["nautilus-logbook", "1111101"],
  ["backstage-templates", "1100000"],
  ["bambu-filament-import", "1000000"],
  ["dotfiles", "1010000"],
  ["gitops-cluster", "1101001"],
  ["home-assistant-config", "1001000"],
  ["homelab-ansible", "1110000"],
  ["infra-terraform", "1110010"],
  ["k8s-manifests", "1010100"],
  ["mobile-app", "1100001"],
  ["notes-site", "1000000"],
  ["photo-archive", "1010000"],
  ["recipe-api", "1110100"],
  ["terraform-modules", "1100010"],
  ["web-portfolio", "1000000"],
  ["zigbee-bridge", "1110001"],
];

export const NOT_CHECKED_IDS = [
  "archive-legacy",
  "ci-templates",
  "design-assets",
  "old-blog",
  "sandbox-ui",
  "scratchpad",
  "wiki-export",
];

export const NOT_CHECKED_REASON = "Charts gives no local path or default branch";

function status(marks: string): ReadinessStatus {
  const required = marks.slice(0, 4).split("").filter((mark) => mark === "1").length;
  return required === 4 ? "ready" : required === 0 ? "not ready" : "partly ready";
}

export function exampleReport(checkedAt = new Date().toISOString()): ReadinessReport {
  const repositories = [
    ...CHECKED.map(([id, marks]) => ({
      id,
      status: status(marks),
      passed: marks.split("").filter((mark) => mark === "1").length,
      total: 7 as const,
      checks: READINESS_CHECK_NAMES.map((name, index) => ({
        name,
        kind: index < 4 ? "required" as const : "recommended" as const,
        passed: marks[index] === "1",
      })),
    })),
    ...NOT_CHECKED_IDS.map((id) => ({
      id,
      status: "not checked" as const,
      passed: 0,
      total: 7 as const,
      checks: READINESS_CHECK_NAMES.map((name, index) => ({
        name,
        kind: index < 4 ? "required" as const : "recommended" as const,
        passed: false,
      })),
      reason: NOT_CHECKED_REASON,
    })),
  ];
  const count = (value: ReadinessStatus) => repositories.filter((repository) => repository.status === value).length;
  return {
    checked_at: checkedAt,
    totals: {
      ready: count("ready"),
      partly_ready: count("partly ready"),
      not_ready: count("not ready"),
      check_failed: count("check failed"),
      not_checked: count("not checked"),
    },
    repositories,
  };
}
