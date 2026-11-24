// The watcher log screen, opened with l.

import type React from "react";
import { h } from "../parts.ts";
import { logView, type ViewState } from "../../view.ts";
import { LayoutScreen } from "./layout.ts";

export function LogScreen({ state }: { state: ViewState }): React.ReactElement {
  return h(LayoutScreen, { state, view: logView(state) });
}
