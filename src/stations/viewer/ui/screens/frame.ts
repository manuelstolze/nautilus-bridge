// The frame every viewer screen shares: the tab bar on the first row, the
// screen's panels, the warning line when there is a warning, and the help
// line last.

import type React from "react";
import { Box } from "ink";
import { h, HelpLine, TabBar, WarningLine, type Tab } from "../parts.ts";
import { screenTab, warningMessage, type ViewState } from "../../view.ts";

export const VIEWER_TABS: Tab[] = [
  { label: "Changes" },
  { key: "l", label: "Log" },
  { key: "r", label: "Readiness" },
];

export type ScreenFrameProps = { state: ViewState; help: string; children?: React.ReactNode };

export function ScreenFrame({ state, help, children }: ScreenFrameProps): React.ReactElement {
  const warning = warningMessage(state);
  return h(
    Box,
    { flexDirection: "column", width: Math.max(0, state.width), height: Math.max(1, state.height), overflow: "hidden" },
    h(TabBar, { tabs: VIEWER_TABS, active: screenTab(state), width: state.width, color: state.color }),
    children,
    warning === undefined ? null : h(WarningLine, { message: warning, width: state.width, color: state.color }),
    h(HelpLine, { text: help, width: state.width }),
  );
}
