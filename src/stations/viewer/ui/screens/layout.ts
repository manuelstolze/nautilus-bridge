// Draws a screen's layout of filled surfaces between the tab bar and the
// status bar.

import type React from "react";
import { Box } from "ink";
import { h, Surface } from "../parts.ts";
import type { LayoutView, ScreenView, ViewState } from "../../view.ts";
import { ScreenFrame } from "./frame.ts";

export function Layout({ view, color }: { view: LayoutView; color: boolean }): React.ReactElement {
  if ("lines" in view) return h(Surface, { ...view, color });
  return h(
    Box,
    { flexDirection: view.direction, width: Math.max(0, view.width), height: Math.max(0, view.height), flexShrink: 0 },
    ...view.children.map((child, index) => h(Layout, { key: index, view: child, color })),
  );
}

export function LayoutScreen({ state, view }: { state: ViewState; view: ScreenView }): React.ReactElement {
  return h(ScreenFrame, { state, help: view.help }, h(Layout, { view: view.body, color: state.color }));
}
