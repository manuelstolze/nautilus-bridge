// A readiness report shaped like the change owner's example: 27
// repositories, 9 ready, 11 partly ready, and 7 not checked. Every checked
// repository passes README.

import { READINESS_CHECK_NAMES, type ReadinessReport, type ReadinessStatus } from "../../../src/shared/readiness-file.ts";

// Each checked repository's marks in report order: 1 passes, 0 fails.
const CHECKED: Array<[string, string]> = [
  ["herdr-config", "111000"],
  ["nautilus-bridge", "111111"],
  ["nautilus-charts", "111111"],
  ["nautilus-library", "111110"],
  ["nautilus-logbook", "111101"],
  ["backstage-templates", "110000"],
  ["bambu-filament-import", "100000"],
  ["dotfiles", "101000"],
  ["gitops-cluster", "110001"],
  ["home-assistant-config", "100000"],
  ["homelab-ansible", "111000"],
  ["infra-terraform", "111010"],
  ["k8s-manifests", "101100"],
  ["mobile-app", "110001"],
  ["notes-site", "100000"],
  ["photo-archive", "101000"],
  ["recipe-api", "111100"],
  ["terraform-modules", "110010"],
  ["web-portfolio", "100000"],
  ["zigbee-bridge", "111001"],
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
  const required = marks.slice(0, 3).split("").filter((mark) => mark === "1").length;
  return required === 3 ? "ready" : required === 0 ? "not ready" : "partly ready";
}

export function exampleReport(checkedAt = new Date().toISOString()): ReadinessReport {
  const repositories = [
    ...CHECKED.map(([id, marks]) => ({
      id,
      status: status(marks),
      passed: marks.split("").filter((mark) => mark === "1").length,
      total: 6 as const,
      checks: READINESS_CHECK_NAMES.map((name, index) => ({
        name,
        kind: index < 3 ? "required" as const : "recommended" as const,
        passed: marks[index] === "1",
      })),
    })),
    ...NOT_CHECKED_IDS.map((id) => ({
      id,
      status: "not checked" as const,
      passed: 0,
      total: 6 as const,
      checks: READINESS_CHECK_NAMES.map((name, index) => ({
        name,
        kind: index < 3 ? "required" as const : "recommended" as const,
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
