import { parseArgs } from "node:util";
import type { BridgeCommand } from "./commands.ts";

// The option values of one parse, keyed by their schema name: a boolean option
// is true when given, a string option is its text, an integer option a number.
export type ParsedOptions = Record<string, string | number | boolean>;

export type CommandArguments =
  | { ok: true; help: true }
  | { ok: true; help: false; options: ParsedOptions; positionals: string[] }
  | { ok: false; message: string };

// Parses a command's arguments by its BRIDGE_COMMANDS entry. --help and -h win
// over every other argument. Every other failure is a usage message; the
// station reports it and applies the rules a schema cannot express.
export function parseCommandArguments(command: BridgeCommand, args: readonly string[]): CommandArguments {
  if (args.includes("--help") || args.includes("-h")) return { ok: true, help: true };
  const properties = optionProperties(command);
  const { tokens } = parseArgs({
    args: [...args],
    options: parseArgsOptions(properties),
    strict: false,
    allowPositionals: true,
    tokens: true,
  });
  const options: ParsedOptions = {};
  const positionals: string[] = [];
  for (const token of tokens) {
    if (token.kind === "positional") positionals.push(token.value);
    if (token.kind !== "option") continue;
    const parsed = parseOption(properties, token);
    if (typeof parsed === "object") return parsed;
    options[token.name] = parsed;
  }
  const missing = requiredOptions(command).find((name) => !Object.hasOwn(options, name));
  if (missing !== undefined) return usage(`--${missing} is required`);
  const positionalFailure = checkPositionals(command, positionals);
  if (positionalFailure) return positionalFailure;
  return { ok: true, help: false, options, positionals };
}

export function stringOption(options: ParsedOptions, name: string): string | undefined {
  const value = options[name];
  return typeof value === "string" ? value : undefined;
}

export function integerOption(options: ParsedOptions, name: string): number | undefined {
  const value = options[name];
  return typeof value === "number" ? value : undefined;
}

export function booleanOption(options: ParsedOptions, name: string): boolean {
  return options[name] === true;
}

type OptionSchema = {
  type?: string;
  enum?: string[];
  pattern?: string;
  minimum?: number;
};

type PositionalSchema = { title?: string; description?: string; pattern?: string };

type OptionToken = { name: string; rawName: string; value?: string | undefined; inlineValue?: boolean | undefined };

function optionProperties(command: BridgeCommand): Record<string, OptionSchema> {
  return ((command.options as { properties?: Record<string, OptionSchema> }).properties ?? {}) as Record<
    string,
    OptionSchema
  >;
}

// boolean options stay boolean; string and integer options take one value.
function parseArgsOptions(properties: Record<string, OptionSchema>): Record<string, { type: "boolean" | "string" }> {
  return Object.fromEntries(
    Object.entries(properties).map(([name, schema]) => [
      name,
      { type: schema.type === "boolean" ? ("boolean" as const) : ("string" as const) },
    ]),
  );
}

function parseOption(
  properties: Record<string, OptionSchema>,
  token: OptionToken,
): string | number | boolean | { ok: false; message: string } {
  const schema = Object.hasOwn(properties, token.name) ? properties[token.name] : undefined;
  if (!schema || !token.rawName.startsWith("--")) return usage(`unknown option: ${token.rawName}`);
  const name = `--${token.name}`;
  if (token.inlineValue)
    return usage(`${name}=${token.value ?? ""} is not accepted; write ${name} and its value apart`);
  if (schema.type === "boolean") return true;
  const value = token.value;
  if (value === undefined) return usage(`${name} needs a value`);
  if (value.startsWith("-")) return usage(`${name} needs a value, not ${value}`);
  if (schema.type === "integer") return parseInteger(name, schema, value);
  if (schema.enum && !schema.enum.includes(value)) return usage(`${name} must be one of ${schema.enum.join(", ")}`);
  if (schema.pattern && !new RegExp(schema.pattern).test(value)) return usage(`${name} must match ${schema.pattern}`);
  return value;
}

function parseInteger(name: string, schema: OptionSchema, value: string): number | { ok: false; message: string } {
  if (!/^[0-9]+$/.test(value)) return usage(`${name} must be a whole number`);
  const number = Number(value);
  if (schema.minimum !== undefined && number < schema.minimum)
    return usage(`${name} must be at least ${schema.minimum}`);
  return number;
}

function requiredOptions(command: BridgeCommand): string[] {
  return (command.options as { required?: string[] }).required ?? [];
}

function checkPositionals(command: BridgeCommand, positionals: string[]): { ok: false; message: string } | undefined {
  const schema = command.arguments as {
    prefixItems?: PositionalSchema[];
    minItems?: number;
    maxItems?: number;
  };
  const items = schema.prefixItems ?? [];
  if (schema.maxItems !== undefined && positionals.length > schema.maxItems)
    return usage(`unexpected argument: ${positionals[schema.maxItems]}`);
  if (schema.minItems !== undefined && positionals.length < schema.minItems)
    return usage(`missing <${items[positionals.length]?.title ?? "argument"}>`);
  for (const [index, value] of positionals.entries()) {
    const item = items[index];
    if (item?.pattern && !new RegExp(item.pattern).test(value))
      return usage(`<${item.title ?? "argument"}> must be ${item.description ?? `like ${item.pattern}`}: ${value}`);
  }
  return undefined;
}

function usage(message: string): { ok: false; message: string } {
  return { ok: false, message };
}
