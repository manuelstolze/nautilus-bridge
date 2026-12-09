import type { describeEvents } from "./watch-events.ts";

export type BridgeCommand = {
  name: string;
  usage: string[];
  summary: string;
  arguments: Record<string, unknown>;
  options: Record<string, unknown>;
  output: { type: string; fields: Record<string, string> };
  // The log events of the command: name, severity, and attribute keys.
  events?: ReturnType<typeof describeEvents>;
  errors: string[];
};

export const noArguments = {
  type: "array",
  prefixItems: [],
  items: false,
  minItems: 0,
  maxItems: 0,
};

export const changeIdArguments = {
  type: "array",
  prefixItems: [
    {
      type: "string",
      title: "change-id",
      description: "a recorded change ID in the form <KEY>-<NNNN>",
      pattern: "^[A-Z][A-Z0-9]{2,4}-[0-9]{4}$",
    },
  ],
  items: false,
  minItems: 1,
  maxItems: 1,
};

// --help and -h are global, so no options schema lists them.
export const jsonObject = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
