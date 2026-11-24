// The frame every viewer screen shares: the tab bar on the first row, the
// screen's surfaces, the warning line when there is a warning, and the status
// bar last.

import type React from "react";
import { Box } from "ink";
import { h, Line, Panel, TabBar, WarningLine, type Tab } from "../parts.ts";
import { screenTab, warningMessage, type SingleView, type ViewState } from "../../view.ts";

export const VIEWER_TABS: Tab[] = [
  { label: "Changes" },
  { key: "l", label: "Log" },
  { key: "r", label: "Readiness" },
];

// help is the status bar's text, which view.ts builds with statusBarText.
export type ScreenFrameProps = { state: ViewState; help: string; children?: React.ReactNode };

export function ScreenFrame({ state, help, children }: ScreenFrameProps): React.ReactElement {
  const warning = warningMessage(state);
  return h(
    Box,
    { flexDirection: "column", width: Math.max(0, state.width), height: Math.max(1, state.height), overflow: "hidden" },
    h(TabBar, { tabs: VIEWER_TABS, active: screenTab(state), width: state.width, color: state.color }),
    children,
    warning === undefined ? null : h(WarningLine, { message: warning, width: state.width, color: state.color }),
    h(Line, { text: help, width: state.width }),
  );
}

// A screen with one panel over the whole width between the tab bar and the
// help line.
export function PanelScreen({ state, view }: { state: ViewState; view: SingleView }): React.ReactElement {
  return h(
    ScreenFrame,
    { state, help: view.help },
    h(Panel, { ...view.panel, width: view.width, height: view.height, color: state.color }),
  );
}
