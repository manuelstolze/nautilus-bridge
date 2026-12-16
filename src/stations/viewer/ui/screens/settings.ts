// The watcher settings screen, opened with ",". It shows the values that
// `bridge settings --json` last reported, the edit in progress, and the
// message line; the viewer changes nothing itself (ADR 0047).

import type React from "react";
import type { SettingsReport } from "../../../../shared/settings.ts";
import { printable } from "../../markdown.ts";
import { h } from "../parts.ts";
import { paint } from "../palette.ts";
import { headingText, pillText, stripText } from "../style.ts";
import {
  column,
  screenArea,
  stateHelpLine,
  wrapLine,
  SETTING_NAMES,
  SETTINGS_CHOICE_HELP,
  SETTINGS_HELP,
  SETTINGS_NUMBER_HELP,
  type ScreenView,
  type SettingName,
  type ViewState,
} from "../../view.ts";
import { LayoutScreen } from "./layout.ts";

export const SETTING_LABELS: Record<SettingName, string> = {
  maxAgents: "Max agents",
  maxReviews: "Max reviews",
  interval: "Interval",
  harnessType: "Harness type",
  harnessModel: "Harness model",
  delegateUntargeted: "Delegate untargeted",
};

export function SettingsScreen({ state }: { state: ViewState }): React.ReactElement {
  return h(LayoutScreen, { state, view: settingsView(state) });
}

// The settings over the whole screen: a strip with the title, then one row
// per setting, the edit in progress below its row, and the message line.
export function settingsView(state: ViewState): ScreenView {
  const { width, height } = screenArea(state);
  const strip = stripText(
    ` ${headingText("Watcher settings", "only", state.color)}`,
    state.settingsRunning ? pillText("bridge settings…", "info", state.color) : "",
    width,
    "surface1",
    state.color,
  );
  return {
    body: column(width, height, [
      { lines: [strip], width, height: Math.min(1, height), tone: "surface1", padding: 0 },
      {
        lines: settingsLines(state, Math.max(1, width - 2)),
        width,
        height: Math.max(0, height - 1),
        tone: "surface0",
        padding: 1,
      },
    ]),
    help: settingsHelp(state),
  };
}

// The keys of the screen, or of the edit in progress, which Esc cancels.
function settingsHelp(state: ViewState): string {
  const edit = state.settingsEdit;
  if (!edit) return stateHelpLine(state, SETTINGS_HELP, "Esc/q back");
  return stateHelpLine(state, edit.kind === "number" ? SETTINGS_NUMBER_HELP : SETTINGS_CHOICE_HELP, "Esc cancel");
}

const LABEL_WIDTH = 21;

export function settingsLines(state: ViewState, width: number): string[] {
  const report = state.settings;
  const lines: string[] = [];
  if (report) {
    SETTING_NAMES.forEach((setting, index) => {
      const selected = index === state.settingsRow;
      const marker = selected ? "▸ " : "  ";
      const label = SETTING_LABELS[setting].padEnd(LABEL_WIDTH);
      const typed = editValue(state, setting);
      const value = typed ?? settingValue(report, setting);
      const mark =
        typed === undefined && isDefault(report, setting) ? ` ${paint("(default)", ["dim"], state.color)}` : "";
      const text = `${marker}${label}${value}${mark}`;
      lines.push(selected ? paint(text, ["bold"], state.color) : text);
      lines.push(...choiceLines(state, setting));
    });
  } else if (!state.settingsMessage) {
    lines.push("Reading bridge settings…");
  }
  if (state.settingsMessage) {
    lines.push("");
    for (const line of wrapLine(printable(state.settingsMessage), width)) {
      lines.push(paint(line, ["warning"], state.color));
    }
  }
  return lines;
}

function settingValue(report: SettingsReport, setting: SettingName): string {
  switch (setting) {
    case "maxAgents":
      return String(report.max_agents);
    case "maxReviews":
      return String(report.max_reviews);
    case "interval":
      return `${report.interval} s`;
    case "harnessType":
      return printable(report.harness_type);
    case "harnessModel":
      return printable(report.harness_model);
    case "delegateUntargeted":
      return report.delegate_untargeted ? "on" : "off";
  }
}

function isDefault(report: SettingsReport, setting: SettingName): boolean {
  switch (setting) {
    case "maxAgents":
      return report.max_agents_default;
    case "maxReviews":
      return report.max_reviews_default;
    case "interval":
      return report.interval_default;
    case "harnessType":
      return report.harness_type_default;
    case "harnessModel":
      return report.harness_model_default;
    case "delegateUntargeted":
      return report.delegate_untargeted_default;
  }
}

// The typed number in place of the value while it is edited.
function editValue(state: ViewState, setting: SettingName): string | undefined {
  const edit = state.settingsEdit;
  if (edit?.kind !== "number" || edit.setting !== setting) return undefined;
  return `[${edit.text}▏]`;
}

// The allowed values below the row whose choice is open. The model choice
// after a harness type switch shows below the harness type row.
function choiceLines(state: ViewState, setting: SettingName): string[] {
  const edit = state.settingsEdit;
  if (!edit || edit.kind === "number") return [];
  const owner = edit.kind === "model-for-type" ? "harnessType" : edit.setting;
  if (owner !== setting) return [];
  const heading =
    edit.kind === "model-for-type"
      ? [`    Model for ${printable(edit.harnessType)} (the saved model is not valid):`]
      : [];
  return [
    ...heading,
    ...edit.options.map((option, index) => {
      const text = `    ${index === edit.index ? "▸" : " "} ${printable(option)}`;
      return index === edit.index ? paint(text, ["accent"], state.color) : text;
    }),
  ];
}
