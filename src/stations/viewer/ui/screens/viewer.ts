// The root of the viewer's Ink tree: ViewerApp draws the screen for the
// state inside an error boundary.

import React from "react";
import { h } from "../parts.ts";
import { layoutFor, type ViewState } from "../../view.ts";
import { ListScreen } from "./list.ts";
import { LogScreen } from "./log.ts";
import { ReaderScreen } from "./reader.ts";
import { SettingsScreen } from "./settings.ts";
import { SplitScreen } from "./split.ts";

// Picks the screen for the viewer's state: the log, the settings, the split
// layout from 100 columns, or the single layout's list or reader.
export function ViewerScreen({ state }: { state: ViewState }): React.ReactElement {
  if (state.screen === "log") return h(LogScreen, { state });
  if (state.screen === "settings") return h(SettingsScreen, { state });
  if (layoutFor(state.width) === "split") return h(SplitScreen, { state });
  return h(state.screen === "list" ? ListScreen : ReaderScreen, { state });
}

type BoundaryProps = { onError: (error: unknown) => void; children?: React.ReactNode };

// Catches an error thrown while a screen is drawn, so the viewer can stop
// its children and restore the terminal before it reports the error.
class DrawErrorBoundary extends React.Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    this.props.onError(error);
  }

  override render(): React.ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

export type ViewerAppProps = { state: ViewState; onError: (error: unknown) => void };

export function ViewerApp({ state, onError }: ViewerAppProps): React.ReactElement {
  return h(DrawErrorBoundary, { onError }, h(ViewerScreen, { state }));
}
